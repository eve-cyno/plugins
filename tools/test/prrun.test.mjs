// Tests of tools/lib/prrun.mjs against the stub gh (ghstub.mjs): the newest check.yml run of a pull request's head, the jobs of its
// latest attempt, and the base line of the `checks` job's "Write the base tree" section. Every other shape fails closed.
// The log shape follows a real `checks` job log of eve-cyno/plugins (2026-12-07): a UTF-8 BOM, a timestamp on every line, step
// sections that start with `##[group]Run <first script line>` (the step's name is not in the log), and the script echoed in
// ESC[36;1m ... ESC[0m.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HEADER, SCRIPT_MARKS, baseFromLog, prRun } from '../lib/prrun.mjs';
import { parseYaml } from '../lib/yamlsub.mjs';
import { makeGhStub, stubEnv } from './ghstub.mjs';

const temps = [];
after(() => { for (const t of temps) fs.rmSync(t, { recursive: true, force: true }); });
const BIN = makeGhStub(temps);

const R = 'repos/eve-cyno/plugins';
const H = 'a'.repeat(40);
const B = 'b'.repeat(40);
const M = 'c'.repeat(40);
const F = 'f'.repeat(40);
const PR = 12;
const RUNS = `GET ${R}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${H}&per_page=100`;
const JOBS = (id, attempt) => `GET ${R}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`;
const LOG = (job) => `GET ${R}/actions/jobs/${job}/logs`;

const run = (o = {}) => ({
  id: 1001, name: 'check', path: '.github/workflows/check.yml', event: 'pull_request', head_sha: H, run_attempt: 1,
  status: 'completed', conclusion: 'failure', created_at: '2026-12-07T12:00:33Z',
  pull_requests: [{ number: PR, head: { sha: H }, base: { ref: 'main' } }],
  head_repository: { full_name: 'eve-cyno/plugins' }, ...o,
});
const job = (id, name, o = {}) => ({
  id, run_id: 1001, run_attempt: 1, head_sha: H, name, status: 'completed', conclusion: 'success', ...o,
});
const JOBS3 = [job(11, 'verify-vendor'), job(12, 'checks'), job(13, 'review', { conclusion: 'failure' })];

const ESC = '\x1b';
let tick = 0;
const ts = () => `2026-12-07T12:01:00.${String(1000000 + tick++).slice(1)}0Z `;
const echo = (s) => `${ESC}[36;1m${s}${ESC}[0m`;
const BASE_SCRIPT = [
  'set -euo pipefail',
  `base=$(git rev-parse --verify --quiet 'HEAD^1^{commit}') || { echo "::error::the checked-out merge commit has no base parent"; exit 1; }`,
  'mkdir -m 700 "$RUNNER_TEMP/base"',
  'node tools/base-tree.mjs --rev "$base" --out "$RUNNER_TEMP/base"',
  'echo "base $base, head $(git rev-parse HEAD)"',
];
/** One step section as the runner writes it: the group header, the echoed script, the shell line, then the output lines. */
const step = (script, out) => [`##[group]Run ${script[0]}`, ...script.map(echo), 'shell: /usr/bin/bash -e {0}', '##[endgroup]', ...out];
const BASE_OUT = [`BASE TREE ${B}: 207 paths written by git ls-tree and git cat-file (no .gitattributes applied)`, `base ${B}, head ${M}`];
const CHECKS_SCRIPT = ['node tools/check.mjs refuse --base "$RUNNER_TEMP/base" --head . --summary "$GITHUB_STEP_SUMMARY"'];
/** A whole log: a BOM, then every line with a timestamp, ending in a newline. */
const logText = ({ before = [], base = BASE_OUT, later = ['PASS C1 C2 5 entries: shape, host listing rules and ids'], extra = [] } = {}) => {
  const lines = [
    '##[group]Runner Image', 'Image: ubuntu-24.04', '##[endgroup]',
    ...step(['npm ci --ignore-scripts'], ['added 6 packages, and audited 7 packages in 509ms', '', 'found 0 vulnerabilities', ...before]),
    ...step(BASE_SCRIPT, base),
    ...step(CHECKS_SCRIPT, later),
    ...extra,
    'Cleaning up orphan processes',
  ];
  return `\uFEFF${lines.map((l) => ts() + l).join('\n')}\n`;
};

const routes = (o = {}) => ({
  [RUNS]: { stdout: [{ total_count: 1, workflow_runs: [run()] }] },
  [JOBS(1001, 1)]: { stdout: [{ total_count: 3, jobs: JOBS3 }] },
  [LOG(12)]: { stdout: logText() },
  ...o,
});
const call = async (r = routes(), args = {}) => {
  const { env, log } = stubEnv(BIN, r, temps);
  return { ...(await prRun({ pr: PR, head: H, env, ...args })), calls: log() };
};

describe('prrun.mjs: the check run of a pull request head', () => {
  test('PR-ok: the run, the jobs of its attempt and the base line of the base-tree section', async () => {
    const r = await call();
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.runId, 1001);
    assert.deepEqual(r.jobs, { 'verify-vendor': 'success', checks: 'success', review: 'failure' });
    assert.equal(r.base, B);
    assert.equal(r.calls.length, 3);
    for (const c of r.calls) for (const a of ['--hostname=github.com', '--method=GET']) assert.ok(c.includes(a), `${a} in ${c}`);
    assert.ok(r.calls[0].includes('--paginate') && r.calls[1].includes('--paginate'), 'the lists are read in full');
    // gh 2.106 refuses an answer with terminal escape sequences (the echoed script) unless it is allowed: exit 1, no output.
    assert.ok(r.calls[2].includes('--allow-escape-sequences'), 'the log call allows escape sequences');
  });
  test('PR-fork: a run whose head repository is a fork is an error', async () => {
    const r = await call(routes({ [RUNS]: { stdout: [{ total_count: 1, workflow_runs: [run({ head_repository: { full_name: 'someone/plugins' } })] }] } }));
    assert.match(r.error, /head repository .*not eve-cyno\/plugins/);
    assert.equal(r.base, undefined);
  });
  test('PR-newest: of two runs, the newest by created_at wins', async () => {
    const older = run({ id: 900, created_at: '2026-12-07T11:57:55Z' });
    const newer = run({ id: 1001, created_at: '2026-12-07T12:00:33Z' });
    for (const list of [[older, newer], [newer, older]]) {
      const r = await call(routes({ [RUNS]: { stdout: [{ total_count: 2, workflow_runs: list }] } }));
      assert.equal(r.error, undefined, r.error);
      assert.equal(r.runId, 1001);
      assert.ok(!r.calls.some((c) => c.at(-1).includes('/runs/900/')), 'the older run is not read');
    }
  });
  test('PR-newest-tie: two newest runs at the same time are an error', async () => {
    const list = [run({ id: 900 }), run({ id: 1001 })];
    assert.match((await call(routes({ [RUNS]: { stdout: [{ total_count: 2, workflow_runs: list }] } }))).error, /same created_at/);
  });
  test('PR-newest-other: the newest run not listing the pull request is an error, never an older run that does', async () => {
    const older = run({ id: 900, created_at: '2026-12-07T11:57:55Z' });
    const newer = run({ id: 1001, pull_requests: [] });
    assert.match((await call(routes({ [RUNS]: { stdout: [{ total_count: 2, workflow_runs: [older, newer] }] } }))).error, /does not list pull request 12/);
  });
  test('PR-no-run: no run of the head is an error', async () => {
    assert.match((await call(routes({ [RUNS]: { stdout: [{ total_count: 0, workflow_runs: [] }] } }))).error, /no check\.yml run/);
  });
  test('PR-run-shape: a run of another head, event, workflow or shape is an error', async () => {
    const cases = [
      [run({ head_sha: F }), /head_sha/],
      [run({ event: 'push' }), /event/],
      [run({ path: '.github/workflows/publish.yml' }), /path/],
      [run({ id: '1001' }), /id/],
      [run({ run_attempt: 0 }), /run_attempt/],
      [run({ created_at: 'yesterday' }), /created_at/],
      [run({ pull_requests: 'x' }), /pull_requests/],
      [run({ head_repository: null }), /head repository/],
    ];
    for (const [w, re] of cases) {
      const r = await call(routes({ [RUNS]: { stdout: [{ total_count: 1, workflow_runs: [w] }] } }));
      assert.match(r.error ?? '', re, JSON.stringify(w));
    }
  });
  test('PR-attempt: a later attempt: the jobs of that attempt are read', async () => {
    const jobs2 = [job(21, 'verify-vendor', { run_attempt: 2 }), job(22, 'checks', { run_attempt: 2 }), job(23, 'review', { run_attempt: 2 })];
    const r = await call(routes({
      [RUNS]: { stdout: [{ total_count: 1, workflow_runs: [run({ run_attempt: 2 })] }] },
      [JOBS(1001, 2)]: { stdout: [{ total_count: 3, jobs: jobs2 }] },
      [LOG(22)]: { stdout: logText() },
    }));
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.jobs, { 'verify-vendor': 'success', checks: 'success', review: 'success' });
    assert.ok(r.calls.some((c) => c.at(-1) === JOBS(1001, 2).slice(4)));
    assert.ok(!r.calls.some((c) => c.at(-1) === JOBS(1001, 1).slice(4)), 'attempt 1 is not read');
  });
  test('PR-no-checks: a job list without checks is an error', async () => {
    const r = await call(routes({ [JOBS(1001, 1)]: { stdout: [{ total_count: 2, jobs: [JOBS3[0], JOBS3[2]] }] } }));
    assert.match(r.error, /no job named checks/);
  });
  test('PR-job-shape: two checks jobs, a job of another run or attempt, an unfinished checks job or a bad shape is an error', async () => {
    const cases = [
      [[...JOBS3, job(14, 'checks')], /2 jobs named checks/],
      [[JOBS3[0], job(12, 'checks', { run_id: 77 }), JOBS3[2]], /run_id/],
      [[JOBS3[0], job(12, 'checks', { run_attempt: 2 }), JOBS3[2]], /run_attempt/],
      [[JOBS3[0], job(12, 'checks', { head_sha: F }), JOBS3[2]], /head_sha/],
      [[JOBS3[0], job(12, 'checks', { status: 'in_progress', conclusion: null }), JOBS3[2]], /checks job is in_progress/],
      [[JOBS3[0], job(12, 'checks', { conclusion: null }), JOBS3[2]], /conclusion/],
      [[JOBS3[0], job(12, 'checks', { id: -1 }), JOBS3[2]], /id/],
      [[JOBS3[0], job(12, 42), JOBS3[2]], /name/],
    ];
    for (const [jobs, re] of cases) {
      const r = await call(routes({ [JOBS(1001, 1)]: { stdout: [{ total_count: jobs.length, jobs }] } }));
      assert.match(r.error ?? '', re, JSON.stringify(jobs));
    }
  });
  test('PR-forged-later: a forged base line printed by a later step does not count', async () => {
    const r = await call(routes({ [LOG(12)]: { stdout: logText({ later: [`base ${F}, head ${F}`, 'PASS C1'] }) } }));
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.base, B);
  });
  test('PR-forged-before: a forged base line printed by an earlier step does not count', async () => {
    const r = await call(routes({ [LOG(12)]: { stdout: logText({ before: [`base ${F}, head ${F}`] }) } }));
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.base, B);
  });
  test('PR-two-base: two base lines in the section are an error', async () => {
    const r = await call(routes({ [LOG(12)]: { stdout: logText({ base: [...BASE_OUT, `base ${F}, head ${M}`] }) } }));
    assert.match(r.error, /2 base lines/);
  });
  test('PR-no-base: no base line in the section is an error', async () => {
    const cases = [
      [BASE_OUT[0]],
      [BASE_OUT[0], `base ${B}, head ${M} `],
      [BASE_OUT[0], `base ${B.toUpperCase()}, head ${M}`],
      [BASE_OUT[0], `xbase ${B}, head ${M}`],
      [BASE_OUT[0], `base ${B}, head ${M}\r`],
    ];
    for (const base of cases) {
      const r = await call(routes({ [LOG(12)]: { stdout: logText({ base }) } }));
      assert.match(r.error ?? '', /0 base lines/, JSON.stringify(base));
    }
  });
  test('PR-section: a missing, doubled or changed base-tree section is an error; a group in it ends it', async () => {
    const forged = step(BASE_SCRIPT, [`base ${F}, head ${F}`]);
    const noEcho = step(BASE_SCRIPT.slice(0, 4), BASE_OUT);
    assert.match(baseFromLog(logText({ extra: forged })).error, /2 base-tree sections/);
    assert.match(baseFromLog(logText({ before: forged })).error, /2 base-tree sections/);
    const plain = `\uFEFF${[...step(['npm ci'], ['x']), ...noEcho].map((l) => ts() + l).join('\n')}\n`;
    assert.match(baseFromLog(plain).error, /0 base-tree sections/);
    // a group opened inside the section ends it, so a base line after it is not the step's own
    assert.match(baseFromLog(logText({ base: [BASE_OUT[0], '##[group]x', `base ${B}, head ${M}`] })).error, /0 base lines/);
  });
  test('PR-log-shape: a line without a timestamp, bytes that are not UTF-8 or an empty log is an error', async () => {
    const t = logText();
    assert.match(baseFromLog(t.replace(`base ${B}`, `\nbase ${B}`)).error, /line \d+ has no timestamp/);
    assert.match(baseFromLog('').error, /empty/);
    const r = await call(routes({ [LOG(12)]: { b64: Buffer.from([0xef, 0xbb, 0xbf, 0x32, 0xff, 0xfe, 0x0a]).toString('base64') } }));
    assert.match(r.error, /not UTF-8/);
    assert.equal(baseFromLog(t).base, B);
    assert.equal(baseFromLog(t.slice(1)).base, B, 'the BOM is optional');
  });
  test('PR-gh-exit: gh exiting non-zero on any of the three reads is an error', async () => {
    const fail = { stdout: '', stderr: 'gh: Not Found (HTTP 404)\n', exit: 1 };
    for (const key of [RUNS, JOBS(1001, 1), LOG(12)]) {
      const r = await call(routes({ [key]: fail }));
      assert.match(r.error ?? '', /exited 1/, key);
      assert.equal(r.base, undefined);
      assert.equal(r.jobs, undefined);
    }
    // a log call that gh refuses (escape sequences not allowed) has no output and exit 1
    const r = await call(routes({ [LOG(12)]: { stdout: '', stderr: 'the response contains terminal escape sequences\n', exit: 1 } }));
    assert.match(r.error, /exited 1/);
  });
  test('PR-checks-not-success: a skipped, cancelled or failed checks job gives its conclusion and no base, without reading its log', async () => {
    for (const conclusion of ['skipped', 'cancelled', 'failure', 'timed_out']) {
      const jobs = [JOBS3[0], job(12, 'checks', { conclusion }), JOBS3[2]];
      const r = routes({ [JOBS(1001, 1)]: { stdout: [{ total_count: 3, jobs }] } });
      delete r[LOG(12)];
      const got = await call(r);
      assert.equal(got.error, undefined, `${conclusion}: ${got.error}`);
      assert.equal(got.jobs.checks, conclusion);
      assert.equal(got.base, null);
      assert.equal(got.runId, 1001);
      assert.ok(!got.calls.some((c) => c.at(-1).includes('/logs')), 'the log is not read');
    }
  });
  test('PR-masked-header: a log whose `##[group]Run ` line holds *** (a masked secret) is an error', () => {
    assert.match(baseFromLog(logText({ extra: step(['echo ***'], ['x']) })).error, /masked/);
    assert.match(baseFromLog(logText({ before: ['##[group]Run set -euo pipefail ***'] })).error, /masked/);
    assert.equal(baseFromLog(logText({ later: ['*** in an output line'] })).base, B, 'only the group headers are refused');
  });
  test('PR-workflow: the checks job\'s base-tree step in check.yml is the script HEADER and SCRIPT_MARKS look for', () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const wf = parseYaml(fs.readFileSync(path.join(root, '.github', 'workflows', 'check.yml'), 'utf8')).value;
    const steps = wf.jobs.checks.steps.filter((s) => typeof s.run === 'string' && s.run.includes('tools/base-tree.mjs'));
    assert.equal(steps.length, 1, 'one base-tree step in the checks job');
    const lines = steps[0].run.split('\n').filter((l) => l !== '');
    assert.equal(HEADER, `##[group]Run ${lines[0]}`, 'the header is the first script line');
    for (const m of SCRIPT_MARKS) assert.ok(lines.includes(m), `the script holds the line ${m}`);
    assert.equal(lines.filter((l) => l.startsWith('echo "base ')).length, 1, 'one base line is printed');
  });
  test('PR-ascii: prrun.mjs, auto-merge.mjs and their tests are ASCII (a BOM is written as an escape)', () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
    for (const f of ['lib/prrun.mjs', 'auto-merge.mjs', 'test/prrun.test.mjs', 'test/auto-merge.test.mjs']) {
      assert.ok(/^[\x00-\x7f]*$/.test(fs.readFileSync(path.join(root, f), 'utf8')), `${f} is ASCII`);
    }
  });
  test('PR-args: a pull request that is not a positive integer or a head that is not 40 lower-case hex is an error, with no call', async () => {
    for (const args of [{ pr: 0 }, { pr: '12' }, { pr: 1.5 }, { head: H.toUpperCase() }, { head: H.slice(1) }, { head: undefined }]) {
      const r = await call(routes(), args);
      assert.match(r.error ?? '', /pull request|head/, JSON.stringify(args));
      assert.equal(r.calls.length, 0);
    }
  });
});
