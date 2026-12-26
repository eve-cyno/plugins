#!/usr/bin/env node
// tools/auto-merge.mjs: the merge verdict for a pull request (docs/RUNBOOK.md "Publishing"). The coordinator merges the project
// account's own pull request on AUTO-MERGE ALLOWED, or on `OWN PR: merge on the release word` once the owner has said to release it;
// it never asks him for a phrase or a hash. Any other pull request takes the strict path. Run it from the trusted worktree; then
// RUNBOOK 1.5 (the merge, its parents, the pull/<n>/merge tree) and 1.5a (merge-scope --read, check-envs) run as before. The
// tool never merges, pushes, fetches or comments: it reads GitHub (gh api, GET only, eve-cyno/plugins only) and git plumbing.
//
// Usage: node tools/auto-merge.mjs --pr <n> --repo-dir <checkout> --head <H> [--desktop-dir <desktop checkout>] [--wasm-comments]
//          [--archive-cache <dir>] [--mirror-url <prefix>|none]
//   <H> is the pull request head by all 40 hex digits; <checkout> holds main <B>, origin/main and FETCH_HEAD as RUNBOOK 1.3 and 1.4
//   leave them. --desktop-dir is needed for a vendor-only change (the vendor check); --wasm-comments lets the class wasm pass when the
//   project account's newest WASM-CHECK verdict comment for each flagged version is PASS with its archive SHA-256. --archive-cache and --mirror-url go
//   to check.mjs review unchanged.
// Run it from the trusted worktree: before any request it checks that the checkout this file belongs to is clean (approved-base.mjs
// trustedHead, as approved-base and verify-run do) and prints TRUSTED HEAD <T>; then that this checkout is not <checkout> itself and
// that <T> is an ancestor of main <B> in <checkout> (git merge-base --is-ancestor, as verify-run checks <T> against a run's commit).
// A dirty copy, or a clean one at a commit not on main (a pull request's head), is an ERROR, since step 6 runs the check.mjs beside
// this file. A rewritten auto-merge.mjs can print anything, so the coordinator still compares TRUSTED HEAD with the trusted HEAD.
// The checks, in order; an error ends the run, every other failure is a reason and the run goes on:
//   1. the pull request is open, into main, at head <H>, from eve-cyno/plugins, and its author is the required reviewer of the
//      environment `index` (login and id, compared in memory);
//   2. FETCH_HEAD is <H>, main is origin/main (<B>);
//   3. the scope (merge-scope --merge-base --vendor): ENTRIES-ONLY, or VENDOR-ONLY on <B> itself, with no desktop downgrade and a
//      passing vendor-host --check of <H>'s tree;
//   4. no entry is removed; every changed entry is first-party at <H> and at the merge base (when it is there), and the same at <B>
//      as at the merge base; revoked.json is unchanged; and for every changed entry at both <H> and the merge base: the version rules
//      pass (entries.mjs checkVersionRules, C8: no merged version removed or edited; unlisting one is allowed), `source` and
//      `provenance` (repo, workflow, added or dropped) are unchanged, and a first-party description keeps the Fenris Creations
//      disclaimer its base had (DISCLAIMERS, verbatim). Description, summary and categories edits otherwise pass;
//   5. the `checks` job of the pull request's newest check run succeeded on <B> (tools/lib/prrun.mjs), and that run's `review` job
//      succeeded (a red, skipped or missing review job is a reason);
//   6. the review classes, recomputed with this worktree's check.mjs review on the trees of <B> and <H>: only new, first-party,
//      maintenance (vendor-only) and wasm (with --wasm-comments and a matching comment for each flagged version: the newest
//      project-account wasm-check verdict line naming that <id>@<version> (WASM-CHECK PASS, WASM-CHECK FAIL, NOT FIRST PARTY or
//      ERROR:) is its PASS line with the archive SHA-256; a newer non-PASS line withdraws an older PASS). The review runs
//      without --author: with it, every change to a first-party entry (which lists no maintainers, C3) is class identity (C14). Its
//      maintainer check is held here instead: the author is the project account (1), every changed entry is first-party on both
//      sides (4), and a removal, which review mode flags only under --author (the CI checks job refuses it too, C8), is a reason of
//      its own (4). Review mode never runs C8, so the version rules are held in 4 as well. A change to the name, author, type,
//      provenance repository or maintainers is still class identity (diff.mjs identityChanged);
//   7. the reviewer's login and id are written nowhere in <H> (check-envs.mjs identityHits).
// "Own" means: GitHub's record of the pull request names the project account as its author (login and id) and eve-cyno/plugins as its
// head repository. Commit names, branch names and titles are never read for it. For an own pull request:
//   - the scope OWNER, a revocation, a changed source or provenance and every review class are NOTE lines, not reasons: the owner's word
//     to release covers them. Every other failure stays a reason (NOT READY): it is fixed, never waved through;
//   - a change outside entries/, revoked.json, docs/, vendor/ and the *.md files of the root and of sdk/ (a tool, a workflow, a schema,
//     a package file, the code of sdk/) needs an independent review of <H> on record: a project-account comment whose last line is
//     REVIEW PASS <H>, with no newer one whose last line holds REVIEW FAIL in any form. It is stale, and a reason, once main has
//     changed a path of that kind since the merge base (what the review read is <MB>...<H>); an entry, vendor/ or a document merged to
//     main in between leaves it standing. The tool cannot tell who wrote it: the coordinator answers for that;
//   - a change to vendor/ needs the vendor check, mixed with other paths too, and next to one of VENDOR_TOOLS (approved-base.mjs) it
//     is a reason: that pull request is never merged;
//   - a wasm version whose newest wasm-check line is not a PASS is a reason; one with no line, or a PASS for another archive, is named
//     in the verdict, and the coordinator records its R2 and R3 reading before the merge;
//   - a third-party entry in it (POLICY.md "Human review") is named in the verdict: the owner reads it and says so in his own words.
// Output: TRUSTED HEAD <T> first, then the steps' lines. Verdicts (the last line): AUTO-MERGE ALLOWED <H> onto <B>
// (ENTRIES-ONLY|VENDOR-ONLY), exit 0; OWN PR: merge on the release word (...), exit 4; OWN PR: NOT READY <reason>; <reason>..., exit 5;
// for another account's pull request OWNER MERGE <reason>; <reason>..., exit 3;
// ERROR: <one line>, exit 1; usage on stderr, exit 2. Every line is printable ASCII, and the reviewer's login and id are
// never printed: each line has them replaced by <login> and <id>.
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { VENDOR_TOOLS, trustedHead } from './approved-base.mjs';
import { identityHits } from './check-envs.mjs';
import { mergeScope, shown } from './merge-scope.mjs';
import { writeCommitTree } from './lib/basetree.mjs';
import { sameEntry } from './lib/diff.mjs';
import { checkVersionRules } from './lib/entries.mjs';
import { REPO, HOST, getJson, oneLine, printableLine, runGh } from './lib/github.mjs';
import { gitArgs, gitEnv } from './lib/gitsafe.mjs';
import { prRun } from './lib/prrun.mjs';
import { readReviewer } from './lib/reviewer.mjs';

const TOOLS = path.dirname(fileURLToPath(import.meta.url));
const USAGE = 'usage: node tools/auto-merge.mjs --pr <n> --repo-dir <checkout> --head <40-hex H> [--desktop-dir <desktop checkout>] '
  + '[--wasm-comments] [--archive-cache <dir>] [--mirror-url <prefix>|none]';
const HEX40 = /^[0-9a-f]{40}$/;
const VMAN = 'vendor/eve-cyno-host/MANIFEST.json';
const ALLOWED = new Set(['new', 'first-party']);
const CLASSES = new Set(['new', 'escalation', 'identity', 'first-party', 'engines', 'maintenance', 'multi-entry', 'revocation', 'lift', 'revoked', 'wasm']);
const SHOWN_PATHS = 50;
const CHILD_TIMEOUT_MS = 30 * 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isId = (v) => Number.isSafeInteger(v) && v > 0;
/** A wasm-check verdict line (tools/wasm-check.mjs, its last line) and the <id>@<version> it names. */
const WASM_VERDICT = /^(?:WASM-CHECK PASS|WASM-CHECK FAIL|NOT FIRST PARTY|ERROR:) ([^\s:]+)/;

/**
 * The known wordings of the Fenris Creations disclaimer, frozen: POLICY.md "Disclaimer" (DISCLAIMER, the text the real first-party
 * entries end their description with) and the shorter wording of entries/dev.evecyno.intel.json. hasDisclaimer: a description holds
 * one of them verbatim.
 */
export const DISCLAIMER = 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.';
export const DISCLAIMERS = Object.freeze([
  DISCLAIMER,
  'EVE Online and its data are the property of Fenris Creations. Not affiliated with Fenris Creations.',
]);
export const hasDisclaimer = (d) => typeof d === 'string' && DISCLAIMERS.some((w) => d.includes(w));
/** A Fenris Creations mention that reads like a disclaimer ("property of", "not affiliated"), in any wording. */
const disclaimerLike = (d) => /Fenris Creations/i.test(d) && /property of|not affiliated/i.test(d);
/**
 * The head description `now` dropped the disclaimer of the base description `was`. Each known wording the base holds verbatim must
 * stay verbatim on the head; a base that reads like a disclaimer in no known wording keeps its whole description unchanged; a base
 * with neither is not checked. This is a check against an accidental drop, not a proof of meaning: a negating frame written around
 * the exact text still passes, and the owner's review of the entry stays the guard for that.
 */
const disclaimerDropped = (was, now) => {
  if (typeof was !== 'string') return false;
  const known = DISCLAIMERS.filter((w) => was.includes(w));
  if (known.length > 0) return known.some((w) => !(typeof now === 'string' && now.includes(w)));
  return disclaimerLike(was) && now !== was;
};

/** A last line that withdraws a recorded review, in any formatting. */
const REVIEW_FAIL = /review[^a-z0-9]+fail/i;
/** The changes outside entries/ that need no recorded review: prose, and what has a check of its own. */
const REVIEW_FREE = /^(?:docs\/|sdk\/.*\.md$|vendor\/eve-cyno-host\/|[^/]+\.md$)/;

class Stop extends Error {}

/** Runs git in `dir` (replace refs off, no redirecting variables): { code, out } with out as text, or { code: -1 } when it cannot run. */
function git(dir, args, env) {
  const r = spawnSync('git', gitArgs(dir, args), { env: gitEnv(env), maxBuffer: MAX_BUFFER, timeout: 120_000, windowsHide: true });
  if (r.error) return { code: -1, out: '' };
  return { code: r.status ?? -1, out: r.stdout.toString('utf8') };
}
/** The commit `rev` names in `dir`, or null. */
function commitOf(dir, rev, env) {
  const r = git(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`], env);
  const oid = r.out.trim();
  return r.code === 0 && HEX40.test(oid) ? oid : null;
}
/**
 * The id of the blob at `rev:p` in `dir`, or null when the tree of `rev` holds no blob at `p`. Any git failure (an object it cannot
 * read, a timeout, git not running) throws Stop: only "absent" is null.
 */
function blobIdAt(dir, rev, p, env) {
  const t = git(dir, ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', '--end-of-options', rev, '--', p], env);
  if (t.code !== 0) throw new Stop(`git ls-tree of ${rev} at ${shown(p)} failed`);
  const items = t.out.split('\0').filter(Boolean);
  if (items.length === 0) return null;
  const m = items.length === 1 ? /^[0-7]{6} ([a-z]+) ([0-9a-f]{40})\t([^]*)$/.exec(items[0]) : null;
  if (!m || m[3] !== p) throw new Stop(`git ls-tree of ${rev} at ${shown(p)} gave an answer this tool does not read`);
  return m[1] === 'blob' ? m[2] : null;
}
/** The text of the blob at `rev:p` in `dir`, or null when there is none; any git failure throws Stop (blobIdAt). */
function blobAt(dir, rev, p, env) {
  const oid = blobIdAt(dir, rev, p, env);
  if (oid === null) return null;
  const r = git(dir, ['cat-file', 'blob', oid], env);
  if (r.code !== 0) throw new Stop(`git cat-file of ${rev}:${shown(p)} failed`);
  return r.out;
}
const parseJson = (s) => { try { return { value: JSON.parse(s) }; } catch { return null; } };

/** The default vendor check: vendor-host.mjs --check of the tree `root` against a fresh make from desktop commit `rev`; resolves { code, stdout }. */
function runVendorHost({ desktopDir, rev, root, env }) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(TOOLS, 'vendor-host.mjs'), '--check', '--from', desktopDir, '--rev', rev, '--root', root], {
      env, encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true,
    }, (e, stdout) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, stdout: stdout ?? '' }));
  });
}

/** Runs check.mjs review; resolves { code, stdout } (code -1: it did not run or was killed). */
function runReview(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(TOOLS, 'check.mjs'), 'review', ...args], {
      cwd: path.dirname(TOOLS), env: { ...env, GITHUB_ACTIONS: '' }, encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: CHILD_TIMEOUT_MS,
      killSignal: 'SIGKILL', windowsHide: true,
    }, (err, stdout) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: stdout ?? '' }));
  });
}

/** Every issue comment of pull request `pr`: [{ login, id, body }] or { error }. */
async function commentsOf(pr, env) {
  const at = `repos/${REPO}/issues/${pr}/comments?per_page=100`;
  const g = await runGh(['api', `--hostname=${HOST}`, '--method=GET', '-H', 'Accept: application/vnd.github+json', '-H',
    'X-GitHub-Api-Version: 2022-11-28', '--paginate', '--slurp', at], { env });
  if (g.error) return { error: `${at}: ${g.error}` };
  if (g.code !== 0) return { error: `${at}: gh api exited ${g.code}: ${oneLine(g.stderr)}` };
  const p = parseJson(g.stdout);
  if (!p || !Array.isArray(p.value) || !p.value.every(Array.isArray)) return { error: `${at}: the answer is not a list of pages` };
  const out = [];
  for (const c of p.value.flat()) {
    if (!isObj(c) || !isObj(c.user) || typeof c.user.login !== 'string' || !isId(c.user.id) || typeof c.body !== 'string') {
      return { error: `${at}: a comment has no user login, user id or body` };
    }
    out.push({ login: c.user.login, id: c.user.id, body: c.body });
  }
  return { comments: out };
}

/**
 * The verdict; returns the exit code. `out` and `err` take one line each. `trustedDir`: the trusted worktree, by default the checkout
 * this file belongs to (whose check.mjs step 6 runs; tests pass another). `vendorCheck` replaces the vendor-host run (tests).
 */
export async function autoMerge(argv, {
  env = process.env, out = (l) => console.log(l), err = (l) => console.error(l), trustedDir = path.dirname(TOOLS), vendorCheck = null,
} = {}) {
  let o;
  try {
    o = parseArgs({
      args: argv, strict: true, allowPositionals: false, options: {
        pr: { type: 'string' }, 'repo-dir': { type: 'string' }, head: { type: 'string' }, 'desktop-dir': { type: 'string' },
        'wasm-comments': { type: 'boolean' }, 'archive-cache': { type: 'string' }, 'mirror-url': { type: 'string' },
      },
    }).values;
  } catch (e) {
    err(`${printableLine(e.message)}\n${USAGE}`);
    return 2;
  }
  const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
  const bad = !/^[1-9][0-9]{0,9}$/.test(o.pr ?? '') ? '--pr: a positive integer'
    : !HEX40.test(o.head ?? '') ? '--head: all 40 lower-case hex digits of <H>'
      : !o['repo-dir'] || !isDir(o['repo-dir']) ? '--repo-dir: an existing folder'
        : o['desktop-dir'] !== undefined && !isDir(o['desktop-dir']) ? '--desktop-dir: an existing folder' : null;
  if (bad) {
    err(`${bad}\n${USAGE}`);
    return 2;
  }
  const pr = Number(o.pr);
  const H = o.head;
  const repoDir = path.resolve(o['repo-dir']);

  let who = null;
  const mask = (s) => {
    let t = printableLine(s);
    if (who) {
      t = t.replace(new RegExp(who.login.replace(/[-]/g, '\\-'), 'gi'), '<login>')
        .replace(new RegExp(`(?<![0-9])${who.id}(?![0-9])`, 'g'), '<id>');
    }
    return t;
  };
  const say = (l) => out(mask(l));
  const stop = (why) => { throw new Stop(why); };
  const reasons = [];
  const reason = (r) => { reasons.push(r); say(`REASON ${r}`); };
  // `own`: the project account's own pull request from a branch of this repository, set in step 1 from the GitHub API alone.
  let own = false;
  const third = []; // the ids of the third-party entries in our own pull request
  let reviewed = false;
  const unread = []; // <id>@<version> of our own wasm versions with no recorded reading
  /** The last non-empty line of each project-account comment, oldest first (the issue comments API lists in creation order). */
  const lastLines = async () => {
    const cs = await commentsOf(pr, env);
    if (cs.error) stop(cs.error);
    return cs.comments.filter((c) => c.login === who.login && c.id === who.id)
      .map((c) => c.body.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '');
  };
  const notes = [];
  /** A reason that sends another account's pull request to the owner; for our own one the word to release covers it (a NOTE line). */
  const covered = (r) => { if (own) { notes.push(r); say(`NOTE ${r}`); } else reason(r); };
  let tmp = null;

  try {
    // The trusted worktree, before any request: the check.mjs of step 6 is the one beside this file.
    const t = trustedHead(trustedDir, env);
    if (t.why) stop(`trusted worktree ${shown(trustedDir)} ${oneLine(t.why)}`);
    say(`TRUSTED HEAD ${t.head}`);
    // A clean checkout is not yet the trusted worktree: a checkout of the pull request at <H> is clean too, and its check.mjs could
    // say anything. So, still before any request and before any code of this checkout runs on the pull request, the checkout must
    // not be --repo-dir itself, and <T> must be on main of --repo-dir (verify-run moves the trusted worktree only to a verified
    // <B>, so its HEAD is always on main). What this cannot catch: an auto-merge.mjs rewritten by the pull request prints whatever it
    // likes, these lines included. The real guard is that the coordinator runs the trusted worktree's path
    // (node ../eve-cyno-plugins-trusted/tools/auto-merge.mjs) and compares the TRUSTED HEAD line with that worktree's HEAD.
    const real = (d) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
    const tReal = real(trustedDir);
    const rReal = real(repoDir);
    if (rReal === tReal || rReal.startsWith(tReal + path.sep)) {
      stop(`--repo-dir ${shown(repoDir)} is the trusted worktree itself; pass the checkout the pull request is fetched into`);
    }
    const B0 = commitOf(repoDir, 'refs/heads/main', env);
    if (!B0) stop(`${shown(repoDir)} has no branch main`);
    if (commitOf(repoDir, t.head, env) !== t.head) stop(`the trusted HEAD ${t.head} is not a commit of ${shown(repoDir)}`);
    const anc = git(repoDir, ['merge-base', '--is-ancestor', '--end-of-options', t.head, B0], env);
    if (anc.code === 1) stop(`the trusted HEAD ${t.head} is not an ancestor of main ${B0} in ${shown(repoDir)}`);
    if (anc.code !== 0) stop(`git merge-base --is-ancestor in ${shown(repoDir)} failed (exit ${anc.code})`);
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-merge-'));
    // 1. The pull request. The reviewer first, so every later line can be masked.
    const r = await readReviewer('index', { env });
    if (r.error) stop(r.error);
    who = { login: r.login, id: r.id };
    const p = await getJson(`repos/${REPO}/pulls/${pr}`, { env });
    if (p.error) stop(p.error);
    const d = p.value;
    if (!isObj(d) || typeof d.state !== 'string' || !isObj(d.base) || typeof d.base.ref !== 'string' || !isObj(d.head)
      || typeof d.head.sha !== 'string' || (d.head.repo !== null && !isObj(d.head.repo)) || !isObj(d.user)
      || typeof d.user.login !== 'string' || !isId(d.user.id)) {
      stop(`repos/${REPO}/pulls/${pr}: the answer is not a pull request with state, base, head and user`);
    }
    if (d.number !== pr) stop(`repos/${REPO}/pulls/${pr}: the answer has no number or names another pull request`);
    if (d.state !== 'open') reason('PR is not open');
    if (d.base.ref !== 'main') reason('PR base is not main');
    if (d.head.sha !== H) reason(`PR head is not ${H}`);
    if (!isObj(d.head.repo) || d.head.repo.full_name !== REPO) reason(`head repository is not ${REPO}`);
    if (d.user.login !== who.login || d.user.id !== who.id) reason('author is not the project account');
    // Both come from GitHub's own record of the pull request; a commit's author, a branch name or a title can say anything.
    own = isObj(d.head.repo) && d.head.repo.full_name === REPO && d.user.login === who.login && d.user.id === who.id;

    // 2. The checkout, as RUNBOOK 1.3 and 1.4 leave it; nothing is fetched.
    if (commitOf(repoDir, H, env) !== H) stop(`${H} is not a commit of ${shown(repoDir)} (fetch the pull request head first)`);
    const B = commitOf(repoDir, 'refs/heads/main', env);
    if (B !== B0) stop(`main of ${shown(repoDir)} moved during the run`);
    if (commitOf(repoDir, 'refs/remotes/origin/main', env) !== B) reason('main is not origin/main');
    if (commitOf(repoDir, 'FETCH_HEAD', env) !== H) reason(`FETCH_HEAD is not ${H}`);
    say(`base ${B}, head ${H}`);

    // 3. The scope.
    const s = mergeScope({ repoDir, base: B, head: H, mergeBase: true, vendor: true, env });
    if (!s.ok) stop(`merge-scope: ${s.why}`);
    const mb = git(repoDir, ['merge-base', '--all', '--end-of-options', B, H], env);
    const bases = mb.out.split('\n').filter(Boolean);
    if (mb.code !== 0 || bases.length !== 1 || !HEX40.test(bases[0])) stop(`${B} and ${H} do not have exactly one merge base`);
    const MB = bases[0];
    const names = git(repoDir, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--end-of-options', MB, H], env);
    if (names.code !== 0) stop('git diff-tree of the merge base and <H> failed');
    const changed = names.out.split('\0').filter(Boolean);
    const kind = s.owner.length === 0 ? 'ENTRIES-ONLY' : s.vendorOnly ? 'VENDOR-ONLY' : 'OWNER';
    say(`scope ${kind}, ${changed.length} paths changed from the merge base ${MB}`);
    if (kind === 'OWNER') {
      const n = s.owner.length;
      covered(`scope OWNER ${s.owner.slice(0, SHOWN_PATHS).map(shown).join(' ')}${n > SHOWN_PATHS ? ` ... (${n} paths in all)` : ''}`);
    }
    if (changed.length === 0) reason('no change');
    if (kind === 'VENDOR-ONLY' || (own && changed.some((f) => f.startsWith('vendor/')))) {
      const before = reasons.length;
      if (MB !== B) reason('vendor change not on current base');
      const desk = o['desktop-dir'] ? path.resolve(o['desktop-dir']) : null;
      if (!desk) reason('vendor check not run');
      const commitIn = (rev) => {
        const t = blobAt(repoDir, rev, VMAN, env);
        const j = t === null ? null : parseJson(t);
        const c = j && isObj(j.value) && isObj(j.value.desktop) ? j.value.desktop.commit : null;
        return typeof c === 'string' && HEX40.test(c) ? c : null;
      };
      const DB = commitIn(B);
      const D = commitIn(H);
      if (!DB || !D) reason('vendor manifest missing or unreadable');
      else if (desk) {
        const a = git(desk, ['merge-base', '--is-ancestor', '--end-of-options', DB, D], env);
        if (a.code === 1) reason(`vendor downgrade (desktop ${DB.slice(0, 12)} on the base is not an ancestor of ${D.slice(0, 12)})`);
        else if (a.code !== 0) reason('vendor check failed');
      }
      if (reasons.length === before && desk && D) {
        const root = path.join(tmp, 'vendor-root');
        const w = writeCommitTree({ repo: repoDir, rev: H, out: root });
        let ok = false;
        if (w.ok) {
          try {
            const v = await (vendorCheck ?? runVendorHost)({ desktopDir: desk, rev: D, root, env });
            const pass = new RegExp(`^PASS vendor/eve-cyno-host equals a fresh make from desktop ${D.slice(0, 12)} \\(\\d+ files\\)$`);
            ok = isObj(v) && v.code === 0 && typeof v.stdout === 'string' && v.stdout.split('\n').some((l) => pass.test(l.trimEnd()));
          } catch { ok = false; }
        }
        if (!ok) reason('vendor check failed');
        else say(`vendor check PASS for desktop ${D.slice(0, 12)}`);
      }
    }
    if (own && changed.some((f) => f.startsWith('vendor/'))) {
      const beside = VENDOR_TOOLS.filter((t) => changed.includes(t));
      if (beside.length > 0) reason(`vendor/ changed together with ${beside.join(' ')}`);
    }
    // Our own change to a tool, a workflow, a schema or a package file: the checks job ran the pull request's own code, so its green
    // proves nothing, and a reviewer other than the author must have read <H>.
    const unproven = own && kind === 'OWNER' ? s.owner.filter((f) => !REVIEW_FREE.test(f)) : [];
    if (unproven.length > 0) {
      const last = await lastLines();
      // Any newer FAIL withdraws the PASS, however it is written and whatever head it names, or none.
      const newest = last.findLast((l) => l === `REVIEW PASS ${H}` || REVIEW_FAIL.test(l));
      // The review read <MB>...<H>, on the tools of <MB>: it stands while main has changed nothing of the reviewed kind since.
      const m = mergeScope({ repoDir, base: MB, head: B, env });
      if (!m.ok) stop(`merge-scope: ${m.why}`);
      const moved = m.owner.filter((f) => !REVIEW_FREE.test(f));
      if (newest === `REVIEW PASS ${H}` && moved.length === 0) reviewed = true;
      else if (newest === `REVIEW PASS ${H}`) {
        reason(`independent review of ${H} is stale: main changed ${moved.slice(0, SHOWN_PATHS).map(shown).join(' ')} since the merge base`);
      } else reason(`independent review of ${H} not recorded (a project-account comment whose last line is REVIEW PASS ${H})`);
    }

    // 4. First party: every changed entry, at <H> and at the merge base; and main has not changed it since the merge base, so the
    //    merge takes <H>'s entry as checked here. A removal is never merged without the owner: check.mjs review flags it only under
    //    --author (C14), which step 6 does not pass; the CI checks job refuses it too (C8, a merged version removed). Review mode
    //    never runs C8, so the version rules run here on every entry that is at both; and a change to `source` or `provenance` (the
    //    entry schema holds both at its top level only; wasm-check rebuilds from that source) or a dropped disclaimer is a reason.
    for (const f of changed) {
      if (f === 'revoked.json') { covered('revocation'); continue; }
      const m = /^entries\/(.+)\.json$/.exec(f);
      if (!m || m[1].includes('/')) continue;
      const read = (rev) => {
        const t = blobAt(repoDir, rev, f, env);
        if (t === null) return null;
        const j = parseJson(t);
        return { entry: j && isObj(j.value) ? j.value : null };
      };
      const h = read(H);
      const b = read(MB);
      const atH = h === null ? null : h.entry?.firstParty === true;
      const atMB = b === null ? null : b.entry?.firstParty === true;
      const id = shown(m[1]);
      if (atH === null && atMB !== null) reason(`entry removed ${id}`);
      else if (atH !== true || atMB === false) { third.push(id); covered(`third-party entry ${id}`); }
      if (MB !== B && blobIdAt(repoDir, B, f, env) !== blobIdAt(repoDir, MB, f, env)) reason(`entry changed on the base since the branch point ${id}`);
      if (h === null || b === null) continue;
      const he = h.entry ?? {};
      const be = b.entry ?? {};
      if (h.entry === null || b.entry === null || checkVersionRules(he, be).length > 0) reason(`version rules ${id}`);
      if (!sameEntry(he.source, be.source)) covered(`source changed ${id}`);
      if (!sameEntry(he.provenance, be.provenance)) covered(`provenance changed ${id}`);
      if (atH === true && disclaimerDropped(be.description, he.description)) reason(`disclaimer dropped ${id}`);
    }

    // 5. The checks job on <B>, and the review job of the same run.
    const run = await prRun({ pr, head: H, env });
    const detail = run.error ? run.error
      : run.jobs?.checks !== 'success' ? `the checks job concluded ${oneLine(run.jobs?.checks)}`
        : run.base !== B ? `the checks job ran on base ${oneLine(run.base)}` : null;
    if (detail) reason(`checks not green on ${B} (${oneLine(detail)})`);
    else say(`checks job success on ${B} (run ${run.runId})`);
    // The review job of the same run: green means it ran to a verdict check.yml accepts (step 6 recomputes the classes either way).
    if (!run.error) {
      const rv = run.jobs?.review;
      if (rv !== 'success') reason(`review job not green (${rv === undefined ? 'no review job in the run' : `the review job concluded ${oneLine(rv)}`})`);
      else say(`review job success (run ${run.runId})`);
    }

    // 6. The review classes, recomputed on the trees of <B> and <H>.
    const TB = path.join(tmp, 'base');
    const TH = path.join(tmp, 'head');
    const wb = writeCommitTree({ repo: repoDir, rev: B, out: TB });
    const wh = wb.ok ? writeCommitTree({ repo: repoDir, rev: H, out: TH }) : wb;
    if (!wh.ok) reason(`review not run (${oneLine(wh.why)})`);
    else {
      const args = ['--base', TB, '--head', TH]; // no --author: see the header, check 6
      if (o['archive-cache'] !== undefined) args.push('--archive-cache', o['archive-cache']);
      if (o['mirror-url'] !== undefined) args.push('--mirror-url', o['mirror-url']);
      const c = await runReview(args, env);
      const lines = c.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean);
      const last = lines.at(-1) ?? '';
      let classes = null;
      if (last === 'NO REVIEW NEEDED' && c.code === 0) classes = [];
      else if (/^CHECKS FAILED [0-9]+$/.test(last) && c.code === 1) reason('review checks failed');
      else if (/^NEEDS REVIEW [a-z-]+(?: [a-z-]+)*$/.test(last) && c.code === 3) {
        classes = last.slice('NEEDS REVIEW '.length).split(' ');
        if (!classes.every((x) => CLASSES.has(x))) stop('check.mjs review named a class this tool does not know');
      } else stop(`check.mjs review gave no verdict this tool reads (exit ${c.code})`);
      for (const x of classes ?? []) {
        if (ALLOWED.has(x) || (x === 'maintenance' && kind === 'VENDOR-ONLY')) continue;
        if (x !== 'wasm') { covered(`class ${x}`); continue; }
        if (!o['wasm-comments']) {
          covered('class wasm (--wasm-comments not given)');
          if (!own) continue; // our own pull request: the comments are read all the same, for a FAIL and a missing reading
        }
        const flagged = lines.map((l) => /^FLAG wasm C10 (\S+) (\S+): /.exec(l)).filter(Boolean).map((m) => ({ id: m[1], version: m[2] }));
        if (flagged.length === 0) { reason('class wasm (no FLAG wasm line to match)'); continue; }
        const mine = await lastLines();
        for (const f of flagged) {
          const t = /^[a-z0-9.-]+$/.test(f.id) ? (() => { try { return fs.readFileSync(path.join(TH, 'entries', `${f.id}.json`), 'utf8'); } catch { return null; } })() : null;
          const e = t === null ? null : parseJson(t);
          const v = e && isObj(e.value) && Array.isArray(e.value.versions) ? e.value.versions.find((x2) => isObj(x2) && x2.version === f.version) : null;
          const sha = v && typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/.test(v.sha256) ? v.sha256 : null;
          // The newest verdict for this version decides: a later FAIL, NOT FIRST PARTY or ERROR withdraws an earlier PASS.
          const head = `${f.id}@${f.version}`;
          const newest = mine.findLast((l) => WASM_VERDICT.exec(l)?.[1] === head);
          if (!sha || newest !== `WASM-CHECK PASS ${head} sha256 ${sha}`) {
            const at = `${shown(f.id)}@${shown(f.version)}`;
            // A FAIL, NOT FIRST PARTY or ERROR line is a failed check, whoever opened the pull request; a missing reading is not.
            // NOT FIRST PARTY says only that wasm-check does not read it: for a third-party entry the owner does.
            const unjudged = newest === undefined || newest.startsWith('WASM-CHECK PASS ') || (third.includes(shown(f.id)) && newest.startsWith('NOT FIRST PARTY '));
            (sha && unjudged ? covered : reason)(`class wasm (no WASM-CHECK PASS comment for ${at})`);
            unread.push(at);
          }
        }
      }
    }

    // 7. The reviewer's identity, nowhere in <H>.
    const id = await identityHits(repoDir, H, who, env);
    if (id.error) stop(id.error);
    if (id.paths.length || id.files.length || id.commits.length) reason(`reviewer identity written at ${H}`);

    // Our own pull request: what is left is either something to fix or the owner's word to release. Neither asks him for a phrase or a
    // hash. A third-party entry in it is read by the owner first (POLICY.md "Human review"); that waives no other check.
    if (own && reasons.length > 0) {
      say(`OWN PR: NOT READY ${reasons.join('; ')}`);
      return 5;
    }
    if (own && notes.length > 0) {
      say(`OWN PR: merge on the release word (checks green for ${H} onto ${B}${reviewed ? ', independent review recorded' : ''}`
        + `${third.length > 0 ? `, after the owner has read the third-party entry ${third.join(' ')}` : ''}`
        + `${unread.length > 0 ? `, after the R2 and R3 reading of ${unread.join(' ')} is recorded in a comment` : ''})`);
      return 4;
    }
    if (reasons.length === 0 && (kind === 'ENTRIES-ONLY' || kind === 'VENDOR-ONLY')) {
      say(`AUTO-MERGE ALLOWED ${H} onto ${B} (${kind})`);
      return 0;
    }
    if (reasons.length === 0) stop('no reason found, but the scope is not ENTRIES-ONLY or VENDOR-ONLY');
    say(`OWNER MERGE ${reasons.join('; ')}`);
    return 3;
  } catch (e) {
    say(`ERROR: ${e instanceof Stop ? e.message : `unexpected failure (${e?.message ?? e})`}`);
    return 1;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await autoMerge(process.argv.slice(2));
}
