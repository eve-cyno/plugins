#!/usr/bin/env node
// tools/wasm-check.mjs: the coordinator's R2 and R3 check of one first-party entry version whose plugin.json sets `wasm: true`
// (POLICY.md "Human review", the wasm paragraph; plan T10). It replaces the owner's reading for first-party entries only; a
// third-party version is refused here and stays the owner's reading. tools/auto-merge.mjs lets the class `wasm` pass only when the
// project account's PR comment ends with this tool's PASS line for that version and its archive SHA-256.
//
// Usage: node tools/wasm-check.mjs --archive <zip> --built <dir> --entry <entries/id.json> --version <v> [--out <file.md>]
//   <zip>  the version's archive as downloaded (in its own empty folder); it is read in memory by the app's zip reader, never unpacked
//          and never run.
//   <dir>  the WebAssembly files the coordinator rebuilt from the entry's `source` at the version's tag, following that repository's
//          README, under the memory and CPU cap, each at the same relative path as in the archive (only *.wasm files are compared).
//   <file.md> the markdown to post with `gh pr comment <n> --repo eve-cyno/plugins --body-file <file.md>`; without it, stdout.
// Checks, in order (every doubt is a FAIL):
//   - the entry is first-party (`firstParty: true`), else `NOT FIRST PARTY: the owner reads R2 and R3`, exit 1;
//   - the entry names a public source (an https GitHub repository) and holds the version; the archive's size and SHA-256 equal the
//     version's; the app's zip reader accepts the archive;
//   - R2: every *.wasm of the archive has a regular file of the same relative name in <dir> with the same SHA-256; a rebuilt *.wasm
//     the archive lacks, an archive *.wasm not rebuilt, a symlink or other non-regular file in <dir>, WebAssembly bytes (`\0asm`) in
//     an archive file not named *.wasm, and an archive with no *.wasm are FAIL;
//   - R3, over the archive's pages and Workers (.js .mjs .cjs .html .htm .xhtml .svg): every `WebAssembly.<loader>(` call site
//     (compile, compileStreaming, instantiate, instantiateStreaming, new Module, new Instance) is listed with file:line, and its first
//     argument must resolve to a *.wasm file of the archive: `fetch(<relative literal>)`, `fetch(new URL(<literal>,
//     import.meta.url))`, `(await <that>).arrayBuffer()`, an identifier bound once (const/let/var, never reassigned) to one of those
//     or to a Module from another checked call site, or an `import <x> from '<relative>.wasm'`. A plain relative fetch in a script
//     must resolve from the script's folder and from every page's folder alike. No call site at all is FAIL;
//   - FAIL anywhere in those files: `eval`, the Function constructor, WebAssembly used other than through a member name (alias,
//     destructuring, computed member), a loader named but not called, a `WebAssembly` name built from strings, computed access on a
//     global object, names written with \u or \x escapes or HTML character references, a <base> element, and code loaded from
//     outside the archive (importScripts, import, <script src>, Worker with a non-relative or non-literal URL);
//   - FAIL in every archive file but *.wasm: the wasm magic number in base64 (any alignment), as a byte list (decimal or hex), or as
//     an escaped string.
// Output: markdown; its last line is `WASM-CHECK PASS <id>@<version> sha256 <archive sha>` (exit 0) or `WASM-CHECK FAIL
// <id>@<version>: <reasons>` (exit 1); usage on stderr, exit 2. Every line is printable ASCII; archive names are shown with `@` and
// backticks percent-encoded, and file content only inside code spans.
// What it does not prove: that <dir> was built from the named source at the right commit with the README's command (the coordinator
// does that build); that the source is what the plugin should do; anything the WebAssembly itself does (Go syscall/js and similar glue
// reach JavaScript by reflection, which no scan of JavaScript text sees); obfuscated loads (String.fromCharCode, Function via
// `.constructor`, destructuring rebinding) that evade a text scan. R3 is a heuristic over text, not a parse.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readArchive } from './lib/archives.mjs';
import { printableLine } from './lib/github.mjs';

const USAGE = 'usage: node tools/wasm-check.mjs --archive <zip> --built <dir> --entry <entries/id.json> --version <v> [--out <file.md>]';
const NOT_FIRST_PARTY = 'NOT FIRST PARTY: the owner reads R2 and R3';
const VERSION_RE = /^[0-9A-Za-z.+-]{1,64}$/;
const ID_RE = /^[a-z0-9][a-z0-9.-]{0,127}$/;
const SOURCE_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CODE_EXT = /\.(?:js|mjs|cjs|html|htm|xhtml|svg)$/i;
const PAGE_EXT = /\.(?:html|htm|xhtml)$/i;
const WASM_EXT = /\.wasm$/i;
const MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
const MAX_BUILT_FILES = 10_000;
const LOADERS = new Set(['compile', 'compileStreaming', 'instantiate', 'instantiateStreaming']);
const CONSTRUCTORS = new Set(['Module', 'Instance']);
const HARMLESS = new Set(['validate', 'Memory', 'Table', 'Global', 'Tag', 'Exception', 'CompileError', 'LinkError', 'RuntimeError']);
/** The names whose count may not grow when escapes are decoded. */
const KEY_NAMES = /WebAssembly|Assembly|eval|Function|fetch|import|globalThis|Worker/g;

/** An archive or folder name as shown: printable ASCII, `@` and backticks percent-encoded (no mention, no code-span break). */
const nameOf = (s) => printableLine(String(s).replace(/%/g, '%25').replace(/@/g, '%40').replace(/`/g, '%60')).slice(0, 200);
/** File content as shown inside a code span. */
const snippet = (s) => printableLine(String(s).replace(/`/g, "'")).slice(0, 120);
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const lineAt = (text, i) => { let n = 1; for (let k = text.indexOf('\n'); k !== -1 && k < i; k = text.indexOf('\n', k + 1)) n++; return n; };
const lineText = (text, i) => { const s = text.lastIndexOf('\n', i - 1) + 1; const e = text.indexOf('\n', i); return text.slice(s, e === -1 ? undefined : e); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- a small scanner: balanced arguments, string literals skipped -------------------------------------------------------------------

/** The text from `start` (just after an opening parenthesis) to its matching `)`, or null. */
function argsFrom(text, start) {
  let depth = 0;
  for (let i = start; i < text.length && i < start + 4000; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return c === ')' ? text.slice(start, i) : null; depth--; }
  }
  return null;
}

/** Splits `s` at top-level commas. */
function topLevel(s, stops) {
  const parts = [];
  let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') { for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && stops.includes(c)) { parts.push(s.slice(from, i)); from = i + 1; if (stops !== ',') return parts; }
  }
  parts.push(s.slice(from));
  return parts;
}

/** Strips leading `await` and parentheses that wrap the whole expression. */
function bare(expr) {
  let e = expr.trim();
  for (;;) {
    const a = /^await\s+([\s\S]+)$/.exec(e);
    if (a) { e = a[1].trim(); continue; }
    if (e.startsWith('(') && argsFrom(e, 1) === e.slice(1, -1) && e.endsWith(')')) { e = e.slice(1, -1).trim(); continue; }
    return e;
  }
}

/** A string literal without escapes or substitutions, or null. */
function literal(expr) {
  const m = /^(['"`])([^'"`\\$]*)\1$/.exec(expr.trim());
  return m ? m[2] : null;
}

/** A relative archive path from `base` (a folder in the archive, '' for the root), or null when it leaves the archive or is not plain. */
function relPath(base, lit) {
  if (lit === null || lit === '' || /[:\\?#%]/.test(lit) || lit.startsWith('/')) return null;
  const p = path.posix.normalize(path.posix.join(base || '.', lit));
  if (p === '..' || p.startsWith('../') || p.startsWith('/')) return null;
  return p;
}

// ---- R3 ---------------------------------------------------------------------------------------------------------------------------

/**
 * The URL forms a fetch may take: a literal (relative to every base in `plainBases`) or `new URL(<literal>, import.meta.url)`
 * (relative to the file's own folder). Returns {ok, target, why}.
 */
function resolveUrl(arg, ctx) {
  const e = arg.trim();
  const u = /^new\s+URL\s*\(([\s\S]*)\)$/.exec(e);
  if (u && argsFrom(e, e.indexOf('(') + 1) === u[1]) {
    const [l, b, ...rest] = topLevel(u[1], ',');
    if (rest.length || b === undefined || b.trim() !== 'import.meta.url') return { ok: false, why: 'a URL not built from a literal and import.meta.url' };
    const p = relPath(ctx.dir, literal(l));
    if (p === null) return { ok: false, why: 'a URL that is not a relative path inside the archive' };
    return ctx.wasm.has(p) ? { ok: true, target: p } : { ok: false, why: `${nameOf(p)} is not a .wasm file of the archive` };
  }
  const lit = literal(e);
  if (lit === null) return { ok: false, why: 'a URL that is not a literal' };
  const targets = new Set();
  for (const b of ctx.plainBases) {
    const p = relPath(b, lit);
    if (p === null) return { ok: false, why: 'a URL that is not a relative path inside the archive' };
    if (!ctx.wasm.has(p)) return { ok: false, why: `from ${b === '' ? 'the archive root' : nameOf(b)} it names ${nameOf(p)}, not a .wasm file of the archive` };
    targets.add(p);
  }
  return { ok: true, target: [...targets].join(', ') };
}

/** The first argument of a loader resolved to a .wasm of the archive (or a Module from another call site). Returns {ok, target, why}. */
function resolveArg(expr, ctx, depth = 0) {
  if (depth > 4) return { ok: false, why: 'bound too deep to follow' };
  const e = bare(expr);
  if (e === '') return { ok: false, why: 'no argument' };
  const f = /^fetch\s*\(([\s\S]*)\)$/.exec(e);
  if (f && argsFrom(e, e.indexOf('(') + 1) === f[1]) {
    const parts = topLevel(f[1], ',');
    if (parts.length !== 1) return { ok: false, why: 'a fetch with options' };
    return resolveUrl(parts[0], ctx);
  }
  const ab = /^([\s\S]+)\.arrayBuffer\s*\(\s*\)$/.exec(e);
  if (ab) return resolveArg(ab[1], ctx, depth + 1);
  const mod = /^(?:new\s+)?WebAssembly\.(?:Module|compile|compileStreaming)\s*\(/.exec(e);
  if (mod && argsFrom(e, mod[0].length) === e.slice(mod[0].length, -1)) return { ok: true, target: 'a Module from the call site above' };
  if (/^[A-Za-z_$][\w$]*$/.test(e)) return resolveName(e, ctx, depth);
  return { ok: false, why: 'an argument that does not resolve to a file of the archive' };
}

/** An identifier bound exactly once and never reassigned. */
function resolveName(name, ctx, depth) {
  const n = escRe(name);
  const decl = [...ctx.text.matchAll(new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${n}\\s*=(?![=>])`, 'g'))];
  const imp = [...ctx.text.matchAll(new RegExp(`(?<![\\w$.])import\\s+${n}\\s+from\\s*(['"])([^'"]*)\\1`, 'g'))];
  const assign = [...ctx.text.matchAll(new RegExp(`(?<![\\w$.])${n}\\s*(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])`, 'g'))];
  const incdec = new RegExp(`(?:\\+\\+|--)\\s*${n}(?![\\w$])|(?<![\\w$.])${n}\\s*(?:\\+\\+|--)`).test(ctx.text);
  if (decl.length + imp.length !== 1 || assign.length !== decl.length || incdec) {
    return { ok: false, why: `${nameOf(name)} is not bound exactly once` };
  }
  if (imp.length === 1) {
    const p = relPath(ctx.dir, imp[0][2]);
    return p !== null && ctx.wasm.has(p) ? { ok: true, target: p } : { ok: false, why: `${nameOf(name)} is imported from something other than a .wasm of the archive` };
  }
  const from = decl[0].index + decl[0][0].length;
  const init = topLevel(ctx.text.slice(from, from + 4000), ';,\n')[0];
  return resolveArg(init, ctx, depth + 1);
}

/** Every pattern finding of one code file: [{line, what}]. Also fills `sites` with its WebAssembly call sites. */
function scanCode(name, text, ctx, sites) {
  const found = [];
  const at = (i, what) => found.push({ line: lineAt(text, i), what });
  // Escapes: a key name more often in the decoded text than in the raw one was written with escapes.
  let decoded = text.replace(/\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g,
    (_, a, b, c) => { const cp = parseInt(a ?? b ?? c, 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : _; });
  if (PAGE_EXT.test(name) || /\.svg$/i.test(name)) {
    decoded = decoded.replace(/&#[xX]([0-9a-fA-F]{1,6});?|&#([0-9]{1,7});?/g,
      (_, h, d) => { const cp = parseInt(h ?? d, h ? 16 : 10); return cp <= 0x10ffff ? String.fromCodePoint(cp) : _; });
  }
  if (decoded !== text) {
    const count = (s) => { const m = {}; for (const x of s.matchAll(KEY_NAMES)) m[x[0]] = (m[x[0]] ?? 0) + 1; return m; };
    const raw = count(text), dec = count(decoded);
    if (Object.keys(dec).some((k) => dec[k] > (raw[k] ?? 0))) {
      const lines = decoded.split('\n'), rawLines = text.split('\n');
      const i = lines.findIndex((l, k) => l !== rawLines[k] && Object.keys(count(l)).some((x) => (count(l)[x] ?? 0) > (count(rawLines[k] ?? '')[x] ?? 0)));
      found.push({ line: i === -1 ? 1 : i + 1, what: 'a name written with escapes' });
    }
  }
  for (const m of text.matchAll(/(?<![\w$-])eval(?![\w$])(?![ \t]+[A-Za-z])/g)) at(m.index, 'eval');
  for (const m of text.matchAll(/(?<![\w$])Function\s*(?:\(|\.\s*(?:apply|call|bind)\b)/g)) at(m.index, 'Function constructor');
  for (const m of text.matchAll(/(?<![\w$])(?:globalThis|self|window|top|parent|frames|global)\s*\[|Reflect\s*\.\s*get\s*\(\s*(?:globalThis|self|window)\b/g)) {
    at(m.index, 'computed access on a global object');
  }
  if (PAGE_EXT.test(name) && /<base[\s>/]/i.test(text)) at(text.search(/<base[\s>/]/i), 'a <base> element');
  // Code from outside the archive.
  const outside = (i) => at(i, 'code loaded from outside the archive');
  // A literal path from this file's folder that stays inside the archive (`../` above the archive root is outside it).
  const relativeLit = (s) => { const l = literal(s); return l !== null && relPath(ctx.dir, l) !== null; };
  for (const m of text.matchAll(/(?<![\w$.])importScripts\s*\(/g)) {
    const a = argsFrom(text, m.index + m[0].length);
    if (a === null || a.trim() === '' || !topLevel(a, ',').every(relativeLit)) outside(m.index);
  }
  for (const m of text.matchAll(/(?<![\w$.])import\s*\(/g)) {
    const a = argsFrom(text, m.index + m[0].length);
    if (a === null || !relativeLit(topLevel(a, ',')[0])) outside(m.index);
  }
  for (const m of text.matchAll(/(?<![\w$.])(?:import|export)\b[^;'"`()]*?\bfrom\s*(['"])([^'"]*)\1|(?<![\w$.])import\s*(['"])([^'"]*)\3/g)) {
    const spec = m[2] ?? m[4];
    if (!relativeLit(`'${spec}'`)) outside(m.index);
  }
  for (const m of text.matchAll(/new\s+(?:Shared)?Worker\s*\(/g)) {
    const a = argsFrom(text, m.index + m[0].length);
    const first = a === null ? '' : topLevel(a, ',')[0].trim();
    const u = /^new\s+URL\s*\(([\s\S]*)\)$/.exec(first);
    const ok = u ? (() => { const [l, b] = topLevel(u[1], ','); return relativeLit(l) && b?.trim() === 'import.meta.url'; })() : relativeLit(first);
    if (!ok) outside(m.index);
  }
  if (PAGE_EXT.test(name) || /\.svg$/i.test(name)) {
    for (const m of text.matchAll(/<script\b[^>]*?\b(?:src|href)\s*=\s*(?:(['"])([^'"]*)\1|([^\s>]+))/gi)) {
      if (!relativeLit(`'${m[2] ?? m[3]}'`)) outside(m.index);
    }
  }
  // WebAssembly names.
  for (const m of text.matchAll(/WebAssembly/g)) {
    const i = m.index;
    if (i > 0 && /[\w$]/.test(text[i - 1])) {
      if (!/[A-Za-z]/.test(text[i - 1])) at(i, 'WebAssembly used other than through a member name');
      continue; // part of another identifier (e.g. isWebAssembly); an escaped first letter is caught above
    }
    const rest = text.slice(i + 11, i + 80);
    const mem = /^\.([A-Za-z_$][\w$]*)/.exec(rest);
    if (mem) {
      const prop = mem[1];
      const after = rest.slice(mem[0].length);
      const called = /^\s*\(/.test(after);
      if (LOADERS.has(prop) || CONSTRUCTORS.has(prop)) {
        if (!called) { if (LOADERS.has(prop)) at(i, 'a WebAssembly loader not called'); continue; }
        if (CONSTRUCTORS.has(prop) && !/new\s+$/.test(text.slice(Math.max(0, i - 12), i).replace(/(?:globalThis|self|window)\.$/, ''))) {
          at(i, `WebAssembly.${prop} called without new`);
          continue;
        }
        const open = i + 11 + mem[0].length + after.indexOf('(') + 1;
        const args = argsFrom(text, open);
        const r = args === null ? { ok: false, why: 'an argument list this scan cannot read' } : resolveArg(topLevel(args, ',')[0], ctx);
        sites.push({ name, line: lineAt(text, i), prop, text: lineText(text, i).trim(), ...r });
        continue;
      }
      if (!HARMLESS.has(prop)) at(i, `WebAssembly.${prop}, a name this check does not know`);
      continue;
    }
    if (/^[ \t]+[A-Za-z]/.test(rest)) continue; // prose in a comment or a message
    at(i, /^\s*\[/.test(rest) || /['"`]$/.test(text.slice(0, i)) ? 'WebAssembly used other than through a member name (computed access)' : 'WebAssembly used other than through a member name');
  }
  for (const m of text.matchAll(/Assembly/g)) {
    const i = m.index;
    const next = text[i + 8] ?? '';
    // `WebAssembly` in a message ("WebAssembly.Instance expected") is text; a string that ends at the name may be a key.
    if (text.slice(i - 3, i) === 'Web') { if (/['"`]/.test(next)) at(i, 'a WebAssembly name built from strings (computed access)'); continue; }
    const prev = text.slice(0, i).trimEnd().at(-1) ?? '';
    if (/['"`+}[(,]/.test(prev) || /['"`]/.test(next)) at(i, 'a WebAssembly name built from strings (computed access)');
  }
  return found;
}

/** The wasm magic number in any non-.wasm file: base64 at the three alignments, byte lists, escaped strings. */
function scanMagic(text) {
  const found = [];
  const at = (i, what) => found.push({ line: lineAt(text, i), what });
  for (const m of text.matchAll(/AGFzbQ/g)) at(m.index, 'AGFzbQ (base64 of the wasm magic number)');
  for (const m of text.matchAll(/Bhc20|AYXNt/g)) at(m.index, 'base64 of the wasm magic number');
  for (const m of text.matchAll(/(?<![\w.])0\s*,\s*97\s*,\s*115\s*,\s*109(?![\w.])|(?<![\w.])0x0{1,2}\s*,\s*0x61\s*,\s*0x73\s*,\s*0x6d(?![\w.])/gi)) {
    at(m.index, '0,97,115,109 (the wasm magic number as bytes)');
  }
  for (const m of text.matchAll(/\\(?:0|x00|u0000|u\{0+\})asm/g)) at(m.index, 'an escaped wasm magic number');
  return found;
}

// ---- R2 ---------------------------------------------------------------------------------------------------------------------------

/** The built folder's *.wasm files by relative name, and the names of anything that is not a regular file or a folder. */
function walkBuilt(root) {
  const files = new Map(), odd = [];
  let st;
  try { st = fs.lstatSync(root); } catch { return { error: 'the built folder does not exist' }; }
  if (!st.isDirectory()) return { error: 'the built folder is not a folder' };
  const stack = [''];
  let count = 0;
  while (stack.length) {
    const rel = stack.pop();
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (++count > MAX_BUILT_FILES) return { error: `more than ${MAX_BUILT_FILES} files in the built folder` };
      const r = rel === '' ? d.name : `${rel}/${d.name}`;
      const s = fs.lstatSync(path.join(root, r));
      if (s.isDirectory()) stack.push(r);
      else if (!s.isFile()) odd.push(r);
      else if (WASM_EXT.test(r)) files.set(r, sha256(fs.readFileSync(path.join(root, r))));
    }
  }
  return { files, odd };
}

// ---- the check --------------------------------------------------------------------------------------------------------------------

/** Runs the check. Returns {lines (markdown), code}. Never throws on hostile input. */
export function wasmCheck({ archive, built, entry, version }) {
  const md = [];
  const fail = [];
  let id = '?';
  const verdict = () => {
    const shown = `${nameOf(id)}@${nameOf(version)}`;
    return fail.length ? `WASM-CHECK FAIL ${shown}: ${fail.join('; ').slice(0, 1500)}` : null;
  };
  const done = (code, last) => ({ lines: [...md, '', last], code });

  let doc;
  try { doc = JSON.parse(fs.readFileSync(entry, 'utf8')); } catch { fail.push('the entry file is not readable JSON'); return done(1, verdict()); }
  if (!isObj(doc)) { fail.push('the entry is not an object'); return done(1, verdict()); }
  if (typeof doc.id === 'string' && ID_RE.test(doc.id)) id = doc.id;
  if (doc.firstParty !== true) return done(1, NOT_FIRST_PARTY);
  if (id === '?') { fail.push('the entry has no valid id'); return done(1, verdict()); }
  if (path.basename(entry) !== `${id}.json`) fail.push('the entry file name is not <id>.json');

  md.push(`### wasm-check ${nameOf(id)}@${nameOf(version)}`, '');
  const source = typeof doc.source === 'string' && SOURCE_RE.test(doc.source) ? doc.source : null;
  if (source === null) fail.push('no public source in the entry (an https GitHub repository)');
  md.push(`- Entry: first-party; source \`${source === null ? 'none' : nameOf(source)}\``);
  const v = Array.isArray(doc.versions) ? doc.versions.find((x) => isObj(x) && x.version === version) : undefined;
  if (!v) { fail.push(`no version ${nameOf(version)} in the entry`); return done(1, verdict()); }

  let bytes;
  try { bytes = fs.readFileSync(archive); } catch { fail.push('the archive is not readable'); return done(1, verdict()); }
  const archiveSha = sha256(bytes);
  md.push(`- Archive: SHA-256 \`${archiveSha}\`, ${bytes.length} bytes`);
  if (!Number.isSafeInteger(v.size) || v.size !== bytes.length) fail.push('the archive size is not the entry version\'s');
  if (typeof v.sha256 !== 'string' || v.sha256 !== archiveSha) fail.push('the archive SHA-256 is not the entry version\'s');
  if (fail.some((f) => f.startsWith('the archive'))) return done(1, verdict());
  const z = readArchive(bytes);
  if (!z?.ok) { fail.push(`the app reader refuses the archive (${nameOf(z?.reason ?? 'unknown')})`); return done(1, verdict()); }
  const files = z.entries.filter((e) => !e.dir);

  // R2.
  md.push('', '#### R2: rebuilt WebAssembly equals the archive\'s', '');
  const inArchive = new Map(files.filter((e) => WASM_EXT.test(e.name)).map((e) => [e.name, sha256(e.data)]));
  if (inArchive.size === 0) fail.push('no WebAssembly file in the archive');
  for (const e of files) {
    if (!WASM_EXT.test(e.name) && Buffer.from(e.data).indexOf(MAGIC) !== -1) fail.push(`R2 ${nameOf(e.name)}: WebAssembly bytes in a file not named .wasm`);
  }
  const b = walkBuilt(built);
  if (b.error) fail.push(`R2: ${b.error}`);
  else {
    for (const r of b.odd) fail.push(`R2 ${nameOf(r)}: not a regular file in the built folder`);
    for (const [name, h] of inArchive) {
      const got = b.files.get(name);
      if (got === undefined) {
        if (!b.odd.includes(name)) fail.push(`R2 ${nameOf(name)}: in the archive but not built`);
        md.push(`- \`${nameOf(name)}\`: archive \`${h}\`, not built`);
      } else if (got !== h) {
        fail.push(`R2 ${nameOf(name)}: the rebuilt file has another SHA-256`);
        md.push(`- \`${nameOf(name)}\`: archive \`${h}\`, rebuilt \`${got}\`: DIFFERENT`);
      } else md.push(`- \`${nameOf(name)}\`: \`${h}\`, equal`);
    }
    for (const name of b.files.keys()) if (!inArchive.has(name)) fail.push(`R2 ${nameOf(name)}: built but not in the archive`);
  }

  // R3.
  md.push('', '#### R3: WebAssembly loads in pages and Workers', '');
  const wasm = new Set(inArchive.keys());
  const pageDirs = [...new Set(files.filter((e) => PAGE_EXT.test(e.name)).map((e) => path.posix.dirname(e.name)).map((d) => (d === '.' ? '' : d)))];
  const sites = [], findings = [];
  for (const e of files) {
    if (WASM_EXT.test(e.name)) continue;
    const text = Buffer.from(e.data).toString('latin1');
    for (const f of scanMagic(text)) findings.push({ name: e.name, ...f });
    if (!CODE_EXT.test(e.name)) continue;
    const dir = path.posix.dirname(e.name) === '.' ? '' : path.posix.dirname(e.name);
    const plainBases = PAGE_EXT.test(e.name) ? [dir] : [...new Set([dir, ...pageDirs])];
    for (const f of scanCode(e.name, text, { text, dir, plainBases, wasm }, sites)) findings.push({ name: e.name, ...f });
  }
  if (sites.length === 0) md.push('- no call site');
  for (const s of sites) {
    md.push(`- ${nameOf(s.name)}:${s.line}: ${s.prop}, ${s.ok ? `reads \`${nameOf(s.target)}\`` : `UNRESOLVED (${s.why})`}: \`${snippet(s.text)}\``);
    if (!s.ok) fail.push(`R3 ${nameOf(s.name)}:${s.line}: WebAssembly.${s.prop} argument unresolved (${s.why})`);
  }
  if (inArchive.size > 0 && sites.length === 0) fail.push('no WebAssembly call site in the archive');

  md.push('', '#### Findings', '');
  if (findings.length === 0) md.push('- none');
  for (const f of findings) {
    md.push(`- \`${nameOf(f.name)}:${f.line}\`: ${f.what}`);
    fail.push(`${nameOf(f.name)}:${f.line}: ${f.what}`);
  }

  md.push('', 'Not proven here: that the built folder came from the source above at the version\'s tag with its README command, what the '
    + 'WebAssembly itself does, and loads hidden from a text scan.');
  if (fail.length) return done(1, verdict());
  return done(0, `WASM-CHECK PASS ${id}@${version} sha256 ${archiveSha}`);
}

async function main(argv) {
  let o;
  try {
    o = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
      archive: { type: 'string' }, built: { type: 'string' }, entry: { type: 'string' }, version: { type: 'string' }, out: { type: 'string' },
    } }).values;
  } catch { process.stderr.write(`${USAGE}\n`); return 2; }
  if (!o.archive || !o.built || !o.entry || !o.version || !VERSION_RE.test(o.version)) { process.stderr.write(`${USAGE}\n`); return 2; }
  const r = wasmCheck(o);
  const text = `${r.lines.map((l) => printableLine(l)).join('\n')}\n`;
  if (o.out) {
    try { fs.writeFileSync(o.out, text); } catch { process.stdout.write('ERROR: the --out file could not be written\n'); return 1; }
    process.stdout.write(`${printableLine(r.lines.at(-1))}\n`);
  } else process.stdout.write(text);
  return r.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, () => { process.stdout.write('ERROR: wasm-check failed\n'); process.exitCode = 1; });
}
