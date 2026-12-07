#!/usr/bin/env node
// tools/approved-base.mjs: plan 4.5 steps 1 and 2 as a convenience for the reviewer, who still confirms every line on the run pages
// and against the reviewer's own offline list (docs/RUNBOOK.md). Given the run under review (its commit is <B>), it prints:
// - <A>: the commit of the newest OTHER run of publish.yml or resign.yml (by created_at, then id) that this repository started by
//   an event of that workflow (head repository eve-cyno/plugins; publish.yml: event workflow_dispatch, resign.yml: workflow_dispatch
//   or schedule; a fork can change publish.yml to run on pull_request and name its branch main, so path and head_branch alone do not
//   tell; a run of another head repository is skipped before it is read, a run of this one by another event is read and may rule
//   out a first publish, but is never <A>) and that has an approval of
//   environment index by the environment's reviewer (GET .../actions/runs/<id>/approvals) and exactly one job sign and one job upload,
//   both concluded success in attempt 1 (GET .../actions/runs/<id>/jobs?filter=all, the jobs of every attempt: every job refuses any
//   attempt but the first, so a re-run's later attempts never sign or upload), with one "skip" line for every newer run and why it
//   does not count; a first attempt without that approval is skipped before its jobs are read, a re-run without it only once its
//   jobs show attempt 1 did not sign (GitHub may list a re-run's latest approvals only: unverified, docs/RUNBOOK.md); a re-run whose
//   attempt 1 cannot be read from the list, or signed with no approval listed, and an approved run with no sign job, are ERRORs;
// - the compare status of <A> to <B> (GET .../compare/<A>...<B>) and the compare view to read.
// - from the command line, the trusted worktree is the checkout this tool runs from (its top level, read with git, clean in
//   git status, untracked files included, and no tracked file marked assume-unchanged or skip-worktree in git ls-files -v): <A>
//   must be its HEAD <T>, else NO APPROVAL before the compare request (or, with --repo-dir, the recovery below; line
//   A MATCHES TRUSTED HEAD when it is); a dirty or unreadable trusted worktree is an ERROR before any request; a FIRST PUBLISH prints
//   TRUSTED HEAD <T> (that <T> is <X>, the newest commit read in full, stays the owner's check). The CI callers pass no trusted worktree.
// The reviewer is the only required reviewer of environment index, read now from GitHub (tools/lib/reviewer.mjs); no login or id is
// written in the repository, and this tool prints neither. Fail closed: any request that fails, a list that did not come back whole,
// or an environment that does not name exactly one reviewer is an ERROR, never "no approved run".
//
// - with --repo-dir, a checkout holding <A> and <B>: after the compare line, what <A>...<B> changes, read there with git, as exactly
//   one line (rangeOf; merge-scope's scopes): RANGE ENTRIES-ONLY (only entries/<id>.json and revoked.json), RANGE VENDOR <D> (those
//   and regular files under vendor/eve-cyno-host/; <D> is desktop.commit of vendor/eve-cyno-host/MANIFEST.json at <B>), RANGE OWNER
//   <names> (anything else) or RANGE REFUSED vendor+<tool> (a vendor/ change beside tools/vendor-host.mjs, tools/base-tree.mjs,
//   tools/lib/basetree.mjs or tools/lib/gitsafe.mjs: NO APPROVAL), with a NOTE line before it naming the changed entries that are not
//   firstParty: true at <B>. Without --repo-dir the output is as it was before the RANGE line.
// - the recovery, with --repo-dir, when <A> is not <T> (docs/RUNBOOK.md): <T> must be an ancestor of <A> (else NO APPROVAL, always);
//   verify-run (tools/verify-run.mjs) then runs read-only for <A> (no ledger line, nothing moved) and its reason decides; a verdict
//   that the API or the live index cannot be read is read once more. It would pass: NO APPROVAL (run it and move the trusted
//   worktree first). A local error: NO APPROVAL, with or without --owner-agreed. The API or the live index cannot be read (a
//   time-out, a 5xx, a 429, a rate limit), the run was cancelled after its upload, or a newer run's upload started: A UNVERIFIED <A>
//   and verify-run's verdict line (option 1). Any other verdict: the
//   verdict line and NO APPROVAL (stop: the owner decides), unless --owner-agreed names <A> exactly, after the owner's
//   "agree failed <A>": A FAILED <A> and the verdict line. Going on prints T <T> with <T>'s run page (the ledger's newest line, read
//   only from --ledger, default ~/.local/state/eve-cyno/plugins-verified.tsv), still checks compare <A>...<B>, and reads the range
//   and the compare view from <T>: <T>...<B>. --owner-agreed that is not the current <A> is NO APPROVAL; it is never stored.
// - the rollout bootstrap, once (docs/RUNBOOK.md, "Once: the rollout of the plugins flow"): with --rollout <T> (40 hex; never with
//   --owner-agreed; needs --repo-dir), when <A> is not <T> it replaces the recovery and goes on from <T> only if all hold: no file
//   exists at --ledger; the flag names <T> exactly; <A> is an ancestor of <T> and not <T>; job upload of <A>'s workflow
//   (.github/workflows/<wf> at <A>, read in --repo-dir with tools/lib/yamlsub.mjs) needs job sign, the shape before the plugins flow;
//   <B> descends from <T> (or is <T>). It prints ROLLOUT <A> <T>, NO LEDGER <the --ledger path it checked> and a line that <T> is the merge the
//   owner read in full, still checks
//   compare <A>...<B> (<A> is an ancestor of <T>, <T> of <B>: no conflict) and reads the range and the compare view from <T>:
//   <T>...<B>. A failed condition is NO APPROVAL (a workflow at <A> that cannot be read or told apart: ERROR); so is the flag when it
//   does not apply (<A> is <T>, or no <A>). Once a ledger exists or a run of the new shape is <A>, it never applies again.
//
// Usage: node tools/approved-base.mjs --run <run id> [--repo-dir <checkout>] [--ledger <file>] [--owner-agreed <A 40 hex> | --rollout <T 40 hex>]
//   (run from the trusted worktree)
// Exit 0: <A> found, and either it is the trusted worktree's HEAD, the recovery goes on from <T> (A UNVERIFIED or A FAILED) or the
// rollout bootstrap does (ROLLOUT), <B>
// is ahead of <A> or identical, and the range (from <A>, or from <T> in the recovery and the bootstrap) is not REFUSED; 1: NO APPROVAL
// (RANGE REFUSED and a stop of the recovery or the bootstrap included), NOT A
// FIRST PUBLISH (no <A>, but a run has an approved index and a successful sign: its signed head may have gone live, as recovery R2
// counts it) or ERROR (the range unreadable in the checkout included); 2: usage; 3: FIRST PUBLISH (no run has an approved index and a
// successful sign; allowed only under the runbook's first-publish rule).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOST, REPO, getAll, getJson, oneLine } from './lib/github.mjs';
import { gitArgs, gitEnv } from './lib/gitsafe.mjs';
import { readReviewer } from './lib/reviewer.mjs';
import { parseYaml } from './lib/yamlsub.mjs';
import { ownerReason, shown, vendorOnly } from './merge-scope.mjs';

const R = `repos/${REPO}`;
const WORKFLOWS = ['publish.yml', 'resign.yml'];
const SHA_RE = /^[0-9a-f]{40}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** The workflow file (publish.yml or resign.yml) of a run, or undefined. */
export const wfOf = (run) => (isObj(run) && typeof run.path === 'string' ? WORKFLOWS.find((w) => run.path === `.github/workflows/${w}`) : undefined);
export const label = (run) => `run ${run.id} (${wfOf(run)}, created ${oneLine(run.created_at)})`;

/**
 * Every run of publish.yml and resign.yml, newest first (by created_at, then id). Throws { error } on a failed request, a list that
 * did not come back whole, or a run without an id or created_at.
 */
export async function listRuns(opts) {
  const runs = [];
  for (const wf of WORKFLOWS) {
    const list = await getAll(`${R}/actions/workflows/${wf}/runs?per_page=100`, 'workflow_runs', opts);
    if (list.error) throw list;
    runs.push(...list.items);
  }
  for (const r of runs) {
    if (!isObj(r) || !Number.isSafeInteger(r.id) || typeof r.created_at !== 'string') throw { error: 'a listed run has no id or created_at' };
  }
  return runs.sort((x, y) => (x.created_at === y.created_at ? y.id - x.id : x.created_at < y.created_at ? 1 : -1));
}

/** Why a listed run is not a run of main with a commit, as a skip line's reason ('' when it is one). */
export function notOnMain(run) {
  if (!wfOf(run)) return `a run of ${oneLine(run.path)}`;
  if (run.head_branch !== 'main') return `on ${oneLine(run.head_branch)}, not on main`;
  if (typeof run.head_sha !== 'string' || !SHA_RE.test(run.head_sha)) return 'names no commit';
  return '';
}

/** The events that start each workflow: publish.yml only a dispatch, resign.yml a dispatch or its schedule. */
const OWN_EVENTS = { 'publish.yml': ['workflow_dispatch'], 'resign.yml': ['workflow_dispatch', 'schedule'] };

/** Why a run was not started by an event that starts its workflow ('' when it was). */
export function notOwnEvent(run) {
  const events = OWN_EVENTS[wfOf(run)] ?? [];
  if (!events.includes(run.event)) return `started by event ${oneLine(run.event ?? 'none')}, not ${events.join(' or ') || 'publish.yml or resign.yml'}`;
  return '';
}

/** Why a run's head repository is not this repository ('' when it is). */
export function notOwnRepo(run) {
  const repo = isObj(run.head_repository) && typeof run.head_repository.full_name === 'string' ? run.head_repository.full_name : null;
  return repo === REPO ? '' : `its head repository is ${oneLine(repo ?? 'none')}, not ${REPO}`;
}

/**
 * Why a run is not one that this repository started by an event of its workflow ('' when it is one). A fork can change publish.yml
 * to run on pull_request and name its branch main: that run has the path and the head_branch of a run of main, and jobs named sign
 * and upload of its own; its event is pull_request and its head repository the fork (null once the fork is deleted).
 */
export function notOwnRun(run) {
  return notOwnEvent(run) || notOwnRepo(run);
}

// reviewRun is shared with the repair path (tools/lib/repairbase.mjs), where no trusted worktree check runs: the reading names both,
// <A> as the trusted worktree's commit and, for a repair, the owner's Discord reading (ruling R3). Every message that ends with it
// stays within oneLine's 300 characters, so the reading is never cut (the values it quotes are cut to SHOWN characters).
const BY_HAND = "read every attempt on the run page; <A> must be the trusted worktree's commit; a repair reads its candidates against the "
  + 'Discord head log (docs/RUNBOOK.md, a re-run)';
const SHOWN = 20;
const short = (v) => oneLine(v ?? 'none').slice(0, SHOWN);

/**
 * A run's review state: { why } when it has no approval of environment index by the user `id` (the environment's reviewer), else
 * { why: '', sign, upload, verify }, each '' when attempt 1 of the run has exactly one job of that name and it concluded success, or
 * why not (verify is read by tools/verify-run.mjs only).
 * Every job refuses any attempt but the first at its first step, so only attempt 1 can sign or upload: the jobs are read for every
 * attempt (filter=all; each job names its run_attempt) and attempt 1 is judged, so a re-run's skipped sign and upload never hide what
 * attempt 1 did. A first attempt without the approval is skipped before its jobs are read. A re-run without it is skipped only after
 * its jobs show that attempt 1's sign did not succeed: GitHub lists the approvals of the latest attempt only (measured 2026-11-19,
 * docs/RUNBOOK.md, Measurements), and job sign is what asks for the index approval, so a sign of
 * attempt 1 that succeeded means the list lacks it. Throws { error } on a failed request, and on a re-run or approved run that names no
 * valid run_attempt, a job that names no attempt from 1 to the run's, a re-run whose list holds no job of attempt 1, a job sign or
 * upload of a later attempt that concluded success, a re-run whose attempt 1 signed without a listed approval, and an approved run
 * whose attempt 1 has no job sign.
 */
export async function reviewRun(run, id, opts) {
  const ap = await getJson(`${R}/actions/runs/${run.id}/approvals`, opts);
  if (ap.error) throw ap;
  if (!Array.isArray(ap.value)) throw { error: `${R}/actions/runs/${run.id}/approvals: the answer is not a list` };
  const approved = ap.value.some((a) => isObj(a) && a.state === 'approved' && isObj(a.user) && a.user.id === id
    && Array.isArray(a.environments) && a.environments.some((e) => isObj(e) && e.name === 'index'));
  const NO_APPROVAL = { why: "no approval of index by the environment's reviewer" };
  if (!approved && run.run_attempt === 1) return NO_APPROVAL;
  const attempt = run.run_attempt;
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw { error: `${label(run)} names no valid run_attempt (${short(attempt)}): ${BY_HAND}` };
  const all = await getAll(`${R}/actions/runs/${run.id}/jobs?filter=all&per_page=100`, 'jobs', opts);
  if (all.error) throw all;
  for (const j of all.items) {
    const n = isObj(j) ? j.run_attempt : undefined;
    if (!Number.isSafeInteger(n) || n < 1 || n > attempt) throw { error: `${label(run)}: a job names attempt ${short(n)}, not one from 1 to ${attempt}: ${BY_HAND}` };
  }
  if (attempt > 1 && !all.items.some((j) => j.run_attempt === 1)) {
    throw { error: `${label(run)} is attempt ${attempt}, and its jobs list holds no job of attempt 1: ${BY_HAND}` };
  }
  const late = all.items.find((j) => j.run_attempt > 1 && (j.name === 'sign' || j.name === 'upload') && j.conclusion === 'success');
  if (late) {
    throw { error: `${label(run)}: job ${late.name} of attempt ${late.run_attempt} concluded success: ${BY_HAND}` };
  }
  const first = all.items.filter((j) => j.run_attempt === 1);
  if (!approved) {
    if (first.some((j) => j.name === 'sign' && j.conclusion === 'success')) {
      // Job sign asks for that approval, so the list may show the latest attempt's approvals only.
      throw { error: `${label(run)} lists no index approval by the reviewer, yet attempt 1 signed: ${BY_HAND}` };
    }
    return NO_APPROVAL;
  }
  const job = (name) => {
    const js = first.filter((j) => j.name === name);
    if (js.length !== 1) return `${js.length} jobs named ${name}`;
    return js[0].conclusion === 'success' ? '' : `job ${name} concluded ${oneLine(js[0].conclusion ?? 'nothing yet')}`;
  };
  if (!first.some((j) => j.name === 'sign')) {
    throw { error: `${label(run)}: approved, 0 jobs named sign in attempt 1: ${BY_HAND}` };
  }
  return { why: '', sign: job('sign'), upload: job('upload'), verify: job('verify') };
}

const MAX_BUFFER = 256 * 1024 * 1024;

/** Runs git in `dir` (replace refs off, no redirecting variables): { out: Buffer } or { why, status }. */
export function git(dir, args, env) {
  const r = spawnSync('git', gitArgs(dir, args), { env: gitEnv(env), maxBuffer: MAX_BUFFER, timeout: 120_000, windowsHide: true });
  if (r.error) return { why: `git could not run (${r.error.code ?? r.error.message})` };
  if (r.status !== 0) return { why: `git ${args[0] === '--literal-pathspecs' ? args[1] : args[0]} exited ${r.status ?? r.signal}`, status: r.status };
  return { out: r.stdout };
}

/**
 * The HEAD commit of the trusted worktree `dir`: { head } when `dir` is the top level of a git checkout (both resolved), HEAD names a
 * commit, git status lists nothing (untracked files and submodules included; ignored files are not listed) and no tracked file is
 * marked assume-unchanged or skip-worktree (git status does not look at those files: git ls-files -v tags them lowercase or S),
 * else { why }.
 */
export function trustedHead(dir, env) {
  let real;
  try { real = fs.realpathSync(dir); } catch { return { why: 'is not a folder' }; }
  const top = git(real, ['rev-parse', '--show-toplevel'], env);
  if (top.why) return { why: `is not a git checkout (${top.why})` };
  let topReal;
  try { topReal = fs.realpathSync(top.out.toString('utf8').replace(/\n$/, '')); } catch { return { why: 'names a top level that is not a folder' }; }
  if (topReal !== real) return { why: 'is not the top level of its checkout' };
  const head = git(real, ['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD^{commit}'], env);
  const h = head.why ? '' : head.out.toString('utf8').trim();
  if (!SHA_RE.test(h)) return { why: 'has no HEAD commit' };
  const ls = git(real, ['ls-files', '-v', '-z'], env);
  if (ls.why) return { why: `git ls-files failed (${ls.why})` };
  const hidden = ls.out.toString('utf8').split('\0').filter((e) => /^([a-z]|S) /.test(e)).length;
  if (hidden > 0) return { why: `is not clean (${hidden} tracked file${hidden === 1 ? '' : 's'} marked assume-unchanged or skip-worktree)` };
  const st = git(real, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none'], env);
  if (st.why) return { why: `git status failed (${st.why})` };
  const listed = st.out.toString('utf8').split('\0').filter(Boolean).length;
  if (listed > 0) return { why: `is not clean (git status lists ${listed} entries)` };
  return { head: h };
}

/** Whether `rev` (40 hex) names itself as a commit in `dir`. */
export function isCommit(dir, rev, env) {
  const r = git(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`], env);
  return !r.why && r.out.toString('utf8').trim() === rev;
}

/** The text of the blob at `rev:p` in `dir`: { text } ({ text: null } when the tree of `rev` holds no blob there) or { why }. */
function blobAt(dir, rev, p, env) {
  const t = git(dir, ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', '--end-of-options', rev, '--', p], env);
  if (t.why) return { why: `git ls-tree of ${rev} at ${shown(p)} failed` };
  const items = t.out.toString('utf8').split('\0').filter(Boolean);
  if (items.length === 0) return { text: null };
  const m = items.length === 1 ? /^[0-7]{6} ([a-z]+) ([0-9a-f]{40}|[0-9a-f]{64})\t([^]*)$/.exec(items[0]) : null;
  if (!m || m[3] !== p) return { why: `git ls-tree of ${rev} at ${shown(p)} gave an answer this tool does not read` };
  if (m[1] !== 'blob') return { text: null };
  const b = git(dir, ['cat-file', 'blob', m[2]], env);
  return b.why ? { why: `git cat-file of ${rev}:${shown(p)} failed` } : { text: b.out.toString('utf8') };
}
const parseJson = (s) => { try { return JSON.parse(s); } catch { return undefined; } };

/** The four tools that vendor/ may not change beside (docs/RUNBOOK.md step 5): the vendor check runs them. */
export const VENDOR_TOOLS = Object.freeze(['tools/vendor-host.mjs', 'tools/base-tree.mjs', 'tools/lib/basetree.mjs', 'tools/lib/gitsafe.mjs']);
const VMAN = 'vendor/eve-cyno-host/MANIFEST.json';
const SHOWN_NAMES = 50;
const capped = (names, what) => `${names.slice(0, SHOWN_NAMES).join(' ')}${names.length > SHOWN_NAMES ? ` ... (${names.length} ${what} in all)` : ''}`;

const RAW_RE = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) ([A-Z])$/;
/** The changes from commit `from` to commit `to`, read as merge-scope reads them: { changes: [{status, srcMode, dstMode, path}] } or { why }. */
function changesOf(dir, from, to, env) {
  const r = git(dir, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none',
    '--end-of-options', from, to], env);
  if (r.why) return r;
  const fields = r.out.toString('latin1').split('\0');
  if (fields.pop() !== '') return { why: 'git diff-tree output does not end with NUL' };
  const changes = [];
  for (let i = 0; i < fields.length; i += 2) {
    const h = RAW_RE.exec(fields[i]);
    if (!h || i + 1 >= fields.length) return { why: 'git diff-tree printed a record this tool cannot read' };
    changes.push({ srcMode: h[1], dstMode: h[2], status: h[5], path: Buffer.from(fields[i + 1], 'latin1').toString('utf8') });
  }
  return { changes };
}

/**
 * The RANGE line of <A>...<B> read with git in `repoDir` (after the compare status said ahead or identical; <A> must be an ancestor
 * of <B> there too): { lines, refused } (refused: the tools RANGE REFUSED names, else null) or { why }. The changes are those of
 * git diff-tree <A> <B>, read as merge-scope reads them (no renames, replace refs off).
 * - RANGE REFUSED vendor+<tool>...: a vendor/ path changed, and one of VENDOR_TOOLS too;
 * - RANGE ENTRIES-ONLY: every change is in merge-scope's entry scope (ownerReason null: entries/<id>.json and revoked.json, regular);
 * - RANGE VENDOR <D>: every other change is in its vendor scope (vendorOnly), <D> the desktop commit <B>'s MANIFEST.json names
 *   (none readable: { why });
 * - RANGE OWNER <names>: anything else, naming every change outside the entry scope.
 * A NOTE line before it names the changed entries/<id>.json files that are not `firstParty: true` at <B> (absent there included).
 */
export function rangeOf({ repoDir, A, B, env }) {
  if (!isCommit(repoDir, A, env)) return { why: `<A> ${A} is not a commit there` };
  if (!isCommit(repoDir, B, env)) return { why: `<B> ${B} is not a commit there` };
  const anc = git(repoDir, ['merge-base', '--is-ancestor', A, B], env);
  if (anc.why) return { why: anc.status === 1 ? '<A> is not an ancestor of <B> there' : anc.why };
  const c = changesOf(repoDir, A, B, env);
  if (c.why) return { why: c.why };
  const lines = [];
  const third = [];
  for (const r of c.changes) {
    const m = /^entries\/([A-Za-z0-9._-]+)\.json$/.exec(r.path);
    if (!m) continue;
    const b = blobAt(repoDir, B, r.path, env);
    if (b.why) return { why: b.why };
    const j = b.text === null ? undefined : parseJson(b.text);
    if (!(isObj(j) && j.firstParty === true)) third.push(m[1]);
  }
  third.sort();
  if (third.length > 0) lines.push(`NOTE third-party entries in range: ${capped(third, 'entries')}`);
  const tools = VENDOR_TOOLS.filter((t) => c.changes.some((r) => r.path === t)).sort();
  if (tools.length > 0 && c.changes.some((r) => r.path.startsWith('vendor/'))) {
    lines.push(`RANGE REFUSED vendor+${tools.join('+')}`);
    return { lines, refused: tools };
  }
  const owner = c.changes.filter((r) => ownerReason(r) !== null);
  if (owner.length === 0) {
    lines.push('RANGE ENTRIES-ONLY');
  } else if (owner.every((r) => vendorOnly([r]))) {
    const man = blobAt(repoDir, B, VMAN, env);
    if (man.why) return { why: man.why };
    const j = man.text === null ? undefined : parseJson(man.text);
    const D = isObj(j) && isObj(j.desktop) ? j.desktop.commit : undefined;
    if (typeof D !== 'string' || !SHA_RE.test(D)) return { why: `${VMAN} at <B> names no desktop commit (40 hex)` };
    lines.push(`RANGE VENDOR ${D}`);
  } else {
    lines.push(`RANGE OWNER ${capped(owner.map((r) => shown(r.path)), 'paths')}`);
  }
  return { lines, refused: null };
}

/** verify-run's reasons that let a publish go on from <T> while <A> is unverified (option 1): nothing says <A>'s upload went wrong. */
const OPTION_1 = new Set(['unreadable', 'cancelled', 'newer-upload']);
/** The wait before the recovery reads an unreadable verdict once more. */
const RETRY_MS = 30_000;

/**
 * Finds <A> for run `runId`. `env` is the environment gh and git run with. `repoDir`: a checkout holding <A> and <B>, in which the
 * RANGE line of <A>...<B> is read (rangeOf); null: no RANGE line, the output as before. `trustedDir`: the trusted worktree (the CLI
 * passes the checkout it runs from), whose HEAD <T> <A> must be (trustedHead, read before any request); null: no such check (CI).
 * When <A> is not <T> and `repoDir` is given, the recovery (docs/RUNBOOK.md): `ledger` (the verified-run ledger, read only) names
 * <T>'s run; `ownerAgreed` (40 hex, or null) is the <A> the owner agreed to go on from after a stop, for this call only; `verify`:
 * test options passed to verifyRun (prefix, keyFiles, pace), and `retryMs`, the wait before an unreadable verdict is read again.
 * `rollout` (40 hex, or null): the trusted HEAD <T> named for the one-time rollout bootstrap (rolloutBootstrap), which then replaces
 * the recovery; `ledger` must name no existing file; never with `ownerAgreed`.
 */
export async function approvedBase({ runId, env, repoDir = null, trustedDir = null, ledger = null, ownerAgreed = null, rollout = null, verify = {} }) {
  const lines = [];
  const done = (code, line) => { if (line) lines.push(line); return { code, lines }; };
  const opts = { env };
  if (rollout !== null && ownerAgreed !== null) return done(1, 'NO APPROVAL: --rollout does not combine with --owner-agreed');
  if (rollout !== null && (repoDir === null || trustedDir === null)) return done(1, 'NO APPROVAL: --rollout needs --repo-dir and the trusted worktree');
  if (rollout !== null && (typeof rollout !== 'string' || !SHA_RE.test(rollout))) return done(1, 'NO APPROVAL: --rollout must name <T> as 40 lower-case hex');
  let T = null;
  if (trustedDir !== null) {
    const t = trustedHead(trustedDir, env);
    if (t.why) return done(1, `ERROR: trusted worktree ${shown(trustedDir)} ${oneLine(t.why)}`);
    T = t.head;
  }
  try {
    const under = await getJson(`${R}/actions/runs/${runId}`, opts);
    if (under.error) throw under;
    const u = under.value;
    if (!isObj(u) || u.id !== runId) return done(1, `ERROR: the answer for run ${runId} is not that run`);
    if (!wfOf(u)) return done(1, `ERROR: run ${runId} is a run of ${oneLine(u.path)}, not of publish.yml or resign.yml`);
    if (u.head_branch !== 'main') return done(1, `ERROR: run ${runId} is on ${oneLine(u.head_branch)}, not on main`);
    if (typeof u.head_sha !== 'string' || !SHA_RE.test(u.head_sha)) return done(1, `ERROR: run ${runId} names no commit`);
    const foreign = notOwnRun(u);
    if (foreign) return done(1, `ERROR: run ${runId}: ${foreign}`);
    const B = u.head_sha;
    lines.push(`B ${B} from ${label(u)}`);

    const reviewer = await readReviewer('index', opts);
    if (reviewer.error) return done(1, `ERROR: ${oneLine(reviewer.error)}`);
    lines.push("reviewer: the only required reviewer of environment index, read now (login and id not printed)");

    const runs = await listRuns(opts);
    let signed = null; // the newest run with an approved index and a successful sign that is not <A>
    for (const run of runs) {
      if (run.id === runId) { lines.push(`skip ${label(run)}: the run under review`); continue; }
      // Skipped before its approvals or jobs are read: a run of another head repository is never <A> and never signed here, and a
      // re-run of one never stops the review (its skip line names its event first, as for a run under review).
      const off = notOnMain(run) || (notOwnRepo(run) && notOwnRun(run));
      if (off) { lines.push(`skip ${wfOf(run) ? label(run) : `run ${run.id}`}: ${off}`); continue; }
      // A run of this repository started by another event (a commit on main that added `on: push`) is never <A>, but it is still
      // reviewed: an approved index and a successful sign mean its signed head may have gone live, so it rules out a first publish.
      const s = await reviewRun(run, reviewer.id, opts);
      const why = s.why || s.sign || notOwnEvent(run) || s.upload;
      if (why) {
        if (!s.why && !s.sign) signed ??= run;
        lines.push(`skip ${label(run)}: ${why}`);
        continue;
      }

      const A = run.head_sha;
      lines.push(`A ${A} from ${label(run)}: ${oneLine(run.html_url ?? '')}`);
      if (ownerAgreed !== null && ownerAgreed !== A) {
        return done(1, `NO APPROVAL: --owner-agreed ${oneLine(ownerAgreed)} is not <A> ${A}: it names the current <A> exactly, for that run's approval only`);
      }
      let base = A; // the start of the range to read: <A>, or <T> when <A> is unverified (the recovery)
      if (rollout !== null && A === T) {
        return done(1, `NO APPROVAL: --rollout: <A> ${A} is the trusted worktree's commit, so the rollout bootstrap does not apply: run without --rollout`);
      } else if (rollout !== null) {
        const r = rolloutBootstrap({ run, A, T, B, rollout, env, repoDir, ledger });
        if (r.stop) return done(1, r.stop);
        lines.push(`ROLLOUT ${A} ${T}`, `NO LEDGER ${shown(ledger)}: checked, no file there`,
          `T ${T} is the merge the owner read in full ("read in full ${T}")`);
        base = T;
      } else if (T !== null && A === T) {
        lines.push('A MATCHES TRUSTED HEAD');
      } else if (T !== null && repoDir === null) {
        return done(1, `NO APPROVAL: ${A} is not the trusted worktree's commit ${T}`);
      } else if (T !== null) {
        const r = await recover({ run, A, T, runId, env, repoDir, trustedDir, ledger, ownerAgreed, verify, lines, opts });
        if (r.stop) return done(1, r.stop);
        base = T;
      }
      lines.push('Confirm on that run page that the index approval shown is your own and that its commit is A.');
      const cmp = await getJson(`${R}/compare/${A}...${B}`, opts);
      if (cmp.error) throw cmp;
      const status = isObj(cmp.value) ? cmp.value.status : undefined;
      lines.push(`compare ${A}...${B}: ${oneLine(status ?? 'no status')}`);
      if (status !== 'ahead' && status !== 'identical') {
        return done(1, `NO APPROVAL: compare ${A}...${B} is ${oneLine(status ?? 'no status')}: <B> does not descend from <A>`);
      }
      lines.push(`Read every change other than the entries/<id>.json files and revoked.json (anything else in entries/ too): https://${HOST}/${REPO}/compare/${base}...${B}`);
      if (repoDir === null) return done(0);
      const rg = rangeOf({ repoDir, A: base, B, env });
      if (rg.why) return done(1, `ERROR: range ${base}...${B} in ${shown(repoDir)}: ${oneLine(rg.why)}`);
      lines.push(...rg.lines);
      if (rg.refused) {
        return done(1, `NO APPROVAL: ${base}...${B} changes vendor/ and ${rg.refused.join(' ')}: the tool change must first reach ${base} (the start of the range) `
          + 'through an approved run whose sign and upload succeeded, and the vendor/ change comes in a later run (docs/RUNBOOK.md step 5)');
      }
      return done(0);
    }
    if (rollout !== null) return done(1, 'NO APPROVAL: --rollout: no <A> was found, so the rollout bootstrap does not apply');
    if (signed) {
      return done(1, `NOT A FIRST PUBLISH: ${label(signed)} has an approval of index by the environment's reviewer and a successful sign `
        + "job, so its signed head may have gone live (recovery R2 counts it as a candidate) and a missing live head is a deleted one. No run "
        + 'of an event of its workflow has a successful upload, so there is no <A>: only a repair run (recovery R2) may follow, read as the runbook says for a first '
        + 'publish and for a repair; any other run under review: no approval.');
    }
    if (T !== null) lines.push(`TRUSTED HEAD ${T}`);
    return done(3, "FIRST PUBLISH: no other run of publish.yml or resign.yml has an approval of index by the environment's reviewer and "
      + 'a successful sign job. Treat <B> as a first publish only while the trusted worktree\'s commit is <X>, the newest commit you read '
      + 'in full, and no index head was ever published (the verified-run ledger of ruling R11, '
      + '~/.local/state/eve-cyno/plugins-verified.tsv, has no line); otherwise this is NO APPROVAL (runs or approvals may have been deleted).');
  } catch (e) {
    return done(1, `ERROR: ${oneLine(e && e.error ? e.error : e)}`);
  }
}

/**
 * The recovery when <A> is not the trusted HEAD <T> (docs/RUNBOOK.md): { stop } (the last line) or {} with its lines pushed onto
 * `lines` (go on with the range <T>...<B>). <T> must be an ancestor of <A>, always; then verify-run runs read-only for <A> and its
 * reason decides (an unreadable verdict is read once more first): a pass is refused (verify it and move the trusted worktree first);
 * a local error stops, flag or not; option 1 (OPTION_1) prints A UNVERIFIED <A>; any other verdict stops, unless `ownerAgreed` is
 * <A> (the owner's "agree failed <A>"): then A FAILED <A>. Going on needs <T>'s run, named by the ledger's newest line, read now
 * and on <T>, and <A>'s run_started_at: it prints LIVE FLOOR, the floor step 3 checks the live head against (after the generated of
 * <T>'s ledger line, at or after <A>'s run_started_at), which verify-run does not reach on every option-1 path.
 */
async function recover({ run, A, T, runId, env, repoDir, trustedDir, ledger, ownerAgreed, verify, lines, opts }) {
  if (!isCommit(repoDir, A, env)) return { stop: `ERROR: ${A} is not a commit in ${shown(repoDir)}` };
  if (!isCommit(repoDir, T, env)) return { stop: `ERROR: the trusted HEAD ${T} is not a commit in ${shown(repoDir)}` };
  const anc = git(repoDir, ['merge-base', '--is-ancestor', T, A], env);
  if (anc.why && anc.status === 1) return { stop: `NO APPROVAL: ${A} is not the trusted worktree's commit ${T}, and ${T} is not an ancestor of it: no recovery` };
  if (anc.why) return { stop: `ERROR: git merge-base in ${shown(repoDir)}: ${oneLine(anc.why)}` };
  if (ledger === null) return { stop: `ERROR: ${A} is not the trusted worktree's commit ${T}, and no ledger is named to find <T>'s run` };
  // The floor of step 3 (docs/RUNBOOK.md): verify-run checks the live head against <A>'s run_started_at only when it reads it, and
  // option 1 may return before that.
  if (typeof run.run_started_at !== 'string' || !ISO_TIME.test(run.run_started_at)) {
    return { stop: `NO APPROVAL: ${label(run)} names no run_started_at, so step 3 has no floor for the live head: stop; no --owner-agreed value goes past it` };
  }
  const { verifyRun, newestVerified } = await import('./verify-run.mjs');
  const { retryMs = RETRY_MS, ...test } = verify;
  const check = () => verifyRun({ ...test, runId: run.id, env, repoDir, trustedDir, ledger, first: false, readOnly: true, exceptRun: runId });
  let v = await check();
  // Unreadable once is read once more, so a passing blip neither lets a publish go on unverified nor hides a verdict.
  if (v.reason === 'unreadable') {
    await new Promise((r) => setTimeout(r, retryMs));
    v = await check();
  }
  const verdict = `verify-run ${v.lines.at(-1) ?? 'printed nothing'}`;
  if (v.reason === 'pass') {
    return { stop: `NO APPROVAL: verify-run would pass for ${label(run)} (${oneLine(v.lines.at(-1))}): run tools/verify-run.mjs for it and move `
      + `the trusted worktree to ${A} first (docs/RUNBOOK.md), then start again` };
  }
  if (v.reason === 'local') {
    lines.push(verdict);
    return { stop: `NO APPROVAL: verify-run could not check ${A} here (a local error): fix it and run again; --owner-agreed does not go past a local error` };
  }
  if (OPTION_1.has(v.reason)) {
    lines.push(`A UNVERIFIED ${A}`, verdict);
  } else if (ownerAgreed === A) {
    lines.push(`A FAILED ${A}`, verdict);
  } else {
    lines.push(verdict);
    return { stop: `NO APPROVAL: ${label(run)} at ${A} does not pass verify-run, and not for a reason the runbook lets a publish go on from: `
      + `stop; the owner decides, and only the owner's "agree failed ${A}" lets --owner-agreed ${A} go on (docs/RUNBOOK.md)` };
  }
  const why = (w) => ({ stop: `NO APPROVAL: the run of the trusted HEAD ${T} cannot be identified: ${w}` });
  const n = newestVerified(ledger);
  if (n.why) return why(`ledger ${shown(ledger)} ${n.why}`);
  if (n.commit !== T) return why(`the ledger's newest line names run ${n.run} at ${n.commit}, not ${T}`);
  const got = await getJson(`${R}/actions/runs/${n.run}`, opts);
  if (got.error) return why(oneLine(got.error));
  const t = got.value;
  if (!isObj(t) || t.id !== n.run) return why(`the answer for run ${n.run} is not that run`);
  const off = notOnMain(t) || notOwnRun(t);
  if (off) return why(`run ${n.run}: ${off}`);
  if (t.head_sha !== T) return why(`${label(t)}: its commit is ${oneLine(t.head_sha)}, not ${T}`);
  lines.push(`T ${T} from ${label(t)}: https://${HOST}/${REPO}/actions/runs/${t.id}`);
  lines.push(`LIVE FLOOR the live generated must be after ${n.generated} (the ledger's line of <T>) and at or after ${run.run_started_at} (<A>'s run_started_at)`);
  return {};
}

/**
 * The shape of a workflow's job upload, from the workflow's text read with the repository's YAML reader: { shape: 'old' } when job
 * upload needs job sign (the workflows before the plugins flow), { shape: 'new' } when it does not (sign moved to the owner's
 * workstation), else { why } (not in the YAML subset, no jobs, no job upload or sign, a needs this tool does not read).
 */
export function uploadShape(text) {
  let v;
  try { v = parseYaml(text).value; } catch (e) { return { why: `cannot be read: ${oneLine(e && e.message ? e.message : e)}` }; }
  const jobs = isObj(v) ? v.jobs : undefined;
  if (!isObj(jobs)) return { why: 'has no jobs' };
  if (!isObj(jobs.upload)) return { why: 'has no job upload' };
  if (!isObj(jobs.sign)) return { why: 'has no job sign' };
  const needs = jobs.upload.needs;
  const list = typeof needs === 'string' ? [needs] : needs;
  if (!Array.isArray(list) || list.length === 0 || !list.every((n) => typeof n === 'string' && n !== '')) {
    return { why: 'gives job upload a needs that is not a job name or a list of them' };
  }
  return { shape: list.includes('sign') ? 'old' : 'new' };
}

/**
 * The one-time rollout bootstrap (docs/RUNBOOK.md, "Once: the rollout of the plugins flow"): with --rollout <T>, when <A> is not the
 * trusted HEAD <T>, go on from <T> only if no ledger exists, the flag names <T> exactly, <A> is a strict ancestor of <T>, <A>'s own
 * workflow at <A> has the old shape (job upload needs job sign) and <B> descends from <T>: { stop } (the last line) or {}. Once a
 * run of the new shape is <A>, or a ledger exists, it never applies again.
 */
function rolloutBootstrap({ run, A, T, B, rollout, env, repoDir, ledger }) {
  const gone = 'the rollout bootstrap is gone for good';
  if (rollout !== T) return { stop: `NO APPROVAL: --rollout ${rollout} is not the trusted HEAD ${T}: it names <T> exactly` };
  if (ledger === null) return { stop: 'ERROR: --rollout: no ledger is named, so this tool cannot tell that none exists' };
  try {
    fs.lstatSync(ledger);
    return { stop: `NO APPROVAL: --rollout: the ledger ${shown(ledger)} exists: ${gone}` };
  } catch (e) {
    if (!e || e.code !== 'ENOENT') return { stop: `ERROR: --rollout: the ledger ${shown(ledger)} cannot be read (${oneLine(e && e.code ? e.code : e)})` };
  }
  if (!isCommit(repoDir, A, env)) return { stop: `ERROR: --rollout: <A> ${A} is not a commit in ${shown(repoDir)}` };
  if (!isCommit(repoDir, T, env)) return { stop: `ERROR: --rollout: the trusted HEAD ${T} is not a commit in ${shown(repoDir)}` };
  const before = git(repoDir, ['merge-base', '--is-ancestor', A, T], env);
  if (before.why && before.status === 1) return { stop: `NO APPROVAL: --rollout: <A> ${A} is not an ancestor of the trusted HEAD ${T}` };
  if (before.why) return { stop: `ERROR: --rollout: git merge-base in ${shown(repoDir)}: ${oneLine(before.why)}` };
  const wf = wfOf(run);
  const file = `.github/workflows/${wf}`;
  const b = blobAt(repoDir, A, file, env);
  if (b.why) return { stop: `ERROR: --rollout: ${oneLine(b.why)}` };
  if (b.text === null) return { stop: `ERROR: --rollout: ${file} is not in the tree of <A> ${A}, so its shape cannot be told` };
  const s = uploadShape(b.text);
  if (s.why) return { stop: `ERROR: --rollout: ${file} at ${A} ${oneLine(s.why)}, so its shape cannot be told` };
  if (s.shape !== 'old') {
    return { stop: `NO APPROVAL: --rollout: job upload of ${wf} at ${A} does not need job sign (the new workflow shape): <A> ran the plugins flow, so ${gone}` };
  }
  if (!isCommit(repoDir, B, env)) return { stop: `ERROR: --rollout: <B> ${B} is not a commit in ${shown(repoDir)}` };
  const after = git(repoDir, ['merge-base', '--is-ancestor', T, B], env);
  if (after.why && after.status === 1) return { stop: `NO APPROVAL: --rollout: <B> ${B} does not descend from the trusted HEAD ${T}` };
  if (after.why) return { stop: `ERROR: --rollout: git merge-base in ${shown(repoDir)}: ${oneLine(after.why)}` };
  return {};
}

const USAGE = 'usage: node tools/approved-base.mjs --run <run id> [--repo-dir <checkout>] [--ledger <file>] [--owner-agreed <A 40 hex> | --rollout <T 40 hex>]';

async function main(argv) {
  let a;
  try {
    a = parseArgs({ args: argv, strict: true, allowPositionals: false,
      options: { run: { type: 'string' }, 'repo-dir': { type: 'string' }, ledger: { type: 'string' }, 'owner-agreed': { type: 'string' },
        rollout: { type: 'string' } } }).values;
  } catch (e) {
    process.stderr.write(`${oneLine(e.message)}\n${USAGE}\n`);
    return 2;
  }
  if (typeof a.run !== 'string' || !/^[1-9][0-9]{0,15}$/.test(a.run) || !Number.isSafeInteger(Number(a.run))) {
    process.stderr.write(`--run must be a workflow run id\n${USAGE}\n`);
    return 2;
  }
  const dir = a['repo-dir'];
  if (dir !== undefined) {
    let isDir = false;
    try { isDir = dir !== '' && !dir.startsWith('-') && fs.statSync(dir).isDirectory(); } catch { isDir = false; }
    if (!isDir) {
      process.stderr.write(`--repo-dir must name an existing folder\n${USAGE}\n`);
      return 2;
    }
  }
  const agreed = a['owner-agreed'];
  if (agreed !== undefined && !SHA_RE.test(agreed)) {
    process.stderr.write(`--owner-agreed must name <A> as 40 lower-case hex\n${USAGE}\n`);
    return 2;
  }
  const rollout = a.rollout;
  if (rollout !== undefined && !SHA_RE.test(rollout)) {
    process.stderr.write(`--rollout must name <T> as 40 lower-case hex\n${USAGE}\n`);
    return 2;
  }
  if (rollout !== undefined && agreed !== undefined) {
    process.stderr.write(`--rollout does not combine with --owner-agreed\n${USAGE}\n`);
    return 2;
  }
  if (a.ledger !== undefined && (a.ledger === '' || a.ledger.startsWith('-'))) {
    process.stderr.write(`--ledger must name a file\n${USAGE}\n`);
    return 2;
  }
  const ledger = path.resolve(a.ledger ?? path.join(os.homedir(), '.local/state/eve-cyno/plugins-verified.tsv'));
  // The trusted worktree is the checkout this file belongs to (trustedHead refuses a folder that is not its top level).
  const trustedDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = await approvedBase({ runId: Number(a.run), env: process.env, repoDir: dir ?? null, trustedDir, ledger, ownerAgreed: agreed ?? null,
    rollout: rollout ?? null });
  process.stdout.write(`${r.lines.join('\n')}\n`);
  return r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
