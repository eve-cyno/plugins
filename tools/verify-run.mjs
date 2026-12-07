#!/usr/bin/env node
// tools/verify-run.mjs: the check after a production run of publish.yml or resign.yml (plan T6, brief item 4), in place of reading
// the Discord head log and of the owner's part in moving the trusted worktree. Run it from the trusted worktree:
//   node ../eve-cyno-plugins-trusted/tools/verify-run.mjs --run <id> --repo-dir <checkout> --ledger <file> [--first]
// <B> is the run's commit, <T> the trusted worktree's HEAD (trustedHead: the checkout this file belongs to, clean). All must hold:
// 1. the run is a run of publish.yml or resign.yml that eve-cyno/plugins started by an event of that workflow, on main, attempt 1;
//    reviewRun (tools/approved-base.mjs): the reviewer of environment index approved it, and jobs sign and upload of attempt 1
//    succeeded (sign runs only for target production); the reviewer of environment mirror approved it too (ruling R1, option F);
// 2. no run of either workflow created after it has a job upload that was not skipped (fail closed: one that failed or is still
//    running may have changed the live index, so the live index is not shown to be this run's);
// 3. <T> is an ancestor of <B> (git merge-base --is-ancestor in --repo-dir);
// 4. the live index under /v1/ verifies with the pinned index keys (readLive), and its generated is at or after the run's
//    run_started_at and at most HEAD_MAX_AHEAD_MS ahead of now;
// 5. the live catalog is the one <B>'s tree builds (treeDiff on <B> written by writeCommitTree): no version missing or extra, and the
//    revocations are revoked.json's;
// 6. every archive of a version the catalog holds and <T>'s tree does not (the versions added in <T>...<B>) is fetched, paced, and
//    has the size and SHA-256 the catalog names;
// 7. the ledger (ruling R11, ~/.local/state/eve-cyno/plugins-verified.tsv; always named with --ledger) is a regular file whose newest
//    line has a generated older than the live one (no replay of an older verified head); a missing ledger only with --first, which
//    creates it, and --first with a ledger is refused.
// On PASS it prints VERIFIED run <id> commit <B> generated <iso> head-sha256 <hex>, appends that line tab-separated to the ledger,
// and prints the move commands of docs/RUNBOOK.md for <B> without running them, with npm ci --ignore-scripts when package-lock.json
// changed in <T>...<B> (read package.json and the lock there first). It never downloads a run's artifacts and never prints the
// reviewers' logins or ids.
// Caveat: trustedHead proves the tracked files of the trusted worktree only. Ignored files are not looked at, node_modules above
// all, and this tool loads ajv and semver from there (through tools/lib/indexbuild.mjs and tools/lib/entries.mjs): <T> is no proof
// of those packages; the worktree's own npm ci --ignore-scripts after the owner read the lock is.
// Exit 0: PASS; 1: FAIL: <reason> (a check did not hold) or ERROR: <reason> (something could not be read); 2: usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REPO, getAll, getJson, oneLine, printableLine } from './lib/github.mjs';
import { readReviewer } from './lib/reviewer.mjs';
import { HEAD_MAX_AHEAD_MS, PREFIXES, fetchArchive, indexKeys, pacer, readJson, readLive, sha256, treeDiff } from './lib/indexbuild.mjs';
import { readEntries, toIndexSource } from './lib/entries.mjs';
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
  return ok ? { generated: f[6] } : { why: 'its newest line is not a VERIFIED line of this tool' };
}

/** The ledger before any request: { exists, generated? } or { why }. */
function readLedger(ledger, first) {
  let st = null;
  try { st = fs.lstatSync(ledger); } catch (e) { if (e.code !== 'ENOENT') return { why: `cannot be read (${e.code ?? 'error'})` }; }
  if (st === null) return first ? { exists: false } : { why: 'does not exist: --first only for the first verified run' };
  if (first) return { why: 'exists: --first only when there is no ledger yet' };
  if (!st.isFile()) return { why: 'is not a regular file' };
  const n = newestLine(fs.readFileSync(ledger, 'utf8'));
  return n.why ? { why: n.why } : { exists: true, generated: n.generated };
}

/** A path as one shell word: unquoted when it holds only safe characters. */
const shellWord = (p) => (/^[A-Za-z0-9_./+-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`);

/** `${id} ${version} ${sha256}` of every version that `tree`'s entries and revoked.json put into a catalog: { keys } or { why }. */
function treeVersions(tree) {
  const read = readEntries(path.join(tree, 'entries'));
  if (read.problems.length > 0) return { why: "the trusted HEAD's entries cannot be read" };
  const rev = readJson(tree, 'revoked.json');
  if (!Array.isArray(rev.value)) return { why: "the trusted HEAD's revoked.json is not a JSON list" };
  const entries = read.entries.map((x) => x.entry);
  try {
    const src = toIndexSource(entries, rev.value, (id, v) => entries.find((e) => e.id === id).versions.find((x) => x.version === v).sha256);
    return { keys: new Set(src.plugins.flatMap((l) => l.versions.map((v) => `${l.id} ${v.version} ${v.archive}`))) };
  } catch (e) {
    return { why: `the trusted HEAD's entries cannot be mapped to a catalog (${oneLine(e?.message ?? 'error')})` };
  }
}

/**
 * The checks of the header for run `runId`: { code, lines }. `env`: the environment gh and git run with; `repoDir`: a checkout holding
 * <T> and <B>; `trustedDir`: the trusted worktree (the CLI passes the checkout it runs from); `ledger`: the ledger file; `first`: the
 * ledger may be missing. For tests only: `prefix` (a local server), `keys` (throwaway keys), `now` and `pace`.
 */
export async function verifyRun({ runId, env, repoDir, trustedDir, ledger, first = false, prefix = PREFIXES.production, keys = null, now = Date.now, pace = pacer() }) {
  const lines = [];
  const done = (code, line) => { if (line) lines.push(oneLine(line)); return { code, lines }; };
  const fail = (why) => done(1, `FAIL: ${why}`);
  const error = (why) => done(1, `ERROR: ${why}`);
  const opts = { env };
  if (printableLine(trustedDir) !== trustedDir) return error('the trusted worktree\'s path is not printable ASCII, so the move commands cannot be printed');
  const t = trustedHead(trustedDir, env);
  if (t.why) return error(`trusted worktree ${oneLine(trustedDir)} ${oneLine(t.why)}`);
  const T = t.head;
  const led = readLedger(ledger, first);
  if (led.why) return error(`ledger ${oneLine(ledger)} ${led.why}`);
  let k = keys;
  if (k === null) {
    const ik = indexKeys();
    if (ik.why) return error(ik.why);
    k = ik.keys;
  }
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
    const B = u.head_sha;
    lines.push(`B ${B} from ${label(u)}`);
    const index = await readReviewer('index', opts);
    if (index.error) return error(index.error);
    const s = await reviewRun(u, index.id, opts);
    if (s.why) return fail(`${label(u)}: ${s.why}`);
    if (s.sign || s.upload) return fail(`${label(u)}: ${s.sign || s.upload}`);
    const mirror = await readReviewer('mirror', opts);
    if (mirror.error) return error(mirror.error);
    const ap = await getJson(`${R}/actions/runs/${runId}/approvals`, opts);
    if (ap.error) throw ap;
    if (!Array.isArray(ap.value)) return error(`${R}/actions/runs/${runId}/approvals: the answer is not a list`);
    const mirrored = ap.value.some((a) => isObj(a) && a.state === 'approved' && isObj(a.user) && a.user.id === mirror.id
      && Array.isArray(a.environments) && a.environments.some((e) => isObj(e) && e.name === 'mirror'));
    if (!mirrored) return fail(`${label(u)}: no approval of mirror by the environment's reviewer`);
    lines.push('run: attempt 1, index and mirror approved by their reviewers (logins and ids not printed), sign and upload succeeded');

    // 2. No later upload.
    const newer = (await listRuns(opts)).filter((x) => x.id !== runId && (x.created_at > u.created_at || (x.created_at === u.created_at && x.id > runId)));
    for (const x of newer) {
      const js = await getAll(`${R}/actions/runs/${x.id}/jobs?filter=all&per_page=100`, 'jobs', opts);
      if (js.error) throw js;
      const up = js.items.find((j) => !isObj(j) || (j.name === 'upload' && j.conclusion !== 'skipped'));
      if (up) return fail(`${wfOf(x) ? label(x) : `run ${x.id}`} was created later and has a job upload that was not skipped (${oneLine(isObj(up) ? up.conclusion ?? 'not concluded' : 'unreadable')}): the live index may be that run's`);
    }
    lines.push(`later runs: ${newer.length}, none with an upload`);

    // 3. Ancestry.
    if (!isCommit(repoDir, B, env)) return error(`${B} is not a commit in ${oneLine(repoDir)}`);
    if (!isCommit(repoDir, T, env)) return error(`the trusted HEAD ${T} is not a commit in ${oneLine(repoDir)}`);
    const anc = git(repoDir, ['merge-base', '--is-ancestor', T, B], env);
    if (anc.why && anc.status === 1) return fail(`the trusted HEAD ${T} is not an ancestor of ${B}`);
    if (anc.why) return error(`git merge-base in ${oneLine(repoDir)}: ${anc.why}`);

    // 4. The live head.
    const l = await readLive({ prefix, keys: k, pace });
    if (l.status === 'unreadable') return error(`the live index cannot be read now (${l.why}); run again later`);
    if (l.status !== 'ok') return fail(`the live index does not verify: ${l.status === 'missing' ? 'index.json answers 404' : l.why}`);
    const generated = l.head.generated;
    const gen = Date.parse(generated), started = Date.parse(u.run_started_at);
    if (!Number.isFinite(started)) return error(`${label(u)} names no run_started_at`);
    if (!Number.isFinite(gen)) return fail(`the live head's generated ${generated} is not a time`);
    if (gen < started) return fail(`the live head was generated ${generated}, before the run started (${u.run_started_at}): it is not this run's`);
    if (gen > now() + HEAD_MAX_AHEAD_MS) return fail(`the live head's generated ${generated} is more than ${HEAD_MAX_AHEAD_MS / 1000} s ahead of now`);
    const headSha = sha256(l.headBytes);

    // 5. The catalog is <B>'s.
    const bTree = path.join(work, 'B'), tTree = path.join(work, 'T');
    const wb = writeCommitTree({ repo: repoDir, rev: B, out: bTree });
    if (!wb.ok) return error(`the tree of ${B}: ${wb.why}`);
    const diff = treeDiff(bTree, l.catalog);
    if (diff.length > 0) return fail(`the live catalog is not ${B}'s: ${diff.slice(0, 3).join('; ')}${diff.length > 3 ? ` and ${diff.length - 3} more` : ''}`);

    // 6. The archives added in <T>...<B>.
    const wt = writeCommitTree({ repo: repoDir, rev: T, out: tTree });
    if (!wt.ok) return error(`the tree of ${T}: ${wt.why}`);
    const had = treeVersions(tTree);
    if (had.why) return error(had.why);
    const added = l.catalog.plugins.flatMap((p) => p.versions.filter((v) => !had.keys.has(`${p.id} ${v.version} ${v.archive.sha256}`)));
    for (const [i, v] of added.entries()) {
      if (!v.archive.url.startsWith(prefix)) return fail(`an archive URL is not under ${prefix}`);
      const bad = await fetchArchive(prefix, v.archive.url.slice(prefix.length), v.archive.size, v.archive.sha256, path.join(work, `a${i}.zip`), pace);
      if (bad) return fail(`added archive ${bad}`);
    }
    lines.push(`archives added in ${T}...${B}: ${added.length}, each its size and SHA-256`);

    // 7. No replay.
    if (led.exists && !(Date.parse(led.generated) < gen)) {
      return fail(`replay: the ledger's newest line has generated ${led.generated}, not older than the live head's ${generated}`);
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
    return done(0);
  } catch (e) {
    return error(oneLine(e && e.error ? e.error : e));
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
