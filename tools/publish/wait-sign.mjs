#!/usr/bin/env node
// tools/publish/wait-sign.mjs: the step "Wait for the signature" of job upload in publish.yml and resign.yml (plan T8, ruling R1
// option F). Job upload no longer needs the signing job, so both wait for review at the same moment and one dialog approves both;
// this step holds upload, before anything reads the signature or any R2 value, until the run's signing job of attempt 1 succeeded.
//   node tools/publish/wait-sign.mjs --run-id <id> --target production|test [--timeout-min <n, default 45>] [--poll-s <n, default 15>]
// target production waits for job sign, target test for job sign-test. Every --poll-s seconds it reads
// GET repos/eve-cyno/plugins/actions/runs/<id>/attempts/1/jobs (gh with GH_TOKEN; the job needs permission actions: read), every
// page, and needs exactly one job of that name; every job listed must name run <id> and attempt 1, and a status GitHub does not
// document is a doubt, not a wait. A read is tried 3 times, --poll-s apart, before it counts as an error.
// Verdict lines (the last line of stdout):
//   SIGNED <job>                    the job completed with conclusion success: exit 0
//   NOT SIGNED <job> <conclusion>   the job completed with any other conclusion ("none" when it names none): exit 1
//   NOT SIGNED <job> timeout        still queued, waiting or in progress after --timeout-min: exit 1
//   NOT SIGNED <job> error          after a line ERROR: <reason> (the jobs cannot be read in 3 tries, or the list is in doubt:
//                                   no job or several of that name, another run or attempt, an unknown status): exit 1
// Usage errors exit 2 before any request. Every line is printable ASCII (printableLine); the tool prints no login and no token.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { REPO, getAll, oneLine, printableLine } from '../lib/github.mjs';

export const JOB = Object.freeze({ production: 'sign', test: 'sign-test' });
const WAITING = new Set(['queued', 'waiting', 'in_progress', 'pending', 'requested']);
const TRIES = 3;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The one job named `name` in `jobs` of run `runId`, attempt 1: { job } or { why }. */
function pick(jobs, name, runId) {
  if (!Array.isArray(jobs)) return { why: 'the jobs answer is not a list' };
  for (const j of jobs) {
    if (!isObj(j) || typeof j.name !== 'string') return { why: 'an entry of the jobs list is not a job with a name' };
    if (j.run_id !== runId) return { why: `job ${oneLine(j.name)} names run ${oneLine(j.run_id)}, not run ${runId}` };
    if (j.run_attempt !== 1) return { why: `job ${oneLine(j.name)} names attempt ${oneLine(j.run_attempt)}, not attempt 1` };
  }
  const named = jobs.filter((j) => j.name === name);
  if (named.length !== 1) return { why: `${named.length} jobs named ${name} in attempt 1 of run ${runId}` };
  const job = named[0];
  if (job.status !== 'completed' && !WAITING.has(job.status)) return { why: `job ${name} has the unknown status ${oneLine(job.status)}` };
  return { job };
}

/**
 * Polls until the signing job of `target` completed or `timeoutMs` passed. `getJobs(endpoint)` answers { items } or { error };
 * `now`, `sleep` and `log` are injected so tests run on a fake clock. Resolves to { code } (0 SIGNED, 1 anything else); every line
 * goes through `log`, the verdict last.
 */
export async function waitSign({ runId, target, timeoutMs, pollMs, getJobs, now = Date.now, sleep, log }) {
  const name = JOB[target];
  const say = (l) => log(printableLine(l));
  const refuse = (why) => { say(`ERROR: ${why}`); say(`NOT SIGNED ${name} error`); return { code: 1 }; };
  if (!name) return refuse(`unknown target ${oneLine(target)}`);
  const endpoint = `repos/${REPO}/actions/runs/${runId}/attempts/1/jobs?per_page=100`;
  const deadline = now() + timeoutMs;
  for (;;) {
    let r;
    for (let i = 1; ; i++) {
      try { r = await getJobs(endpoint); } catch (e) { r = { error: `${endpoint}: ${oneLine(e?.message ?? e)}` }; }
      if (!isObj(r)) r = { error: `${endpoint}: no answer` };
      if (!r.error) break;
      if (i >= TRIES) return refuse(`the jobs cannot be read in ${TRIES} tries: ${oneLine(r.error)}`);
      await sleep(pollMs);
    }
    const p = pick(r.items, name, runId);
    if (p.why) return refuse(p.why);
    if (p.job.status === 'completed') {
      if (p.job.conclusion === 'success') { say(`SIGNED ${name}`); return { code: 0 }; }
      say(`NOT SIGNED ${name} ${p.job.conclusion == null ? 'none' : oneLine(p.job.conclusion)}`);
      return { code: 1 };
    }
    const left = deadline - now();
    if (left <= 0) { say(`NOT SIGNED ${name} timeout`); return { code: 1 }; }
    await sleep(Math.min(pollMs, left));
  }
}

const USAGE = 'usage: node tools/publish/wait-sign.mjs --run-id <id> --target production|test [--timeout-min <n, default 45>] [--poll-s <n, default 15>]';
const usage = (why) => { if (why) console.error(printableLine(why)); console.error(USAGE); process.exit(2); };
/** A whole number from `lo` to `hi` written in decimal digits, or null. */
const whole = (s, lo, hi) => (typeof s === 'string' && /^[1-9][0-9]{0,15}$/.test(s) && Number(s) >= lo && Number(s) <= hi ? Number(s) : null);

async function main() {
  let a;
  try {
    a = parseArgs({ args: process.argv.slice(2), strict: true, allowPositionals: false,
      options: { 'run-id': { type: 'string' }, target: { type: 'string' }, 'timeout-min': { type: 'string' }, 'poll-s': { type: 'string' } } }).values;
  } catch (e) { usage(e.message); }
  const runId = whole(a['run-id'], 1, Number.MAX_SAFE_INTEGER);
  if (runId === null) usage('--run-id: the run id, a whole number from 1');
  if (a.target !== 'production' && a.target !== 'test') usage('--target: production or test');
  const timeoutMin = a['timeout-min'] === undefined ? 45 : whole(a['timeout-min'], 1, 720);
  if (timeoutMin === null) usage('--timeout-min: a whole number of minutes from 1 to 720');
  const pollS = a['poll-s'] === undefined ? 15 : whole(a['poll-s'], 1, 600);
  if (pollS === null) usage('--poll-s: a whole number of seconds from 1 to 600');
  const r = await waitSign({
    runId, target: a.target, timeoutMs: timeoutMin * 60_000, pollMs: pollS * 1000,
    getJobs: (endpoint) => getAll(endpoint, 'jobs'),
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    log: (l) => console.log(l),
  });
  process.exitCode = r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
