#!/usr/bin/env node
// tools/verify-run.mjs: the check after a production run of publish.yml or resign.yml (plan T6, brief item 4), in place of reading
// the Discord head log and of the owner's part in moving the trusted worktree. Run it from the trusted worktree:
//   node ../eve-cyno-plugins-trusted/tools/verify-run.mjs --run <id> --repo-dir <checkout> --ledger <file> [--first]
// <B> is the run's commit, <T> the trusted worktree's HEAD (trustedHead: the checkout this file belongs to, clean). All must hold:
// 1. the run is a run of publish.yml or resign.yml that eve-cyno/plugins started by an event of that workflow, on main, attempt 1;
//    reviewRun (tools/approved-base.mjs): the reviewer of environment index approved it, and jobs sign and upload of attempt 1
//    succeeded (sign runs only for target production), and so did job verify of attempt 1; the reviewer of environment mirror
//    approved it too (ruling R1, option F; one approval entry may name both environments);
// 2. the run's created_at is an ISO time, the run is among the listed runs of both workflows, and no run listed as created after it
//    has a job upload that was not skipped (fail closed: one that failed, is still running or had target test may have changed the
//    live index or cannot be told apart, so the live index is not shown to be this run's); checked again after the live index is read;
// 3. <T> is an ancestor of <B> (git merge-base --is-ancestor in --repo-dir);
// 4. the live index under /v1/ verifies with the pinned index keys (readLive), and its generated is at or after the run's
//    run_started_at and at most HEAD_MAX_AHEAD_MS ahead of now;
// 5. the live catalog is the one <B>'s tree builds (treeDiff on <B> written by writeCommitTree; data of <B> only, no code of <B> is
//    loaded): no version missing or extra, and the revocations are revoked.json's;
// 6. tools/publish/verify-live.mjs --target production, the file beside this one (so the trusted worktree's code, never <B>'s), run
//    as a child process without the gh token, exits 0 and its verdict names the same generated: the head, its Cache-Control and
//    Date, the catalog and every archive of the live catalog (size, SHA-256 and contents), whatever the trusted worktree last saw;
//    a read that says nothing about the index (its FAIL unreadable line: another status such as 429 or 503, a network error, a
//    time-out) is an ERROR, run again later, as a live index that cannot be read in step 4 is (read-only, a read refused as "not
//    reachable" is made once more with no redirect followed: a status other than 2xx, 5xx or 429 (a 3xx, a 403 or a 404 included)
//    or a certificate or TLS error is no passing network error);
// 7. the ledger (ruling R11, ~/.local/state/eve-cyno/plugins-verified.tsv; always named with --ledger) is a regular file whose newest
//    line has a generated older than the live one (no replay of an older verified head); a missing ledger only with --first, which
//    creates it, and --first with a ledger is refused.
// On PASS it prints VERIFIED run <id> commit <B> generated <iso> head-sha256 <hex>, appends that line tab-separated to the ledger,
// and prints the move commands of docs/RUNBOOK.md for <B> without running them, with npm ci --ignore-scripts when package-lock.json
// changed in <T>...<B> (read package.json and the lock there first). It never downloads a run's artifacts and never prints the
// reviewers' logins or ids.
// Caveat: trustedHead proves the tracked files of the trusted worktree only. Ignored files are not looked at, node_modules above
// all, and this tool loads ajv and semver from there (through tools/lib/indexbuild.mjs and tools/lib/entries.mjs): <T> is no proof
// of those packages; the worktree's own npm ci --ignore-scripts from a reviewed lock is.
// approved-base.mjs runs these checks read-only (readOnly: no ledger line, no move commands) for <A> when <A> is not <T>, and reads
// the verdict's reason (see verifyRun) to tell a run it may go on from (option 1) from one that stops.
// Exit 0: PASS; 1: FAIL: <reason> (a check did not hold) or ERROR: <reason> (something could not be read); 2: usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REPO, getAll, getJson, oneLine, printableLine } from './lib/github.mjs';
import { readReviewer } from './lib/reviewer.mjs';
import { spawn } from 'node:child_process';
import { HEAD_MAX_AHEAD_MS, PREFIXES, indexKeys, pacer, readLive, sha256, treeDiff } from './lib/indexbuild.mjs';
import { writeCommitTree } from './lib/basetree.mjs';
import { git, isCommit, label, listRuns, notOnMain, notOwnRun, reviewRun, trustedHead, wfOf } from './approved-base.mjs';

const R = `repos/${REPO}`;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const HEX64 = /^[0-9a-f]{64}$/;
/** The fields of a ledger line, tab-separated: VERIFIED run <id> commit <B> generated <iso> head-sha256 <hex>. */
const LEDGER_WORDS = ['VERIFIED', 'run', null, 'commit', null, 'generated', null, 'head-sha256', null];

/** The newest line of the ledger text `text`: { generated } or { why }. */
function newestLine(text) {
  if (!text.endsWith('\n')) return { why: 'does not end with a line break' };
  const lines = text.split('\n').filter((l) => l !== '');
  if (lines.length === 0) return { why: 'holds no line (a ledger is created by --first with its first line)' };
  const f = lines.at(-1).split('\t');
  const ok = f.length === LEDGER_WORDS.length && LEDGER_WORDS.every((w, i) => w === null || f[i] === w)
    && /^[1-9][0-9]{0,15}$/.test(f[2]) && /^[0-9a-f]{40}$/.test(f[4]) && ISO_RE.test(f[6]) && HEX64.test(f[8]);
  return ok ? { run: Number(f[2]), commit: f[4], generated: f[6] } : { why: 'its newest line is not a VERIFIED line of this tool' };
}

/** The ledger before any request: { exists, run?, commit?, generated? } or { why }. */
function readLedger(ledger, first) {
  let st = null;
  try { st = fs.lstatSync(ledger); } catch (e) { if (e.code !== 'ENOENT') return { why: `cannot be read (${e.code ?? 'error'})` }; }
  if (st === null) return first ? { exists: false } : { why: 'does not exist: --first only for the first verified run' };
  if (first) return { why: 'exists: --first only when there is no ledger yet' };
  if (!st.isFile()) return { why: 'is not a regular file' };
  const n = newestLine(fs.readFileSync(ledger, 'utf8'));
  return n.why ? { why: n.why } : { exists: true, ...n };
}

/** The ledger's newest VERIFIED line, read only: { exists: true, run, commit, generated } or { why } (approved-base's recovery). */
export const newestVerified = (ledger) => readLedger(ledger, false);

/** A path as one shell word: unquoted when it holds only safe characters. */
const shellWord = (p) => (/^[A-Za-z0-9_./+-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`);

const VERIFY_LIVE = fileURLToPath(new URL('./publish/verify-live.mjs', import.meta.url));
const VERIFY_LIVE_TIMEOUT_MS = 30 * 60_000;
const OUT_MAX = 4 * 1024 * 1024;

/**
 * verify-live.mjs, the trusted worktree's own (VERIFY_LIVE), on `prefix`: { code, last } (`last`: the last FAIL line, else the last
 * line of its output) or { why }. Its environment holds PATH, HOME and TMPDIR only: it needs no token. Asynchronous, so a live side
 * served by this process (the tests) keeps answering.
 */
function verifyLive({ prefix, keyFiles, env }) {
  const args = [VERIFY_LIVE, '--target', 'production', '--in', os.tmpdir()];
  if (prefix !== PREFIXES.production) args.push('--prefix', prefix);
  for (const k of keyFiles) args.push('--key', k);
  const childEnv = {};
  for (const n of ['PATH', 'HOME', 'TMPDIR']) if (typeof env?.[n] === 'string') childEnv[n] = env[n];
  return new Promise((resolve) => {
    let out = '', err = '', size = 0;
    let c;
    try { c = spawn(process.execPath, args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: VERIFY_LIVE_TIMEOUT_MS, windowsHide: true }); }
    catch (e) { resolve({ why: `verify-live could not run (${e.code ?? 'error'})` }); return; }
    const take = (d, toOut) => { size += d.length; if (size <= OUT_MAX) { if (toOut) out += d; else err += d; } };
    c.stdout.on('data', (d) => take(d, true));
    c.stderr.on('data', (d) => take(d, false));
    c.on('error', (e) => resolve({ why: `verify-live could not run (${e.code ?? 'error'})` }));
    c.on('close', (code, signal) => {
      if (code === null) { resolve({ why: `verify-live ended by ${signal}` }); return; }
      const lines = out.split('\n').filter((l) => l !== '');
      const failLine = lines.filter((l) => l.startsWith('FAIL ')).at(-1);
      resolve({ code, last: failLine ?? lines.at(-1) ?? err.split('\n').find(Boolean) ?? 'no output' });
    });
  });
}

/**
 * The step of job upload that writes to the mirror, in publish.yml and in resign.yml (the job's last step; a test reads both
 * workflows). Every step before it only reads: GitHub's own "Set up job", the checkout, Node, the downloads, the checks.
 */
export const UPLOAD_STEPS = new Set([
  'Upload to the mirror (create-only archives and catalog, then compare-and-swap of the signature and the head)',
  'Upload the signature and the head (compare-and-swap on the live ETags)',
]);
/**
 * Whether an upload job really started: its upload step (UPLOAD_STEPS) is in progress or ran (completed, not skipped). A job
 * waiting, queued or pending, one in progress on its earlier steps, or one that ended before its upload step, has not written to
 * the live index.
 */
const uploadStarted = (j) => Array.isArray(j.steps) && j.steps.some((st) => isObj(st) && UPLOAD_STEPS.has(st.name)
  && (st.status === 'in_progress' || (st.status === 'completed' && st.conclusion !== 'skipped')));

/**
 * The later-runs check for run `u`: { count } or { why } (a FAIL: a later upload) or { wait } (a FAIL: read-only only, a later
 * upload not started yet) or { error }. The run must be listed itself, so a list that does not reach it cannot hide a later run.
 * `readOnly` (approved-base's recovery): only an upload that really started (uploadStarted) is a newer upload; a later upload not
 * skipped that has not started yet is a wait, one that completed without its upload step (it failed or was cancelled before it)
 * or a job that cannot be read is a stop the owner decides on (returned as a wait: a FAIL of no option-1 reason), and either wins
 * over a newer upload.
 */
async function laterUploads(u, opts, exceptRun = null, readOnly = false) {
  const runs = await listRuns(opts);
  for (const x of runs) if (!ISO_RE.test(x.created_at)) return { error: `listed run ${x.id} has a created_at that is not an ISO time` };
  if (!runs.some((x) => x.id === u.id)) return { error: `${label(u)} is not among the listed runs of publish.yml and resign.yml, so no later run can be ruled out` };
  const at = Date.parse(u.created_at);
  const newer = runs.filter((x) => x.id !== u.id && (Date.parse(x.created_at) > at || (Date.parse(x.created_at) === at && x.id > u.id)));
  let started = null; // read-only: the first newer upload that started, returned once no later run has one waiting
  for (const x of newer) {
    const js = await getAll(`${R}/actions/runs/${x.id}/jobs?filter=all&per_page=100`, 'jobs', opts);
    if (js.error) return js;
    // exceptRun: the run approved-base is asked about, whose upload is still waiting for that approval.
    const ups = js.items.filter((j) => !isObj(j) || (j.name === 'upload' && j.conclusion !== 'skipped' && !(x.id === exceptRun && j.conclusion === null)));
    const name = wfOf(x) ? label(x) : `run ${x.id}`;
    if (!readOnly) {
      if (ups.length > 0) {
        const up = ups[0];
        return { why: `${name} is later and has an upload not skipped (${oneLine(isObj(up) ? up.conclusion ?? 'not concluded' : 'unreadable')}): the live index may be its; a run with target test counts too, then verify the next production run instead` };
      }
      continue;
    }
    const idle = ups.find((j) => !isObj(j) || !uploadStarted(j));
    if (idle) {
      const owner = `stop; the owner decides (his yes to going on from ${u.head_sha})`;
      if (!isObj(idle)) return { wait: `${name} is later and one of its jobs cannot be read, so its upload may have started: ${owner}` };
      const state = `status ${oneLine(idle.status ?? 'none')}, conclusion ${oneLine(idle.conclusion ?? 'none')}`;
      if (idle.status === 'completed') {
        return { wait: `${name} is later and its upload never started (${state}): it ended before its upload step ran; ${owner}` };
      }
      return { wait: `${name} is later and its upload has not started (${state}): wait for that run to end, then run approved-base again` };
    }
    if (ups.length > 0 && !started) started = { why: `${name} is later and has an upload not skipped (${oneLine(ups[0].conclusion ?? 'not concluded')}): the live index may be its; a run with target test counts too, then verify the next production run instead` };
  }
  return started ?? { count: newer.length };
}

/**
 * The reason of a live read that failed without a verdict on what is served: 'unreadable' (a later read may succeed: no answer, a
 * broken transfer, an HTTP 5xx or 429) or 'unclassified' (any other status, a 403 or a 404 included). The vendored reader refuses
 * a redirect and a certificate error as "not reachable", the words of a network error: read-only, probeLive tells them apart.
 */
const transientLive = (why) => (/not reachable|the transfer broke off|HTTP (5[0-9]{2}|429)\b/.test(String(why)) ? 'unreadable' : 'unclassified');

/** Whether the error code `code` of a failed fetch is a certificate or TLS failure (not a time-out, a refused or reset connection). */
export const certFailure = (code) => typeof code === 'string' && !/TIMEOUT/.test(code)
  && /^(CERT_|UNABLE_TO_(GET|VERIFY|DECRYPT|DECODE)|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|ERR_TLS_|ERR_SSL_)/.test(code);
const PROBE_TIMEOUT_MS = 30_000;

/**
 * Read-only only: the file a "not reachable" read failed on (named in `why`, under `prefix`), read once more following no redirect.
 * Resolves a note when that read is no passing network error ('HTTP <status>' for any status but 2xx, 5xx or 429: a redirect, a
 * 403 or a 404 included; a certificate or TLS error) or null (it answered 2xx, 5xx or 429, or failed as a network error or a
 * time-out would). The body is never read.
 */
async function probeLive(prefix, why, pace) {
  const m = /(?:^|\s)([A-Za-z0-9._/-]+): not reachable/.exec(why);
  const name = m && !m[1].startsWith('/') && !m[1].split('/').includes('..') ? m[1] : 'index.json';
  await pace();
  try {
    const res = await fetch(prefix + name, { redirect: 'manual', headers: { 'User-Agent': 'EVE-Cyno-plugins-verify' }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    try { await res.body?.cancel(); } catch { /* the body is not needed */ }
    const passing = (res.status >= 200 && res.status < 300) || (res.status >= 500 && res.status < 600) || res.status === 429;
    return passing ? null : `HTTP ${res.status}`;
  } catch (e) {
    const code = e?.cause?.code ?? e?.code;
    return certFailure(code) ? `a certificate or TLS error (${code})` : null;
  }
}

/**
 * The checks of the header for run `runId`: { code, lines, reason }. `env`: the environment gh and git run with; `repoDir`: a checkout
 * holding <T> and <B>; `trustedDir`: the trusted worktree (the CLI passes the checkout it runs from); `ledger`: the ledger file;
 * `first`: the ledger may be missing. `reason` classifies the verdict for approved-base's recovery: 'pass'; 'unreadable' (the API or
 * the live index could not be read now, for a reason a later read may get past: a time-out, a 5xx, a 429, a rate limit, a list read
 * while it changed, a network error); 'cancelled' (the run was cancelled after its upload, so job verify did not run to its end);
 * 'newer-upload' (a later run has an upload not skipped; read-only: one whose upload step started); 'local' (a local check: the
 * trusted worktree, the ledger, the keys, git in --repo-dir (<B> or <T> not a commit there), the tree of <B>, verify-live that
 * could not run or refused its arguments); 'unclassified' (every other FAIL or ERROR). `readOnly` (approved-base only): run every
 * check but write no ledger line and print no move commands; a run cancelled after its upload is reported only once every other
 * check held, and a pass is VERIFIABLE, not VERIFIED; a later upload not started yet and a run of <A> not ended yet are FAILs that
 * say to wait, a later upload that ended before its upload step is a FAIL the owner decides on, and a live read refused as "not
 * reachable" that answers a status other than 2xx, 5xx or 429 or is a certificate or TLS error (probeLive) is an unclassified ERROR. `exceptRun`: a later run whose
 * upload has not concluded yet is no refusal (the run waiting for approved-base's answer).
 * For tests only: `prefix` (a local server), `keyFiles` (throwaway public keys), `now` and `pace`.
 */
export async function verifyRun({ runId, env, repoDir, trustedDir, ledger, first = false, readOnly = false, exceptRun = null, prefix = PREFIXES.production, keyFiles = [], now = Date.now, pace = pacer() }) {
  const lines = [];
  const done = (code, line, reason) => { if (line) lines.push(oneLine(line)); return { code, lines, reason }; };
  const fail = (why, reason = 'unclassified') => done(1, `FAIL: ${why}`, reason);
  const error = (why, reason = 'unclassified') => done(1, `ERROR: ${why}`, reason);
  const opts = { env };
  // Read-only: a live read refused as "not reachable" is read once more, so a status other than 2xx, 5xx or 429 (a redirect, a 403, a 404) or a certificate error stops (probeLive).
  const probed = (why) => (readOnly && /not reachable/.test(why) ? probeLive(prefix, why, pace) : null);
  if (readOnly && first) return error('--first writes a ledger, and a read-only check writes none', 'local');
  if (printableLine(trustedDir) !== trustedDir) return error('the trusted worktree\'s path is not printable ASCII, so the move commands cannot be printed', 'local');
  const t = trustedHead(trustedDir, env);
  if (t.why) return error(`trusted worktree ${oneLine(trustedDir)} ${oneLine(t.why)}`, 'local');
  const T = t.head;
  const led = readLedger(ledger, first);
  if (led.why) return error(`ledger ${oneLine(ledger)} ${led.why}`, 'local');
  const ik = indexKeys(keyFiles);
  if (ik.why) return error(ik.why, 'local');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-verify-run-'));
  try {
    // 1. The run.
    const got = await getJson(`${R}/actions/runs/${runId}`, opts);
    if (got.error) throw got;
    const u = got.value;
    if (!isObj(u) || u.id !== runId) return error(`the answer for run ${runId} is not that run`);
    const off = notOnMain(u) || notOwnRun(u);
    if (off) return fail(`run ${runId} is not a run of publish.yml or resign.yml that ${REPO} started on main: ${off}`);
    if (u.run_attempt !== 1) return fail(`${label(u)} is attempt ${oneLine(u.run_attempt)}, not attempt 1`);
    if (typeof u.created_at !== 'string' || !ISO_RE.test(u.created_at)) return error(`run ${runId} names a created_at that is not an ISO time`);
    const B = u.head_sha;
    lines.push(`B ${B} from ${label(u)}`);
    const index = await readReviewer('index', opts);
    if (index.error) throw index;
    const s = await reviewRun(u, index.id, opts);
    if (s.why) return fail(`${label(u)}: ${s.why}`);
    // Cancelled after its upload: sign and upload succeeded and job verify did not run to its end. A read-only check goes on, so
    // every other check still holds or stops, and reports it last.
    const cancelled = u.conclusion === 'cancelled' && !s.sign && !s.upload && /^job verify concluded (cancelled|skipped)$/.test(s.verify);
    let deferred = null;
    if (cancelled && readOnly) deferred = `${label(u)}: ${s.verify}`;
    else if (cancelled) return fail(`${label(u)}: ${s.verify}`, 'cancelled');
    else if (s.sign || s.upload || s.verify) {
      // Read-only: a run still running, or cancelled before its verify job is listed, has no verdict yet.
      const early = readOnly && (u.status !== 'completed' || (u.conclusion === 'cancelled' && /^0 jobs named verify$/.test(s.verify ?? '')));
      return fail(`${label(u)}: ${s.sign || s.upload || s.verify}${early ? ': wait for the run to end, then run approved-base again' : ''}`);
    }
    const mirror = await readReviewer('mirror', opts);
    if (mirror.error) throw mirror;
    const ap = await getJson(`${R}/actions/runs/${runId}/approvals`, opts);
    if (ap.error) throw ap;
    if (!Array.isArray(ap.value)) return error(`${R}/actions/runs/${runId}/approvals: the answer is not a list`);
    const mirrored = ap.value.some((a) => isObj(a) && a.state === 'approved' && isObj(a.user) && a.user.id === mirror.id
      && Array.isArray(a.environments) && a.environments.some((e) => isObj(e) && e.name === 'mirror'));
    if (!mirrored) return fail(`${label(u)}: no approval of mirror by the environment's reviewer`);
    lines.push(deferred
      ? `run: attempt 1, index and mirror approved by their reviewers (logins and ids not printed), sign and upload succeeded; cancelled, so job verify did not run to its end`
      : 'run: attempt 1, index and mirror approved by their reviewers (logins and ids not printed), sign, upload and verify succeeded');

    // 2. No later upload (checked again once the live index is read).
    const later = async (when) => {
      const n = await laterUploads(u, opts, exceptRun, readOnly);
      if (n.error) return error(n.error, n.unreadable ? 'unreadable' : 'unclassified');
      if (n.wait) return fail(n.wait);
      if (n.why) return fail(n.why, 'newer-upload');
      lines.push(`later runs ${when}: ${n.count}, none with an upload`);
      return null;
    };
    const before = await later('before the live read');
    if (before) return before;

    // 3. Ancestry.
    if (!isCommit(repoDir, B, env)) return error(`${B} is not a commit in ${oneLine(repoDir)}`, 'local');
    if (!isCommit(repoDir, T, env)) return error(`the trusted HEAD ${T} is not a commit in ${oneLine(repoDir)}`, 'local');
    const anc = git(repoDir, ['merge-base', '--is-ancestor', T, B], env);
    if (anc.why && anc.status === 1) return fail(`the trusted HEAD ${T} is not an ancestor of ${B}`);
    if (anc.why) return error(`git merge-base in ${oneLine(repoDir)}: ${anc.why}`, 'local');

    // 4. The live head.
    const l = await readLive({ prefix, keys: ik.keys, pace });
    if (l.status === 'unreadable') {
      const note = await probed(l.why);
      if (note) return error(`the live index cannot be read now, and a read that follows no redirect got ${note}: no passing network error (${l.why})`);
      return error(`the live index cannot be read now (${l.why}); run again later`, transientLive(l.why));
    }
    if (l.status !== 'ok') return fail(`the live index does not verify: ${l.status === 'missing' ? 'index.json answers 404' : l.why}`);
    const generated = l.head.generated;
    const gen = Date.parse(generated), started = Date.parse(u.run_started_at);
    if (!Number.isFinite(started)) return error(`${label(u)} names no run_started_at`);
    if (!Number.isFinite(gen)) return fail(`the live head's generated ${generated} is not a time`);
    if (gen < started) return fail(`the live head was generated ${generated}, before the run started (${u.run_started_at}): it is not this run's`);
    if (gen > now() + HEAD_MAX_AHEAD_MS) return fail(`the live head's generated ${generated} is more than ${HEAD_MAX_AHEAD_MS / 1000} s ahead of now`);
    const headSha = sha256(l.headBytes);

    // 5. The catalog is <B>'s.
    const bTree = path.join(work, 'B');
    const wb = writeCommitTree({ repo: repoDir, rev: B, out: bTree });
    if (!wb.ok) return error(`the tree of ${B}: ${wb.why}`, 'local');
    const diff = treeDiff(bTree, l.catalog);
    if (diff.length > 0) return fail(`the live catalog is not ${B}'s: ${diff.slice(0, 3).join('; ')}${diff.length > 3 ? ` and ${diff.length - 3} more` : ''}`);

    // 6. verify-live: the head, the catalog and every archive, read again by the trusted worktree's own tool.
    const v = await verifyLive({ prefix, keyFiles, env });
    if (v.why) return error(v.why, 'local');
    if (v.code === 2) return error(`verify-live refused its arguments: ${v.last}`, 'local');
    if (v.code === 1 && v.last.startsWith('FAIL unreadable ')) {
      const note = await probed(v.last);
      if (note) return error(`verify-live could not read the live index now, and a read that follows no redirect got ${note}: no passing network error (${v.last})`);
      return error(`verify-live could not read the live index now (${v.last}); run again later`, transientLive(v.last));
    }
    if (v.code !== 0) return fail(`verify-live exited ${v.code}: ${v.last}`);
    if (v.last !== `LIVE VERIFIED ${prefix} generated ${generated}`) return fail(`verify-live read another head than the one checked here: ${v.last}`);
    lines.push(`verify-live: ${v.last}`);

    const after = await later('after the live read');
    if (after) return after;

    // 7. No replay.
    if (led.exists && !(Date.parse(led.generated) < gen)) {
      return fail(`replay: the ledger's newest line has generated ${led.generated}, not older than the live head's ${generated}`);
    }
    if (readOnly) {
      if (deferred) return fail(deferred, 'cancelled');
      return done(0, `VERIFIABLE run ${runId} commit ${B} generated ${generated} head-sha256 ${headSha}`, 'pass');
    }

    const verified = `VERIFIED run ${runId} commit ${B} generated ${generated} head-sha256 ${headSha}`;
    const lock = git(repoDir, ['diff', '--quiet', T, B, '--', 'package-lock.json'], env);
    if (lock.why && lock.status !== 1) return error(`git diff in ${oneLine(repoDir)}: ${lock.why}`);
    const tsv = `${verified.split(' ').join('\t')}\n`;
    if (led.exists) fs.appendFileSync(ledger, tsv);
    else {
      fs.mkdirSync(path.dirname(ledger), { recursive: true, mode: 0o700 });
      fs.writeFileSync(ledger, tsv, { flag: 'wx', mode: 0o600 });
    }
    lines.push(verified);
    const w = shellWord(trustedDir);
    lines.push('Move the trusted worktree to <B> (docs/RUNBOOK.md); this tool runs none of these:');
    lines.push(`git -C ${w} checkout -q --detach ${B}`);
    if (lock.why) {
      lines.push(`package-lock.json changed in ${T}...${B}: read package.json and the lock there, then:`);
      lines.push(`(cd ${w} && npm ci --ignore-scripts)`);
    }
    lines.push(`git -C ${w} rev-parse HEAD   # must print ${B}`);
    lines.push(`git -C ${w} status --porcelain`);
    return done(0, null, 'pass');
  } catch (e) {
    return error(oneLine(e && e.error ? e.error : e), e && e.unreadable === true ? 'unreadable' : 'unclassified');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

const USAGE = 'usage: node tools/verify-run.mjs --run <run id> --repo-dir <checkout> --ledger <file> [--first]   (run from the trusted worktree)';

async function main(argv) {
  const usage = (why) => { process.stderr.write(`${oneLine(why)}\n${USAGE}\n`); return 2; };
  let a;
  try {
    a = parseArgs({ args: argv, strict: true, allowPositionals: false,
      options: { run: { type: 'string' }, 'repo-dir': { type: 'string' }, ledger: { type: 'string' }, first: { type: 'boolean' } } }).values;
  } catch (e) { return usage(e.message); }
  if (typeof a.run !== 'string' || !/^[1-9][0-9]{0,15}$/.test(a.run) || !Number.isSafeInteger(Number(a.run))) return usage('--run must be a workflow run id');
  const dir = a['repo-dir'];
  let isDir = false;
  try { isDir = typeof dir === 'string' && dir !== '' && !dir.startsWith('-') && fs.statSync(dir).isDirectory(); } catch { isDir = false; }
  if (!isDir) return usage('--repo-dir must name an existing folder');
  if (typeof a.ledger !== 'string' || a.ledger === '' || a.ledger.startsWith('-')) return usage('--ledger <file> is required');
  // The trusted worktree is the checkout this file belongs to (trustedHead refuses a folder that is not its top level).
  const trustedDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = await verifyRun({ runId: Number(a.run), env: process.env, repoDir: path.resolve(dir), trustedDir, ledger: path.resolve(a.ledger), first: a.first === true });
  process.stdout.write(`${r.lines.join('\n')}\n`);
  return r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
