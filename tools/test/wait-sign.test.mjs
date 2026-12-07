// WS-*: tools/publish/wait-sign.mjs (plan T8, option F): the step that holds job upload until the run's signing job of attempt 1
// succeeded. Every doubt ends NOT SIGNED with a non-zero exit. The poll loop runs in process with a fake clock and a fake job list;
// the command line runs against the stub gh (ghstub.mjs): no network, no token.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, describe, test } from 'node:test';
import { waitSign } from '../publish/wait-sign.mjs';
import { makeGhStub, stubEnv } from './ghstub.mjs';
import { ROOT } from './trees.mjs';

const temps = [];
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

const RUN = 4242;
const ENDPOINT = `repos/eve-cyno/plugins/actions/runs/${RUN}/attempts/1/jobs?per_page=100`;
const job = (name, status, conclusion = null, o = {}) => ({ id: Math.floor(Math.random() * 1e9), run_id: RUN, run_attempt: 1, name, status, conclusion, ...o });
const page = (jobs) => ({ total_count: jobs.length, jobs });

/** A fake clock: sleep moves time forward and records each wait; nothing really waits. */
function fakeClock() {
  let t = 1_000_000;
  const sleeps = [];
  return { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, sleeps };
}

/** waitSign with a fake clock and `answers`, one per read (a list of jobs, or { error }); the last one repeats. */
async function poll(answers, o = {}) {
  const clock = fakeClock();
  const calls = [];
  const lines = [];
  const r = await waitSign({
    runId: RUN, target: o.target ?? 'production', timeoutMs: o.timeoutMs ?? 45 * 60_000, pollMs: o.pollMs ?? 15_000,
    now: clock.now, sleep: clock.sleep, log: (l) => lines.push(l),
    getJobs: async (endpoint) => {
      calls.push(endpoint);
      const a = answers[Math.min(calls.length - 1, answers.length - 1)];
      return Array.isArray(a) ? { items: a } : a;
    },
  });
  return { ...r, calls, lines, sleeps: clock.sleeps };
}

/** Each fake-clock case ends in milliseconds; a loop the fake clock never ends fails at 10 s instead of hanging the suite. */
const FAKE = { timeout: 10_000 };

describe('WS-1 a completed signing job', () => {
  test('success: SIGNED sign, exit 0, one read of attempt 1', FAKE, async () => {
    const r = await poll([[job('build', 'completed', 'success'), job('sign', 'completed', 'success'), job('sign-test', 'completed', 'skipped'), job('upload', 'in_progress')]]);
    assert.equal(r.code, 0);
    assert.deepEqual(r.lines, ['SIGNED sign']);
    assert.deepEqual(r.calls, [ENDPOINT]);
  });
  for (const c of ['failure', 'cancelled', 'skipped', 'timed_out', 'action_required', 'neutral', 'stale', 'something-new']) {
    test(`${c}: NOT SIGNED sign ${c}, exit 1`, FAKE, async () => {
      const r = await poll([[job('sign', 'completed', c)]]);
      assert.equal(r.code, 1);
      assert.deepEqual(r.lines, [`NOT SIGNED sign ${c}`]);
    });
  }
  test('completed without a conclusion: NOT SIGNED, exit 1', FAKE, async () => {
    const r = await poll([[job('sign', 'completed', null)]]);
    assert.equal(r.code, 1);
    assert.equal(r.lines.at(-1), 'NOT SIGNED sign none');
  });
  test('a conclusion with control characters stays one printable line', FAKE, async () => {
    const r = await poll([[job('sign', 'completed', 'x\n::error::y\r##[z')]]);
    assert.equal(r.code, 1);
    assert.equal(r.lines.length, 1);
    assert.match(r.lines[0], /^NOT SIGNED sign [\x20-\x7e]+$/);
    assert.doesNotMatch(r.lines[0], /##\[/);
  });
  test('target test waits for sign-test; a skipped sign does not count', FAKE, async () => {
    const r = await poll([[job('sign', 'completed', 'skipped'), job('sign-test', 'completed', 'success')]], { target: 'test' });
    assert.equal(r.code, 0);
    assert.deepEqual(r.lines, ['SIGNED sign-test']);
  });
  test('target production: a successful sign-test never counts as sign', FAKE, async () => {
    const r = await poll([[job('sign-test', 'completed', 'success')]]);
    assert.equal(r.code, 1);
    assert.equal(r.lines.at(-1), 'NOT SIGNED sign error');
  });
});

describe('WS-2 polling and the deadline (fake clock)', () => {
  test('waiting, queued, in progress, then success: SIGNED after polls of --poll-s', FAKE, async () => {
    const r = await poll([[job('sign', 'waiting')], [job('sign', 'queued')], [job('sign', 'in_progress')], [job('sign', 'completed', 'success')]]);
    assert.equal(r.code, 0);
    assert.deepEqual(r.lines.filter((l) => /SIGNED/.test(l)), ['SIGNED sign']);
    assert.equal(r.calls.length, 4);
    assert.deepEqual(r.sleeps, [15_000, 15_000, 15_000]);
  });
  test('pending and requested are waiting states too', FAKE, async () => {
    const r = await poll([[job('sign', 'pending')], [job('sign', 'requested')], [job('sign', 'completed', 'success')]]);
    assert.equal(r.code, 0);
  });
  test('still waiting at the deadline: NOT SIGNED sign timeout, exit 1', FAKE, async () => {
    const r = await poll([[job('sign', 'waiting')]], { timeoutMs: 60_000, pollMs: 15_000 });
    assert.equal(r.code, 1);
    assert.equal(r.lines.at(-1), 'NOT SIGNED sign timeout');
    assert.equal(r.sleeps.reduce((a, b) => a + b, 0), 60_000);
    assert.equal(r.calls.length, 5);
  });
  test('the last sleep never passes the deadline', FAKE, async () => {
    const r = await poll([[job('sign', 'in_progress')]], { timeoutMs: 40_000, pollMs: 15_000 });
    assert.equal(r.lines.at(-1), 'NOT SIGNED sign timeout');
    assert.deepEqual(r.sleeps, [15_000, 15_000, 10_000]);
  });
  test('success read at the deadline still counts', FAKE, async () => {
    const r = await poll([[job('sign', 'waiting')], [job('sign', 'completed', 'success')]], { timeoutMs: 15_000, pollMs: 15_000 });
    assert.equal(r.code, 0);
    assert.deepEqual(r.lines, ['SIGNED sign']);
  });
});

describe('WS-3 doubt about the job list: ERROR, then NOT SIGNED', () => {
  const refused = async (jobs, why, o) => {
    const r = await poll([jobs], o);
    assert.equal(r.code, 1);
    assert.equal(r.lines.length, 2, r.lines.join('\n'));
    assert.match(r.lines[0], /^ERROR: /);
    assert.match(r.lines[0], why);
    assert.equal(r.lines[1], `NOT SIGNED ${o?.target === 'test' ? 'sign-test' : 'sign'} error`);
    assert.equal(r.calls.length, 1, 'no further read after a refusal');
  };
  test('two jobs named sign', FAKE, () => refused([job('sign', 'completed', 'success'), job('sign', 'completed', 'success')], /2 jobs named sign/));
  test('no job named sign', FAKE, () => refused([job('build', 'completed', 'success'), job('upload', 'in_progress')], /0 jobs named sign/));
  test('a job name that differs in case or spaces is not sign', FAKE, () => refused([job('Sign', 'completed', 'success'), job('sign ', 'completed', 'success')], /0 jobs named sign/));
  test('a job of another attempt', FAKE, () => refused([job('sign', 'completed', 'success', { run_attempt: 2 })], /attempt/));
  test('a job without a run_attempt', FAKE, () => refused([job('sign', 'completed', 'success', { run_attempt: undefined })], /attempt/));
  test('a job of another run', FAKE, () => refused([job('sign', 'completed', 'success', { run_id: RUN + 1 })], /run/));
  test('an unknown status', FAKE, () => refused([job('sign', 'mystery')], /status/));
  test('a job that is not an object', FAKE, () => refused([null, job('sign', 'completed', 'success')], /not a job/));
  test('a job without a string name', FAKE, () => refused([job(7, 'completed', 'success'), job('sign', 'completed', 'success')], /not a job/));
  test('a list that is not a list', FAKE, async () => {
    const r = await poll([{ items: { jobs: [] } }]);
    assert.equal(r.code, 1);
    assert.equal(r.lines.at(-1), 'NOT SIGNED sign error');
  });
  test('target test: two jobs named sign-test', FAKE, () => refused([job('sign-test', 'completed', 'success'), job('sign-test', 'waiting')], /2 jobs named sign-test/, { target: 'test' }));
});

describe('WS-4 API errors: three tries per read', () => {
  test('two errors then success: SIGNED', FAKE, async () => {
    const r = await poll([{ error: 'x: gh api exited 1: boom' }, { error: 'y' }, [job('sign', 'completed', 'success')]]);
    assert.equal(r.code, 0);
    assert.equal(r.lines.at(-1), 'SIGNED sign');
    assert.equal(r.calls.length, 3);
  });
  test('three errors: ERROR, NOT SIGNED sign error, exit 1, no fourth read', FAKE, async () => {
    const r = await poll([{ error: 'gh api exited 1: HTTP 502' }]);
    assert.equal(r.code, 1);
    assert.equal(r.calls.length, 3);
    assert.match(r.lines.at(-2), /^ERROR: .*3 tries.*HTTP 502/);
    assert.equal(r.lines.at(-1), 'NOT SIGNED sign error');
  });
  test('errors after a waiting read count afresh per read', FAKE, async () => {
    const r = await poll([[job('sign', 'waiting')], { error: 'a' }, { error: 'b' }, [job('sign', 'completed', 'success')]]);
    assert.equal(r.code, 0);
  });
  test('a getJobs that throws counts as an API error', FAKE, async () => {
    const clock = fakeClock();
    const lines = [];
    const r = await waitSign({ runId: RUN, target: 'production', timeoutMs: 60_000, pollMs: 15_000, now: clock.now, sleep: clock.sleep,
      log: (l) => lines.push(l), getJobs: async () => { throw new Error('kaboom'); } });
    assert.equal(r.code, 1);
    assert.equal(lines.at(-1), 'NOT SIGNED sign error');
  });
});

describe('WS-5 the command line (stub gh)', () => {
  const BIN = makeGhStub(temps);
  const TOOL = path.join(ROOT, 'tools', 'publish', 'wait-sign.mjs');
  const cli = (args, routes = {}) => {
    const s = stubEnv(BIN, routes, temps);
    const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: s.env, timeout: 60_000 });
    return { code: r.status, out: r.stdout, err: r.stderr, log: s.log() };
  };
  test('success through gh: SIGNED sign, exit 0, a GET of attempt 1 of eve-cyno/plugins on github.com', () => {
    const r = cli(['--run-id', String(RUN), '--target', 'production'], { [`GET ${ENDPOINT}`]: { stdout: [page([job('sign', 'completed', 'success')])] } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.out, 'SIGNED sign\n');
    assert.equal(r.log.length, 1);
    assert.ok(r.log[0].includes('--hostname=github.com'));
    assert.ok(r.log[0].includes('--method=GET'));
    assert.equal(r.log[0].at(-1), ENDPOINT);
  });
  test('failure through gh: NOT SIGNED sign failure, exit 1', () => {
    const r = cli(['--run-id', String(RUN), '--target', 'production'], { [`GET ${ENDPOINT}`]: { stdout: [page([job('sign', 'completed', 'failure')])] } });
    assert.equal(r.code, 1);
    assert.equal(r.out.trim().split('\n').at(-1), 'NOT SIGNED sign failure');
  });
  test('target test through gh: SIGNED sign-test', () => {
    const r = cli(['--run-id', String(RUN), '--target', 'test'], { [`GET ${ENDPOINT}`]: { stdout: [page([job('sign-test', 'completed', 'success')])] } });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.out, 'SIGNED sign-test\n');
  });
  test('gh failing three times: ERROR, NOT SIGNED, exit 1', () => {
    const r = cli(['--run-id', String(RUN), '--target', 'production', '--poll-s', '1'], { [`GET ${ENDPOINT}`]: { stderr: 'HTTP 500\n', exit: 1 } });
    assert.equal(r.code, 1);
    assert.equal(r.log.length, 3);
    assert.equal(r.out.trim().split('\n').at(-1), 'NOT SIGNED sign error');
  });
  test('an incomplete list (total_count above the jobs read): ERROR, NOT SIGNED', () => {
    const r = cli(['--run-id', String(RUN), '--target', 'production', '--poll-s', '1'], { [`GET ${ENDPOINT}`]: { stdout: [{ total_count: 2, jobs: [job('sign', 'completed', 'success')] }] } });
    assert.equal(r.code, 1);
    assert.equal(r.out.trim().split('\n').at(-1), 'NOT SIGNED sign error');
  });
  for (const args of [
    ['--run-id', '1', '--target', 'staging'],
    ['--run-id', '1'],
    ['--target', 'production'],
    ['--run-id', 'abc', '--target', 'production'],
    ['--run-id', '0', '--target', 'production'],
    ['--run-id', '-5', '--target', 'production'],
    ['--run-id', '12345678901234567', '--target', 'production'],
    ['--run-id', '1', '--target', 'production', '--timeout-min', '0'],
    ['--run-id', '1', '--target', 'production', '--timeout-min', '1.5'],
    ['--run-id', '1', '--target', 'production', '--timeout-min', '721'],
    ['--run-id', '1', '--target', 'production', '--poll-s', '0'],
    ['--run-id', '1', '--target', 'production', '--poll-s', '601'],
    ['--run-id', '1', '--target', 'production', 'extra'],
    ['--run-id', '1', '--target', 'production', '--attempt', '2'],
  ]) {
    test(`usage: ${args.join(' ')} exits 2 before any request`, () => {
      const r = cli(args);
      assert.equal(r.code, 2, r.out + r.err);
      assert.match(r.err, /usage: node tools\/publish\/wait-sign\.mjs/);
      assert.equal(r.out, '');
      assert.deepEqual(r.log, []);
    });
  }
});
