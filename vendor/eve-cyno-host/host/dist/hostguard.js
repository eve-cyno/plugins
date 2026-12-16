"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MissGuard = exports.HOLD_MS = exports.BATCH_MS = void 0;
exports.relRequestPath = relRequestPath;
exports.isLoadCritical = isLoadCritical;
exports.isMissing = isMissing;
exports.missingFilesLine = missingFilesLine;
exports.effectiveDevReload = effectiveDevReload;
exports.guardQuiet = guardQuiet;
exports.joinScanMiss = joinScanMiss;
exports.alertSuppresses = alertSuppresses;
// The host guard's judge: is a plugin request that is about to fail a load-critical file that is really missing on disk?
// Pure (no Electron), so the scheme handler, the overlay check and the scan can share it and selftest-hostguard can test it.
//
// A miss is only a file that is not there. A file that exists but is refused by openPluginFile (a link, a second hard link, a path
// outside the root, an oversize file, a busy budget) is never a miss: those keep their plain 404 or 503. When in doubt the judge
// answers "not missing", so a false alarm needs a real ENOENT/ENOTDIR inside the plugin's own folder.
const node_fs_1 = __importDefault(require("node:fs"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const manifest_1 = require("./manifest");
/**
 * The request's URL path as a relative POSIX path inside the plugin root, or null when it cannot be one. It is decoded once, as
 * openPluginFile decodes it, and refused when the decoded path has a NUL, a backslash, a `..` segment, a `:` in any segment (a drive
 * prefix such as `C:`, also behind `.` or empty segments, or an NTFS stream) or a UNC/`//` prefix. Empty and `.` segments collapse.
 * The root itself (an empty path) is null. Never throws.
 */
function relRequestPath(pathname) {
    if (typeof pathname !== 'string')
        return null;
    let p;
    try {
        p = decodeURIComponent(pathname);
    }
    catch {
        return null;
    }
    if (p.includes('\0') || p.includes('\\'))
        return null;
    if (p.startsWith('//'))
        return null; // UNC-shaped: //server/share
    const segs = p.replace(/^\//, '').split('/');
    if (segs.some(s => s === '..'))
        return null;
    if (segs.some(s => s.includes(':')))
        return null; // a drive prefix anywhere (`/./C:/x.js`) or a stream name
    const rel = segs.filter(s => s !== '' && s !== '.').join('/');
    return rel === '' ? null : rel;
}
// The files whose absence breaks a page's load. Source maps, favicon.ico, images, fonts, audio and anything else never count.
const LOAD_CRITICAL = new Set(['.js', '.mjs', '.cjs', '.css', '.html', '.htm', '.wasm', '.json']);
/** True only for a name whose extension (case-insensitive) is one of `.js .mjs .cjs .css .html .htm .wasm .json`. */
function isLoadCritical(rel) {
    if (typeof rel !== 'string' || rel.endsWith('/'))
        return false;
    return LOAD_CRITICAL.has(node_path_1.default.posix.extname(rel).toLowerCase());
}
const missingCode = (e) => {
    const code = e?.code;
    return code === 'ENOENT' || code === 'ENOTDIR';
};
/**
 * True only when the file `rel` inside `root` is not there: an lstat on the way to it fails with ENOENT or ENOTDIR. The root itself,
 * without trailing separators (a bare filesystem root is kept), is lstat'ed first: a missing root is a miss, a root that is a link or not a directory is a refusal. Then every component below
 * `root` is lstat'ed in turn, so a link anywhere inside the root (a file or a directory link, dangling or not) is a refusal, not a
 * miss; so is a path that leaves `root`, an intact file (with any number of hard links) and any other error. Never throws.
 */
function isMissing(root, rel, fsl = node_fs_1.default) {
    try {
        if (typeof root !== 'string' || typeof rel !== 'string' || root === '' || rel === '' || rel.includes('\0'))
            return false;
        if (node_path_1.default.isAbsolute(rel) || node_path_1.default.posix.isAbsolute(rel))
            return false;
        // `root/` would be lstat'ed through a link, so trailing separators go first; a bare filesystem root (`/`, `C:\`) stays as is.
        const bare = node_path_1.default.parse(root).root;
        while (root.length > bare.length && (root.endsWith(node_path_1.default.sep) || root.endsWith('/')))
            root = root.slice(0, -1);
        const full = node_path_1.default.join(root, rel);
        if (!full.startsWith(root.endsWith(node_path_1.default.sep) ? root : root + node_path_1.default.sep))
            return false;
        let rootSt;
        try {
            rootSt = fsl.lstatSync(root);
        }
        catch (e) {
            return missingCode(e);
        }
        if (rootSt.isSymbolicLink() || !rootSt.isDirectory())
            return false;
        let cur = root;
        for (const part of node_path_1.default.relative(root, full).split(node_path_1.default.sep)) {
            cur = node_path_1.default.join(cur, part);
            let st;
            try {
                st = fsl.lstatSync(cur);
            }
            catch (e) {
                return missingCode(e);
            }
            if (st.isSymbolicLink())
                return false;
            // A file where a folder should be makes the next lstat fail with ENOTDIR.
        }
        return false; // it is there
    }
    catch {
        return false;
    }
}
// The log line (plan 2.4). Every printed part comes from a page request or a manifest, so each one is whitelisted, never escaped:
// a name, the overlay entry and the id either print as they are or as a fixed placeholder, and the line can never carry a line
// break, a quote, a backslash, a drive (`:`), a home or a temp folder. `@`, `+` and `~` are allowed for bundler names
// (`@fontsource/x.css`, `+page.js`, `vendors~main.js`), but a segment that starts with `~` reads like a home folder and is refused.
const LINE_NAME_RE = /^[A-Za-z0-9._/@+~-]+$/;
const LINE_MAX_NAMES = 5;
const LINE_MAX_NAME = 120;
// The POSIX forms of one home or temp folder, lower case, each with a leading and without a trailing slash: the path as given, the
// path without a `\\?\`, `\\.\` or `\\?\UNC\` prefix, and the path without its drive (`C:`) or its `\\server\share`. So `C:\Users\Bob`
// and `\\?\C:\Users\Bob` both yield `/users/bob`, which a forged relative name such as `Users/Bob/AppData/x.js` would contain.
// A form of one character or less (`/`, a bare drive or share) is dropped.
function rootForms(raw) {
    const s = raw.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    const forms = [s];
    const t = s.startsWith('//?/unc/') ? '//' + s.slice('//?/unc/'.length)
        : s.startsWith('//?/') || s.startsWith('//./') ? s.slice(4) : s;
    forms.push(t);
    const unc = /^\/\/[^/]+\/[^/]+(\/.*)?$/.exec(t);
    if (unc)
        forms.push(unc[1] ?? '');
    const drive = /^\/?[a-z]:(.*)$/.exec(t);
    if (drive)
        forms.push(drive[1]);
    return forms.map(f => f.replace(/\/+$/, '')).map(f => f.startsWith('/') ? f : '/' + f).filter(f => f.length > 1);
}
// The home and temp folders and their real paths, in every form rootForms gives. On Linux the temp folder is `/tmp`, so a name
// with a `tmp` folder in it prints as <name>: a lost detail, never a leak. `raw` replaces the os lookups (a test seam).
function privateRoots(raw) {
    const out = new Set();
    if (raw !== undefined) {
        for (const r of raw)
            for (const f of rootForms(r))
                out.add(f);
        return [...out];
    }
    for (const get of [() => node_os_1.default.homedir(), () => node_os_1.default.tmpdir()]) {
        try {
            const p = get();
            for (const q of [p, node_fs_1.default.realpathSync.native(p)])
                for (const f of rootForms(q))
                    out.add(f);
        }
        catch { /* an unknown home or temp folder: nothing to add */ }
    }
    return [...out];
}
// A relative POSIX path made only of whitelisted characters, with no empty, `.`, `..` or `~`-led segment and no home or temp
// folder inside.
function printableRel(s, roots) {
    if (typeof s !== 'string' || !LINE_NAME_RE.test(s))
        return false;
    if (s.split('/').some(seg => seg === '' || seg === '.' || seg === '..' || seg.startsWith('~')))
        return false;
    const framed = `/${s}/`.toLowerCase();
    return !roots.some(r => framed.includes(r + '/'));
}
// A name as printed: cut to 120 characters first, with a trailing `/` of the cut dropped (it would leave an empty last segment), and
// printed only when both the whole name and the trimmed cut pass printableRel (a cut can end right after a home folder that the whole
// name only seemed to pass, as `<home>zz/`).
function shownName(n, roots) {
    if (!printableRel(n, roots))
        return '<name>';
    const cut = n.slice(0, LINE_MAX_NAME).replace(/\/+$/, '');
    return printableRel(cut, roots) ? cut : '<name>';
}
/**
 * `PLUGIN_FILES_MISSING <id> page=<page> <name> ... (+N more)`, one line per plugin per session.
 * - id: printed only when isPluginId accepts it, otherwise `<id>`.
 * - page: `main`, `scan`, `?` or `overlay:<entry>` with an entry that passes the name rules and is at most 120 characters; anything
 *   else is `?`.
 * - names: the first 5, in order; each is cut to 120 characters (a trailing `/` of the cut dropped) and printed only when the name and its cut are whitelisted
 *   relative paths ([A-Za-z0-9._/@+~-], no empty, `.`, `..` or `~`-led segment, no home or temp folder), otherwise `<name>`;
 *   `(+N more)` only past 5. No names: the line ends after the page. Never throws.
 * - rawRoots: test seam only; replaces the home and temp folders the line is checked against (production callers omit it).
 */
function missingFilesLine(id, page, names, rawRoots) {
    const shownId = typeof id === 'string' && (0, manifest_1.isPluginId)(id) ? id : '<id>';
    try {
        const roots = privateRoots(rawRoots);
        const entry = typeof page === 'string' && page.startsWith('overlay:') ? page.slice('overlay:'.length) : null;
        const shownPage = page === 'main' || page === 'scan' || page === '?' ? page
            : entry !== null && entry.length <= LINE_MAX_NAME && printableRel(entry, roots) ? page : '?';
        const list = Array.isArray(names) ? names : [];
        const shown = list.slice(0, LINE_MAX_NAMES).map(n => shownName(n, roots));
        const more = list.length > LINE_MAX_NAMES ? [`(+${list.length - LINE_MAX_NAMES} more)`] : [];
        return ['PLUGIN_FILES_MISSING', shownId, `page=${shownPage}`, ...shown, ...more].join(' ');
    }
    catch {
        return `PLUGIN_FILES_MISSING ${shownId} page=?`;
    }
}
/**
 * Whether dev reload really runs: only a test build watches plugin roots (loader.ts watchDir is a no-op otherwise), so a product build
 * has none, whatever the host option says. The option defaults to on.
 */
function effectiveDevReload(opt, testBuild) {
    return (opt ?? true) && testBuild;
}
/**
 * The host guard's quiet rule, for request-time and scan-time misses alike: a developer folder plugin (D20), or a non-strict root while
 * dev reload really runs, is logged only (its rebuilds make short-lived misses). Everything else may get the host notice; a bundled
 * plugin in a product build is not quiet.
 */
function guardQuiet(s, devReloadActive) {
    return s.folder === true || (!s.strict && devReloadActive);
}
/**
 * HG1 T6-L2: the scan records of one id join (a bundled and an installed copy in one scan, or several scans). The id stays quiet only while
 * every record is quiet, so a non-strict copy under dev reload never quiets a strict installed one; the name is the first loud record's.
 */
function joinScanMiss(prev, next) {
    if (prev === undefined)
        return next;
    return { quiet: prev.quiet && next.quiet, name: prev.quiet && !next.quiet ? next.name : prev.name };
}
/**
 * HG1 T7a (C1, ruled B): a plugin whose last move into `alert` tile severity (`at`, the host clock) came at or after the batch's first miss
 * has told the user itself, so the host adds no notice. An alert from before the miss does not count, nor does none at all.
 */
function alertSuppresses(at, firstMissAt) {
    return at !== undefined && at >= firstMissAt;
}
/** The log line is written this long after the first miss of a batch. */
exports.BATCH_MS = 2_000;
/** The notice decision is made this long after the first miss of a batch (not after the log). */
exports.HOLD_MS = 5_000;
/**
 * Collects the load-critical misses of each plugin: one log line at BATCH_MS and at most one notice at HOLD_MS, both counted from
 * the batch's first miss, once per plugin id for the lifetime of the guard. A batch reports the page of its first miss. The names
 * are de-duplicated and kept in first-miss order. Every dependency call is guarded: nothing here throws into a caller or a timer.
 */
class MissGuard {
    d;
    batches = new Map();
    logged = new Set();
    noticed = new Set();
    constructor(d) {
        this.d = d;
    }
    miss(id, page, rel) {
        try {
            if (this.logged.has(id)) {
                // The batch is closed (its line is written): a later miss only joins nothing. A pending notice is left alone.
                return;
            }
            let b = this.batches.get(id);
            if (!b) {
                b = { page, firstMissAt: this.d.now(), names: [], logTimer: undefined, holdTimer: undefined };
                this.batches.set(id, b);
                const batch = b;
                try {
                    batch.logTimer = this.d.setTimer(() => this.flushLog(id, batch), exports.BATCH_MS);
                    batch.holdTimer = this.d.setTimer(() => this.decide(id, batch), exports.HOLD_MS);
                }
                catch {
                    this.batches.delete(id);
                    this.clear(batch);
                    return;
                } // no timer, no batch: a later miss tries again
            }
            if (!b.names.includes(rel))
                b.names.push(rel);
        }
        catch { /* a failing clock or timer must never reach the request handler */ }
    }
    /** Clears the timers and drops the pending batch of this id. The once-sets stay. */
    forget(id) {
        const b = this.batches.get(id);
        if (!b)
            return;
        this.batches.delete(id);
        this.clear(b);
    }
    dispose() {
        for (const b of this.batches.values())
            this.clear(b);
        this.batches.clear();
    }
    clear(b) {
        for (const t of [b.logTimer, b.holdTimer]) {
            if (t === undefined)
                continue;
            try {
                this.d.clearTimer(t);
            }
            catch { /* ignore */ }
        }
        b.logTimer = b.holdTimer = undefined;
    }
    flushLog(id, b) {
        b.logTimer = undefined;
        if (this.batches.get(id) !== b)
            return;
        this.logged.add(id);
        try {
            this.d.log(missingFilesLine(id, b.page, b.names));
        }
        catch { /* ignore */ }
    }
    decide(id, b) {
        b.holdTimer = undefined;
        if (this.batches.get(id) !== b)
            return;
        this.batches.delete(id);
        if (this.noticed.has(id))
            return;
        this.noticed.add(id);
        try {
            if (this.d.quiet(id))
                return;
            if (this.d.suppress?.(id, b.page, b.firstMissAt))
                return;
            this.d.notify(id);
        }
        catch { /* a throwing judge means no notice: when in doubt, stay silent */ }
    }
}
exports.MissGuard = MissGuard;
