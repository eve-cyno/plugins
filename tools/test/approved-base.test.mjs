// Tests of tools/approved-base.mjs (plan 4.5 step 1 and 2): <A> is the commit of the newest other run of publish.yml or resign.yml
// that this repository started by an event of that workflow (publish.yml: a dispatch; resign.yml: a dispatch or its schedule), with
// an approval of environment index by the environment's only required reviewer and successful sign and upload jobs; the compare
// status of <A> to <B> must be ahead or identical. GitHub is a stub gh on PATH (ghstub.mjs) answering with bodies shaped like
// the REST answers of the environment, runs, approvals, jobs and compare endpoints; the reviewer is read from the environment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { approvedBase, reviewRun, uploadShape } from '../approved-base.mjs';
import { REVIEWER as WHO, envDoc, makeGhStub, stubEnv, userReviewer } from './ghstub.mjs';

const temps = [];
after(() => { for (const t of temps) fs.rmSync(t, { recursive: true, force: true }); });
const BIN = makeGhStub(temps);
const R = 'repos/eve-cyno/plugins';
const REVIEWER = WHO.id;
const sha = (c) => c.repeat(40);
const B = sha('b');
const A = sha('a');
/** The login or the id of the test reviewer, anywhere in a text. */
const NAMES_REVIEWER = new RegExp(`${WHO.login}|${WHO.id}`, 'i');
/** The owner is never sent to Discord by this tool (ruling R3: Discord stays only for repair runs, read by the runbook). */
const NAMES_DISCORD = /discord/i;
/**
 * The by-hand reading of reviewRun's ERRORs. reviewRun is shared with the repair path (tools/lib/repairbase.mjs), where no trusted
 * worktree check runs, so the text carries both readings: <A> is the trusted worktree's commit, and a repair keeps the owner's Discord
 * reading (ruling R3).
 */
const BY_HAND = "read every attempt on the run page; <A> must be the trusted worktree's commit; a repair reads its candidates against the "
  + 'Discord head log (docs/RUNBOOK.md, a re-run)';
const REPAIR_READING = 'a repair reads its candidates against the Discord head log';
/** No line names Discord outside the repair reading of BY_HAND (the only text the repair path shares). */
const noDiscord = (text) => assert.doesNotMatch(text.replaceAll(REPAIR_READING, ''), NAMES_DISCORD, 'no non-repair output names Discord');
const BY_HAND_RE = new RegExp(`: ${BY_HAND.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm');

const GIT_ENV = {
  ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};
const git = (dir, ...a) => {
  const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir, files) => {
  for (const [p, text] of Object.entries(files)) {
    const f = path.join(dir, p);
    if (text === null) { fs.rmSync(f); continue; }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
};
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--allow-empty', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); temps.push(d); return d; };
/** A git repository with one commit of `files`: { dir, head }. */
function repo(files = { 'README.md': 'trusted\n' }) {
  const dir = tempDir('ab-trusted-');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, files);
  return { dir, head: commit(dir, 'trusted') };
}
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/**
 * The trusted worktree for a CLI run: a git repository holding a copy of this checkout's tools/ (tests left out) and
 * vendor/eve-cyno-host/ (merge-scope loads its manifest code), node_modules linked and excluded, plus `files`; one commit. The tool
 * reads the HEAD of the checkout it runs from, so the copy's tool is the one run: { dir, head, tool }.
 */
function toolRepo(files = {}) {
  const dir = tempDir('ab-tools-');
  git(dir, 'init', '-q', '-b', 'main');
  fs.cpSync(path.join(ROOT, 'tools'), path.join(dir, 'tools'), { recursive: true, filter: (src) => path.resolve(src) !== path.join(ROOT, 'tools', 'test') });
  fs.cpSync(path.join(ROOT, 'vendor', 'eve-cyno-host'), path.join(dir, 'vendor', 'eve-cyno-host'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), 'node_modules\n');
  write(dir, files);
  return { dir, head: commit(dir, 'trusted'), tool: path.join(dir, 'tools', 'approved-base.mjs') };
}

/** One workflow run as the list and get endpoints answer it. */
function run(id, wf, headSha, created) {
  return {
    id, name: wf.replace('.yml', ''), path: `.github/workflows/${wf}`, head_branch: 'main', head_sha: headSha,
    event: wf === 'resign.yml' ? 'schedule' : 'workflow_dispatch', status: 'completed', conclusion: 'success', run_attempt: 1,
    created_at: created, html_url: `https://github.com/eve-cyno/plugins/actions/runs/${id}`,
    head_repository: { id: 901, node_id: 'R_plugins', name: 'plugins', full_name: 'eve-cyno/plugins' },
  };
}
/**
 * A pull_request run of a publish.yml that a fork changed to run on pull_request: the fork's branch is named main, so the run has
 * the path and head_branch of a run of main; its head repository is the fork.
 */
const forkRun = (id, created, o = {}) => ({ ...run(id, 'publish.yml', sha('f'), created), event: 'pull_request',
  head_repository: { id: 977, node_id: 'R_fork', name: 'plugins', full_name: 'someone/plugins' }, ...o });
const approval = (user, envs, state = 'approved') => ({
  environments: envs.map((name, i) => ({ id: i + 1, node_id: `EN_${name}`, name })), state, comment: '', user: { login: `user-${user}`, id: user, type: 'User' },
});
/** The jobs of every attempt of a run (GET .../jobs?filter=all): [name, conclusion, attempt (default 1)]. */
const jobs = (runId, list) => [{ total_count: list.length, jobs: list.map(([name, conclusion, attempt = 1], i) => ({ id: runId * 10 + i, run_id: runId, name, status: 'completed', conclusion, run_attempt: attempt })) }];
const JOBS = (id) => `${R}/actions/runs/${id}/jobs?filter=all&per_page=100`;
const PUBLISHED = (id) => ({ approvals: [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'])], jobs: jobs(id, [['build', 'success'], ['sign', 'success'], ['sign-test', 'skipped'], ['upload', 'success'], ['verify', 'success']]) });

/** The runs a case lists: [{ run, approvals, jobs }]; `under` is the run under review. */
function routes({ under, others, compare = 'ahead', publishPages, environment, extra = {} }) {
  const all = [under, ...others];
  const of = (wf) => all.filter((x) => x.run.path.endsWith(wf)).map((x) => x.run);
  const page = (list) => [{ total_count: list.length, workflow_runs: list }];
  const r = {
    [`GET ${R}/environments/index`]: environment ?? { stdout: envDoc('index') },
    [`GET ${R}/actions/runs/${under.run.id}`]: { stdout: under.run },
    [`GET ${R}/actions/workflows/publish.yml/runs?per_page=100`]: { stdout: publishPages ?? page(of('publish.yml')) },
    [`GET ${R}/actions/workflows/resign.yml/runs?per_page=100`]: { stdout: page(of('resign.yml')) },
    ...extra,
  };
  for (const x of all) {
    r[`GET ${R}/actions/runs/${x.run.id}/approvals`] ??= { stdout: x.approvals ?? [] };
    r[`GET ${JOBS(x.run.id)}`] ??= { stdout: x.jobs ?? jobs(x.run.id, []) };
  }
  for (const x of others) r[`GET ${R}/compare/${x.run.head_sha}...${B}`] = { stdout: { status: compare, ahead_by: 1, behind_by: 0, total_commits: 1, files: [] } };
  return r;
}

const UNDER = { run: run(300, 'publish.yml', B, '2026-12-10T10:00:00Z'), ...PUBLISHED(300) };
const GOOD = { run: run(200, 'publish.yml', A, '2026-12-01T10:00:00Z'), ...PUBLISHED(200) };

async function call(spec, { runId = 300 } = {}) {
  const { env, log } = stubEnv(BIN, routes(spec), temps);
  const r = await approvedBase({ runId, env });
  const text = r.lines.join('\n');
  assert.doesNotMatch(text, NAMES_REVIEWER, 'the reviewer\'s login and id are never printed');
  noDiscord(text);
  return { ...r, text, calls: log() };
}
/** The case finds <A> = GOOD's commit after skipping `skipped` with a line matching `why`. */
async function skips(skipped, why) {
  const r = await call({ under: UNDER, others: [skipped, GOOD] });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`^A ${A} from run 200 `, 'm'));
  assert.match(r.text, new RegExp(`^skip run ${skipped.run.id} .*${why}`, 'm'));
  assert.match(r.text, new RegExp(`compare ${A}\\.\\.\\.${B}: ahead`));
  assert.match(r.text, new RegExp(`https://github\\.com/eve-cyno/plugins/compare/${A}\\.\\.\\.${B}`));
  assert.match(r.text, /^Read every change other than the entries\/<id>\.json files and revoked\.json \(anything else in entries\/ too\): https:/m);
  return r;
}

describe('approved-base: <A> skips every run that is not an approved, signed and uploaded other run', () => {
  test('AB-good: the newest other run with an approved index and successful sign and upload is <A>', async () => {
    const r = await skips({ run: run(250, 'resign.yml', sha('c'), '2026-12-05T06:17:00Z'), approvals: [], jobs: jobs(250, [['check', 'success'], ['head', 'skipped'], ['sign', 'skipped'], ['upload', 'skipped'], ['verify', 'skipped']]) }, "no approval of index by the environment's reviewer");
    assert.ok(!r.calls.some((a) => /compare\/c{40}/.test(a[a.length - 1])), 'no compare for a skipped run');
  });
  test('AB-skip-noop-resign: a re-sign that ended at check', () => skips({ run: run(250, 'resign.yml', sha('c'), '2026-12-05T06:17:00Z'), approvals: [], jobs: jobs(250, [['check', 'success'], ['head', 'skipped'], ['sign', 'skipped'], ['upload', 'skipped'], ['verify', 'skipped']]) }, 'no approval of index'));
  test('AB-skip-test-run: a target test run (mirror approval only)', () => skips({ run: run(251, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(REVIEWER, ['mirror'])], jobs: jobs(251, [['build', 'success'], ['sign', 'skipped'], ['sign-test', 'success'], ['upload', 'success'], ['verify', 'success']]) }, 'no approval of index'));
  test('AB-skip-other-user: index approved by another user', () => skips({ run: run(252, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(777, ['index']), approval(777, ['mirror'])], jobs: PUBLISHED(252).jobs }, 'no approval of index'));
  test('AB-skip-rejected: index rejected by the reviewer account', () => skips({ run: run(253, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(REVIEWER, ['index'], 'rejected')], jobs: jobs(253, [['build', 'success'], ['sign', 'skipped'], ['upload', 'skipped']]) }, 'no approval of index'));
  test('AB-skip-under-review: the run under review itself, even approved, signed and uploaded', async () => {
    const r = await skips({ run: run(254, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [], jobs: jobs(254, []) }, 'no approval of index');
    assert.match(r.text, /^skip run 300 .*the run under review/m);
    assert.ok(!r.calls.some((a) => a[a.length - 1] === `${R}/actions/runs/300/approvals`), 'the run under review is never a candidate');
  });
  test('AB-skip-upload-failed: sign succeeded, upload failed', () => skips({ run: run(255, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'])], jobs: jobs(255, [['build', 'success'], ['sign', 'success'], ['upload', 'failure']]) }, 'job upload concluded failure'));
  test('AB-skip-mirror-refused: index approved, mirror refused, upload skipped', () => skips({ run: run(256, 'resign.yml', sha('c'), '2026-12-05T06:17:00Z'), approvals: [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'], 'rejected')], jobs: jobs(256, [['check', 'success'], ['head', 'success'], ['sign', 'success'], ['upload', 'skipped']]) }, 'job upload concluded skipped'));
  test('AB-skip-sign-failed: index approved, sign failed', () => skips({ run: run(257, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(REVIEWER, ['index'])], jobs: jobs(257, [['build', 'success'], ['sign', 'failure'], ['upload', 'skipped']]) }, 'job sign concluded failure'));
  test('AB-skip-two-sign-jobs: a run with two jobs named sign', () => skips({ run: run(258, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(REVIEWER, ['index'])], jobs: jobs(258, [['sign', 'success'], ['sign', 'success'], ['upload', 'success']]) }, '2 jobs named sign'));
  test('AB-approved-no-sign: an approved run whose attempt 1 has no job sign is an ERROR (job sign is what asks for the approval)', async () => {
    const lists = [[1, []], [1, [['build', 'success'], ['upload', 'skipped']]], [2, [['build', 'success'], ['upload', 'skipped'], ['sign', 'skipped', 2]]]];
    for (const [attempt, list] of lists) {
      const r = await call({ under: UNDER, others: [{ run: { ...run(259, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), run_attempt: attempt }, approvals: [approval(REVIEWER, ['index'])], jobs: jobs(259, list) }, GOOD] });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /^ERROR: run 259 \(publish\.yml, created [^)]*\): approved, 0 jobs named sign in attempt 1/m);
      assert.match(r.text, BY_HAND_RE, 'the by-hand reading in full');
      assert.doesNotMatch(r.text, /^A /m, 'no older run becomes <A> past it');
    }
  });
  test('AB-order: the newest across both workflows wins', async () => {
    const resign = { run: run(260, 'resign.yml', sha('d'), '2026-12-08T06:17:00Z'), approvals: [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'])], jobs: jobs(260, [['check', 'success'], ['head', 'success'], ['sign', 'success'], ['upload', 'success']]) };
    const r = await call({ under: UNDER, others: [GOOD, resign] });
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, new RegExp(`^A ${sha('d')} from run 260 \\(resign\\.yml`, 'm'));
  });
  test('AB-order-tie: on equal created_at the higher run id is newer', async () => {
    const twin = { run: run(199, 'resign.yml', sha('d'), GOOD.run.created_at), approvals: [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'])], jobs: jobs(199, [['sign', 'success'], ['upload', 'success']]) };
    const r = await call({ under: UNDER, others: [twin, GOOD] });
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, new RegExp(`^A ${A} from run 200 `, 'm'));
  });
  // A fork may change publish.yml to run on pull_request and name its branch main: such a run has the path and the head_branch of
  // a run of main, and jobs named sign and upload of its own. A run whose head repository is not this one is skipped before its
  // approvals or jobs are read (a re-run of it could otherwise stop every review with an ERROR).
  const notRead = (r, id) => {
    for (const end of [`${R}/actions/runs/${id}/approvals`, JOBS(id)]) assert.ok(!r.calls.some((a) => a[a.length - 1] === end), `${end} is not read`);
  };
  test('approved-base skips a pull_request run on a fork branch named main', async () => {
    const created = '2026-12-05T10:00:00Z';
    for (const [x, event] of [[forkRun(270, created), 'pull_request'],
      [forkRun(270, created, { event: 'pull_request_target' }), 'pull_request_target'], [forkRun(270, created, { event: 'push' }), 'push'],
      [forkRun(270, created, { event: 'workflow_run' }), 'workflow_run'], [forkRun(270, created, { event: undefined }), 'none'],
      [forkRun(270, created, { event: 'Workflow_Dispatch' }), 'Workflow_Dispatch']]) {
      // Approved, signed and uploaded, and newer than run 200: without the rule it would be <A>.
      const r = await skips({ run: x, ...PUBLISHED(270) }, `started by event ${event}, not workflow_dispatch$`);
      notRead(r, 270);
    }
  });
  // A run of this repository started by another event (a commit on main that added `on: push` to publish.yml) is never <A>, but it
  // is reviewed: its index approval and a successful sign mean its signed head may have gone live, so it is no first publish.
  test('AB-own-other-event: an own-repository run of another event is read, may count as signed, and is never <A>', async () => {
    const created = '2026-12-05T10:00:00Z';
    const own = (event, wf = 'publish.yml') => ({ ...run(273, wf, sha('c'), created), event });
    const UPLOAD_FAILED = jobs(273, [['build', 'success'], ['sign', 'success'], ['upload', 'failure']]);
    for (const [x, list, events] of [[own('push'), PUBLISHED(273).jobs, 'workflow_dispatch'], [own('push'), UPLOAD_FAILED, 'workflow_dispatch'],
      [own('pull_request'), PUBLISHED(273).jobs, 'workflow_dispatch'], [own('push', 'resign.yml'), PUBLISHED(273).jobs, 'workflow_dispatch or schedule']]) {
      const approvals = PUBLISHED(273).approvals;
      const alone = await call({ under: UNDER, others: [{ run: x, approvals, jobs: list }] });
      assert.equal(alone.code, 1, alone.text);
      assert.match(alone.text, new RegExp(`^skip run 273 .*started by event ${x.event}, not ${events}$`, 'm'));
      assert.match(alone.text, /^NOT A FIRST PUBLISH: run 273 \([a-z]+\.yml, created [^)]*\) has an approval of index/m);
      assert.doesNotMatch(alone.text, /^(A |FIRST PUBLISH)/m);
      assert.ok(alone.calls.some((a) => a[a.length - 1] === JOBS(273)), 'an own-repository run is reviewed whatever its event');
      const r = await skips({ run: x, approvals, jobs: list }, `started by event ${x.event}, not ${events}$`);
      assert.ok(r.calls.some((a) => a[a.length - 1] === JOBS(273)));
    }
    const unsigned = { run: own('push'), approvals: [], jobs: jobs(273, [['build', 'success'], ['sign', 'skipped'], ['upload', 'skipped']]) };
    assert.equal((await call({ under: UNDER, others: [unsigned] })).code, 3, 'an own push run that signed nothing: still a first publish');
  });
  test('AB-events-per-workflow: publish.yml counts a dispatch only, resign.yml a dispatch or its schedule', async () => {
    const created = '2026-12-05T10:00:00Z';
    const scheduled = { run: { ...run(274, 'publish.yml', sha('c'), created), event: 'schedule' }, ...PUBLISHED(274) };
    await skips(scheduled, 'started by event schedule, not workflow_dispatch$');
    for (const event of ['schedule', 'workflow_dispatch']) {
      const resign = { run: { ...run(275, 'resign.yml', sha('d'), created), event }, ...PUBLISHED(275) };
      const r = await call({ under: UNDER, others: [resign, GOOD] });
      assert.equal(r.code, 0, r.text);
      assert.match(r.text, new RegExp(`^A ${sha('d')} from run 275 \\(resign\\.yml`, 'm'), event);
    }
    const under = await call({ under: { ...UNDER, run: { ...UNDER.run, event: 'schedule' } }, others: [GOOD] });
    assert.equal(under.code, 1, under.text);
    assert.match(under.text, /^ERROR: run 300: started by event schedule, not workflow_dispatch$/m);
  });
  test('approved-base skips a run whose head repository is not eve-cyno/plugins', async () => {
    const created = '2026-12-05T10:00:00Z';
    const own = run(271, 'publish.yml', sha('c'), created);
    for (const [repo, named] of [[{ id: 977, full_name: 'someone/plugins' }, 'someone/plugins'], [null, 'none'], [undefined, 'none'],
      [{ id: 901, name: 'plugins' }, 'none'], [{ full_name: 'eve-cyno/plugins-old' }, 'eve-cyno/plugins-old'],
      [{ full_name: 'Eve-Cyno/Plugins' }, 'Eve-Cyno/Plugins'], ['eve-cyno/plugins', 'none']]) {
      const r = await skips({ run: { ...own, head_repository: repo }, ...PUBLISHED(271) }, `its head repository is ${named}, not eve-cyno/plugins$`);
      notRead(r, 271);
    }
    const resign = { ...run(272, 'resign.yml', sha('d'), created), head_repository: { full_name: 'someone/plugins' } };
    notRead(await skips({ run: resign, ...PUBLISHED(272) }, 'its head repository is someone/plugins, not eve-cyno/plugins$'), 272);
  });
  test('AB-under-review-foreign: a run under review that a fork or another repository started is an ERROR', async () => {
    for (const [under, re] of [[forkRun(300, '2026-12-10T10:00:00Z'), /^ERROR: run 300: started by event pull_request, not workflow_dispatch$/m],
      [{ ...UNDER.run, head_repository: { full_name: 'someone/plugins' } }, /^ERROR: run 300: its head repository is someone\/plugins, not eve-cyno\/plugins$/m]]) {
      const r = await call({ under: { ...UNDER, run: under }, others: [GOOD] });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, re);
      assert.equal(r.lines.length, 1, 'nothing else is read or printed');
    }
  });
});

describe('approved-base: direction and failures', () => {
  test('AB-identical: <A> equal to <B> passes', async () => {
    const r = await call({ under: UNDER, others: [GOOD], compare: 'identical' });
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /: identical/);
  });
  test('AB-behind: NO APPROVAL', async () => {
    const r = await call({ under: UNDER, others: [GOOD], compare: 'behind' });
    assert.equal(r.code, 1);
    assert.match(r.text, /^NO APPROVAL: compare .* is behind/m);
  });
  test('AB-diverged: NO APPROVAL', async () => {
    const r = await call({ under: UNDER, others: [GOOD], compare: 'diverged' });
    assert.equal(r.code, 1);
    assert.match(r.text, /^NO APPROVAL: compare .* is diverged/m);
  });
  test('AB-first-publish: no approved run at all', async () => {
    const r = await call({ under: UNDER, others: [{ run: run(251, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(REVIEWER, ['mirror'])], jobs: jobs(251, [['sign-test', 'success'], ['upload', 'success']]) }] });
    assert.equal(r.code, 3, r.text);
    assert.match(r.text, /^FIRST PUBLISH: /m);
    assert.match(r.text, /only while the trusted worktree's commit is <X>, the newest commit you read in full, and no index head was ever published /);
    assert.match(r.text, /no index head was ever published \(the verified-run ledger of ruling R11, ~\/\.local\/state\/eve-cyno\/plugins-verified\.tsv, has no line\)/,
      'FIRST PUBLISH names the record it relies on');
  });
  test('AB-first-publish-signed: a run with an approved index and a successful sign but no successful upload means no first publish', async () => {
    // Its signed head may have gone live (it is a recovery R2 candidate), so a missing live head after it is a deleted head.
    const failed = { run: run(255, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), approvals: [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'])], jobs: jobs(255, [['build', 'success'], ['sign', 'success'], ['upload', 'failure']]) };
    const refused = { run: run(256, 'resign.yml', sha('d'), '2026-12-04T06:17:00Z'), approvals: [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'], 'rejected')], jobs: jobs(256, [['check', 'success'], ['head', 'success'], ['sign', 'success'], ['upload', 'skipped']]) };
    for (const [others, id] of [[[failed], 255], [[refused], 256], [[failed, refused], 255]]) {
      const r = await call({ under: UNDER, others });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, new RegExp(`^NOT A FIRST PUBLISH: run ${id} \\([a-z]+\\.yml, created [^)]*\\) has an approval of index by the environment's reviewer and a successful sign`, 'm'));
      assert.match(r.text, /only a repair run \(recovery R2\)/);
      assert.doesNotMatch(r.text, /^FIRST PUBLISH/m);
    }
    const unsigned = { ...failed, jobs: jobs(255, [['build', 'success'], ['sign', 'failure'], ['upload', 'skipped']]) };
    assert.equal((await call({ under: UNDER, others: [unsigned] })).code, 3, 'a failed sign signed nothing: still a first publish');
  });
  // A re-run: every job refuses any attempt but the first at its first step, so only attempt 1 can sign or upload. The jobs are read
  // for every attempt (filter=all), and attempt 1 is judged; a later attempt's skipped sign and upload never hide what attempt 1 did.
  const rerun = (attempt, approvals, list) => ({ run: { ...run(254, 'publish.yml', sha('c'), '2026-12-05T10:00:00Z'), run_attempt: attempt }, approvals, jobs: jobs(254, list) });
  const LATER = (n) => [['build', 'failure', n], ['sign', 'skipped', n], ['upload', 'skipped', n], ['verify', 'skipped', n]];
  const BOTH = [approval(REVIEWER, ['index']), approval(REVIEWER, ['mirror'])];
  test('AB-rerun-unapproved-skip: a re-run of a run with no index approval (a target test run) is skipped and never blocks', async () => {
    const test2 = (n) => rerun(n, [approval(REVIEWER, ['mirror'])], [['build', 'success'], ['sign', 'skipped'], ['sign-test', 'success'], ['upload', 'success'], ['verify', 'failure'], ...LATER(n)]);
    for (const n of [2, 3]) {
      const r = await call({ under: UNDER, others: [test2(n), GOOD] });
      assert.equal(r.code, 0, r.text);
      assert.match(r.text, /^skip run 254 .*no approval of index by the environment's reviewer/m);
      assert.match(r.text, new RegExp(`^A ${A} from run 200 `, 'm'));
      assert.ok(r.calls.some((a) => a[a.length - 1] === JOBS(254)), 'an unapproved re-run\'s jobs are read: its attempt 1 did not sign');
      const first = await call({ under: UNDER, others: [test2(n)] });
      assert.equal(first.code, 3, `a re-run test run does not block a first publish\n${first.text}`);
      assert.match(first.text, /^FIRST PUBLISH: /m);
    }
  });
  test('AB-rerun-approval-missing: a re-run that lists no index approval but whose attempt 1 signed is an ERROR (the list may show the latest attempt only)', async () => {
    // Job sign asks for the index approval, so a sign of attempt 1 that succeeded means the approvals list lacks that approval.
    const signed = [['build', 'success'], ['sign', 'success'], ['upload', 'success'], ['verify', 'failure'], ...LATER(2)];
    for (const [approvals, others] of [[[], [GOOD]], [[approval(REVIEWER, ['mirror'])], [GOOD]], [[approval(777, ['index'])], [GOOD]], [[], []]]) {
      const r = await call({ under: UNDER, others: [rerun(2, approvals, signed), ...others] });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /^ERROR: run 254 \(publish\.yml, created [^)]*\) lists no index approval by the reviewer, yet attempt 1 signed/m);
      assert.match(r.text, BY_HAND_RE, 'the by-hand reading in full');
      assert.doesNotMatch(r.text, /^(A |FIRST PUBLISH)/m, 'neither an older <A> nor a first publish past it');
    }
    const unknown = await call({ under: UNDER, others: [rerun(undefined, [], []), GOOD] });
    assert.equal(unknown.code, 1, `no approval and no valid attempt: its jobs cannot be judged\n${unknown.text}`);
    assert.match(unknown.text, /^ERROR: run 254 .* names no valid run_attempt \(none\)/m);
  });
  test('AB-rerun-attempt-1: an approved re-run is judged by its attempt 1, read with filter=all', async () => {
    const uploaded = await call({ under: UNDER, others: [rerun(2, BOTH, [['build', 'success'], ['sign', 'success'], ['upload', 'success'], ['verify', 'failure'], ...LATER(2)]), GOOD] });
    assert.equal(uploaded.code, 0, uploaded.text);
    assert.match(uploaded.text, new RegExp(`^A ${sha('c')} from run 254 `, 'm'), 'attempt 1 signed and uploaded: the re-run is <A>');
    assert.ok(uploaded.calls.some((a) => a[a.length - 1] === JOBS(254)), 'the jobs of every attempt are read');
    const signed = await call({ under: UNDER, others: [rerun(3, BOTH, [['build', 'success'], ['sign', 'success'], ['upload', 'failure'], ...LATER(2), ...LATER(3).slice(0, 2)])] });
    assert.equal(signed.code, 1, signed.text);
    assert.match(signed.text, /^NOT A FIRST PUBLISH: run 254 /m, 'attempt 1 signed: no first publish');
    const unsigned = await call({ under: UNDER, others: [rerun(2, BOTH, [['build', 'success'], ['sign', 'failure'], ['upload', 'skipped'], ...LATER(2)]), GOOD] });
    assert.equal(unsigned.code, 0, unsigned.text);
    assert.match(unsigned.text, /^skip run 254 .*job sign concluded failure/m);
    const under = await call({ under: { ...UNDER, run: { ...UNDER.run, run_attempt: 2 } }, others: [GOOD] });
    assert.equal(under.code, 0, `the run under review is not reviewed here (its own first step refuses a re-run)\n${under.text}`);
  });
  test('AB-rerun-unreadable: an approved re-run whose attempt 1 cannot be read is an ERROR, never a skip', async () => {
    const cases = [
      [rerun(undefined, BOTH, [['sign', 'success'], ['upload', 'success']]), /names no valid run_attempt \(none\)/],
      [rerun(0, BOTH, [['sign', 'success'], ['upload', 'success']]), /names no valid run_attempt \(0\)/],
      [rerun(2, BOTH, LATER(2)), /is attempt 2, and its jobs list holds no job of attempt 1/],
      [rerun(2, BOTH, [['build', 'success'], ['sign', 'success'], ['upload', 'success', 3], ...LATER(2)]), /a job names attempt 3, not one from 1 to 2/],
      [{ ...rerun(2, BOTH, []), jobs: [{ total_count: 1, jobs: [{ id: 1, name: 'sign', conclusion: 'success' }] }] }, /a job names attempt none, not one from 1 to 2/],
      [rerun(2, BOTH, [['build', 'success'], ['sign', 'failure'], ['upload', 'skipped'], ['sign', 'success', 2], ['upload', 'skipped', 2]]), /job sign of attempt 2 concluded success/],
      [rerun(2, BOTH, [['build', 'success'], ['sign', 'success'], ['upload', 'failure'], ['upload', 'success', 2]]), /job upload of attempt 2 concluded success/],
    ];
    const all = (id, wf) => {
      const r = (a, ap, list) => ({ run: { ...run(id, wf, sha('c'), '2026-12-05T10:00:00Z'), run_attempt: a }, approvals: ap, jobs: jobs(id, list) });
      const long = 'x'.repeat(400);
      return [
        r(long, BOTH, [['sign', 'success']]), r(2, BOTH, [['sign', 'success', long]]), r(2, BOTH, LATER(2)),
        r(2, BOTH, [['sign', 'success'], ['upload', 'failure'], ['upload', 'success', 2]]), r(2, [], [['sign', 'success'], ...LATER(2)]),
        r(1, BOTH, [['build', 'success']]),
      ];
    };
    // oneLine keeps 300 characters: every by-hand ERROR keeps the whole reading, in this tool's output and for the repair path
    // (repairbase prints `ERROR: ${oneLine(e.error)}` of what reviewRun throws), with a long run id and the longer workflow name.
    for (const x of all(99999999999, 'resign.yml')) {
      const r = await call({ under: UNDER, others: [x, GOOD] });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, BY_HAND_RE, `full reading in the output\n${r.text}`);
      const { env } = stubEnv(BIN, routes({ under: UNDER, others: [x] }), temps);
      const e = await reviewRun(x.run, REVIEWER, { env }).then(() => assert.fail('no ERROR'), (err) => err);
      assert.ok(e.error.length <= 300 && e.error.endsWith(`: ${BY_HAND}`), `repair path keeps the full reading: ${e.error}`);
    }
    for (const [x, re] of cases) {
      const r = await call({ under: UNDER, others: [x, GOOD] });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, new RegExp(`^ERROR: run 254 \\(publish\\.yml, created [^)]*\\)[: ].*${re.source}`, 'm'));
      assert.match(r.text, BY_HAND_RE, 'the by-hand reading in full');
      assert.doesNotMatch(r.text, /^A /m, 'no older run becomes <A> past it');
    }
  });
  test('AB-pagination-incomplete: a run list that did not complete fails closed', async () => {
    const r = await call({ under: UNDER, others: [GOOD], publishPages: [{ total_count: 150, workflow_runs: [UNDER.run, GOOD.run] }] });
    assert.equal(r.code, 1);
    assert.match(r.text, /^ERROR: .*the list is incomplete/m);
  });
  test('AB-api-error: an error on any request fails closed, never "first publish"', async () => {
    const extra = { [`GET ${R}/actions/runs/200/approvals`]: { stdout: '', stderr: 'gh: Server Error (HTTP 502)\n', exit: 1 } };
    const r = await call({ under: UNDER, others: [GOOD], extra });
    assert.equal(r.code, 1);
    assert.match(r.text, /^ERROR: .*approvals.*exited 1/m);
  });
  test('AB-reviewer-from-environment: only approvals by the environment\'s reviewer count, whoever it is', async () => {
    const other = { ...GOOD, approvals: [approval(777, ['index'])] };
    const r = await call({ under: UNDER, others: [other] });
    assert.equal(r.code, 3, r.text);
    const r2 = await call({ under: UNDER, others: [other], environment: { stdout: envDoc('index', { reviewers: [userReviewer(777)] }) } });
    assert.equal(r2.code, 0, r2.text);
    assert.match(r2.text, new RegExp(`^A ${A} from run 200 `, 'm'));
    assert.equal(r2.calls.filter((a) => a[a.length - 1] === `${R}/environments/index`).length, 1, 'the environment is read once');
  });
  test('AB-reviewer-unreadable: a failed environment read is an ERROR, never "first publish"', async () => {
    const r = await call({ under: UNDER, others: [], environment: { stdout: '', stderr: 'gh: Server Error (HTTP 502)\n', exit: 1 } });
    assert.equal(r.code, 1);
    assert.match(r.text, /^ERROR: .*environments\/index.*exited 1/m);
  });
  test('AB-reviewer-not-one: two reviewers, or none, is an ERROR', async () => {
    for (const reviewers of [[userReviewer(REVIEWER, WHO.login), userReviewer(777)], []]) {
      const r = await call({ under: UNDER, others: [GOOD], environment: { stdout: envDoc('index', { reviewers }) } });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /^ERROR: environment index: [02] required reviewers, expected exactly 1/m);
    }
  });
  test('AB-unknown-workflow: a run of another workflow is not reviewed here', async () => {
    const under = { ...UNDER, run: { ...UNDER.run, path: '.github/workflows/check.yml' } };
    const r = await call({ under, others: [GOOD] });
    assert.equal(r.code, 1);
    assert.match(r.text, /^ERROR: run 300 is a run of \.github\/workflows\/check\.yml/m);
  });
  test('AB-cli: exit codes and usage', () => {
    // The CLI checks <A> against the HEAD of the checkout it runs from: a copy of the tool in a trusted worktree at T.
    const t = toolRepo();
    const good = { ...GOOD, run: { ...GOOD.run, head_sha: t.head } };
    const { env } = stubEnv(BIN, routes({ under: UNDER, others: [good] }), temps);
    const cli = (args) => spawnSync(process.execPath, [t.tool, ...args], { encoding: 'utf8', env });
    const ok = cli(['--run', '300']);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /^A MATCHES TRUSTED HEAD$/m);
    assert.doesNotMatch(ok.stdout + ok.stderr, NAMES_REVIEWER);
    assert.doesNotMatch(ok.stdout + ok.stderr, NAMES_DISCORD);
    const exit = (spec, tool = t.tool) => spawnSync(process.execPath, [tool, '--run', '300'], { encoding: 'utf8', env: stubEnv(BIN, routes(spec), temps).env });
    assert.equal(exit({ under: UNDER, others: [good], compare: 'behind' }).status, 1, 'NO APPROVAL exits 1');
    const first = exit({ under: UNDER, others: [] });
    assert.equal(first.status, 3, 'FIRST PUBLISH exits 3');
    assert.match(first.stdout, new RegExp(`^TRUSTED HEAD ${t.head}$`, 'm'));
    const differs = exit({ under: UNDER, others: [GOOD] });
    assert.equal(differs.status, 1, differs.stdout + differs.stderr);
    assert.match(differs.stdout, new RegExp(`^NO APPROVAL: ${A} is not the trusted worktree's commit ${t.head}$`, 'm'));
    fs.writeFileSync(path.join(t.dir, 'README.md'), 'dirty\n');
    const dirty = exit({ under: UNDER, others: [good] });
    assert.equal(dirty.status, 1, dirty.stdout + dirty.stderr);
    assert.match(dirty.stdout, /^ERROR: trusted worktree .*not clean/m);
    fs.rmSync(path.join(t.dir, 'README.md'));
    for (const bad of ['x', '0', '01', '-5', '1.5']) assert.equal(cli(['--run', bad]).status, 2, bad);
    assert.equal(cli([]).status, 2);
    // --repo-dir names the checkout the RANGE line is read in (the reviewer is never read from a checkout): a folder, named.
    for (const bad of [[], [''], ['-x'], [path.join(os.tmpdir(), 'approved-base-no-such-folder')]]) {
      assert.equal(cli(['--run', '300', '--repo-dir', ...bad]).status, 2, `--repo-dir ${bad.join(' ')}`);
    }
  });
});

// T4: with --repo-dir, approved-base reads <A>...<B> with git in that checkout and prints one RANGE line: ENTRIES-ONLY (only
// entries/<id>.json and revoked.json, regular files), VENDOR <D> (those plus vendor/eve-cyno-host/ only, <D> the desktop commit of
// <B>'s MANIFEST.json), OWNER <names> (anything else) or REFUSED vendor+<tool> (vendor/ with one of the four tools RUNBOOK step 5
// names; NO APPROVAL, exit 1). A NOTE line names the changed entries that are not firstParty: true at <B>.
describe('approved-base: the RANGE line of <A>...<B>', () => {
  const entry = (id, firstParty) => `${JSON.stringify({ schema: 1, id, ...(firstParty === undefined ? {} : { firstParty }), versions: [{ version: '1.0.0' }] })}\n`;
  const D0 = sha('d');
  const D1 = sha('e');
  const vman = (d) => `${JSON.stringify({ schema: 1, desktop: { commit: d } })}\n`;
  const BASE_TREE = {
    'entries/.gitkeep': '',
    'entries/dev.example.intel.json': entry('dev.example.intel', true),
    'entries/dev.example.third.json': entry('dev.example.third'),
    'revoked.json': '[]\n',
    'tools/check.mjs': "console.log('CHECKS PASSED');\n",
    'tools/vendor-host.mjs': '// vendor-host\n',
    'tools/base-tree.mjs': '// base-tree\n',
    'tools/lib/basetree.mjs': '// basetree\n',
    'tools/lib/gitsafe.mjs': '// gitsafe\n',
    'package.json': '{"name":"index","type":"module"}\n',
    'package-lock.json': '{"lockfileVersion":3}\n',
    'vendor/eve-cyno-host/MANIFEST.json': vman(D0),
    'vendor/eve-cyno-host/host/dist/x.js': 'module.exports = 1;\n',
  };
  /** A repository with <A> (BASE_TREE) and <B> (<A> plus `files`, then `change(dir)`): { dir, a, b }. */
  function range(files, change = null) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-range-'));
    temps.push(dir);
    git(dir, 'init', '-q', '-b', 'main');
    write(dir, BASE_TREE);
    const a = commit(dir, 'A');
    write(dir, files);
    if (change) change(dir);
    return { dir, a, b: commit(dir, 'B') };
  }
  /** approved-base for a run under review at `b` whose <A> run is at `a`, reading the range in `dir`. */
  async function rcall({ dir, a, b }) {
    const under = { run: run(300, 'publish.yml', b, '2026-12-10T10:00:00Z'), ...PUBLISHED(300) };
    const good = { run: run(200, 'publish.yml', a, '2026-12-01T10:00:00Z'), ...PUBLISHED(200) };
    const extra = { [`GET ${R}/compare/${a}...${b}`]: { stdout: { status: a === b ? 'identical' : 'ahead' } } };
    const { env } = stubEnv(BIN, routes({ under, others: [good], extra }), temps);
    const r = await approvedBase({ runId: 300, env, repoDir: dir });
    const text = r.lines.join('\n');
    assert.doesNotMatch(text, NAMES_REVIEWER, 'the reviewer\'s login and id are never printed');
    noDiscord(text);
    return { ...r, text };
  }
  const READ_LINE = /^Read every change other than the entries\/<id>\.json files and revoked\.json/m;
  /** Exactly one RANGE line, the last line, equal to `want`; exit 0. */
  const verdict = (r, want) => {
    assert.equal(r.code, 0, r.text);
    assert.equal(r.lines.filter((l) => l.startsWith('RANGE')).length, 1, r.text);
    assert.equal(r.lines[r.lines.length - 1], want, r.text);
    assert.match(r.text, READ_LINE);
  };

  test('AB-range-tools: a tools file in range is OWNER', async () => {
    verdict(await rcall(range({ 'tools/check.mjs': "console.log('changed');\n" })), 'RANGE OWNER tools/check.mjs');
  });
  test('AB-range-lock: package-lock.json is OWNER', async () => {
    verdict(await rcall(range({ 'package-lock.json': '{"lockfileVersion":3,"x":1}\n' })), 'RANGE OWNER package-lock.json');
  });
  test('AB-range-gitattributes: entries/.gitattributes is OWNER, even beside entries', async () => {
    verdict(await rcall(range({ 'entries/.gitattributes': '*.json binary\n', 'entries/dev.example.new.json': entry('dev.example.new', true) })),
      'RANGE OWNER entries/.gitattributes');
  });
  test('AB-range-refused: vendor/ with any of the four tools is REFUSED and NO APPROVAL, exit 1', async () => {
    for (const tool of ['tools/lib/gitsafe.mjs', 'tools/vendor-host.mjs', 'tools/base-tree.mjs', 'tools/lib/basetree.mjs']) {
      const r = await rcall(range({ 'vendor/eve-cyno-host/host/dist/x.js': 'module.exports = 2;\n', [tool]: '// changed\n' }));
      assert.equal(r.code, 1, r.text);
      assert.equal(r.lines.filter((l) => l.startsWith('RANGE')).length, 1, r.text);
      assert.match(r.text, new RegExp(`^RANGE REFUSED vendor\\+${tool.replace(/[./]/g, '\\$&')}$`, 'm'));
      assert.match(r.lines[r.lines.length - 1], /^NO APPROVAL: /, r.text);
    }
    // Any vendor/ path counts, not only vendor/eve-cyno-host/; two tools are both named.
    const r = await rcall(range({ 'vendor/other/x': 'x\n', 'tools/lib/gitsafe.mjs': '// changed\n', 'tools/base-tree.mjs': '// changed\n' }));
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /^RANGE REFUSED vendor\+tools\/base-tree\.mjs\+tools\/lib\/gitsafe\.mjs$/m);
    // A vendor/ deletion counts too.
    const del = await rcall(range({ 'vendor/eve-cyno-host/host/dist/x.js': null, 'tools/vendor-host.mjs': '// changed\n' }));
    assert.equal(del.code, 1, del.text);
    assert.match(del.text, /^RANGE REFUSED vendor\+tools\/vendor-host\.mjs$/m);
  });
  test('AB-range-vendor: vendor/eve-cyno-host/ only is VENDOR <D> of <B>, also beside entries', async () => {
    verdict(await rcall(range({ 'vendor/eve-cyno-host/host/dist/x.js': 'module.exports = 2;\n', 'vendor/eve-cyno-host/MANIFEST.json': vman(D1) })),
      `RANGE VENDOR ${D1}`);
    verdict(await rcall(range({ 'vendor/eve-cyno-host/host/dist/y.js': '1;\n', 'entries/dev.example.new.json': entry('dev.example.new', true) })),
      `RANGE VENDOR ${D0}`);
    verdict(await rcall(range({ 'vendor/eve-cyno-host/host/dist/x.js': null })), `RANGE VENDOR ${D0}`);
  });
  test('AB-range-vendor-refusals: a vendor change outside the vendor scope is OWNER', async () => {
    verdict(await rcall(range({ 'vendor/other/x': 'x\n' })), 'RANGE OWNER vendor/other/x');
    verdict(await rcall(range({}, (d) => fs.chmodSync(path.join(d, 'vendor/eve-cyno-host/host/dist/x.js'), 0o755))),
      'RANGE OWNER vendor/eve-cyno-host/host/dist/x.js');
    verdict(await rcall(range({}, (d) => fs.symlinkSync('x.js', path.join(d, 'vendor/eve-cyno-host/host/dist/link.js')))),
      'RANGE OWNER vendor/eve-cyno-host/host/dist/link.js');
    verdict(await rcall(range({ 'vendor/eve-cyno-host/.gitattributes': '* binary\n' })), 'RANGE OWNER vendor/eve-cyno-host/.gitattributes');
    verdict(await rcall(range({ 'vendor/eve-cyno-host/host/dist/y.js': '1;\n', 'package.json': '{}\n' })),
      'RANGE OWNER package.json vendor/eve-cyno-host/host/dist/y.js');
  });
  test('AB-range-vendor-no-desktop: a vendor range whose <B> manifest names no desktop commit is an ERROR', async () => {
    for (const man of [null, '{not json\n', `${JSON.stringify({ schema: 1, desktop: { commit: 'main' } })}\n`, '{"schema":1}\n']) {
      const r = await rcall(range({ 'vendor/eve-cyno-host/host/dist/x.js': '2;\n', 'vendor/eve-cyno-host/MANIFEST.json': man }));
      assert.equal(r.code, 1, r.text);
      assert.match(r.lines[r.lines.length - 1], /^ERROR: .*MANIFEST\.json/, r.text);
      assert.doesNotMatch(r.text, /^RANGE/m);
    }
  });
  test('AB-range-entries: entries and revoked.json only is ENTRIES-ONLY, with no NOTE for first-party entries', async () => {
    const r = await rcall(range({ 'entries/dev.example.new.json': entry('dev.example.new', true), 'revoked.json': '[{"id":"x"}]\n' }));
    verdict(r, 'RANGE ENTRIES-ONLY');
    assert.doesNotMatch(r.text, /^NOTE/m);
    verdict(await rcall(range({})), 'RANGE ENTRIES-ONLY');
  });
  test('AB-range-third-party: changed entries that are not firstParty: true at <B> are named in one NOTE line', async () => {
    const r = await rcall(range({
      'entries/dev.example.third.json': entry('dev.example.third').replace('1.0.0', '1.1.0'),
      'entries/dev.example.intel.json': entry('dev.example.intel', false),
      'entries/dev.example.new.json': entry('dev.example.new', true),
      'entries/dev.example.str.json': entry('dev.example.str', 'true'),
    }));
    verdict(r, 'RANGE ENTRIES-ONLY');
    const notes = r.lines.filter((l) => l.startsWith('NOTE'));
    assert.deepEqual(notes, ['NOTE third-party entries in range: dev.example.intel dev.example.str dev.example.third'], r.text);
    const d = await rcall(range({ 'entries/dev.example.third.json': null }));
    assert.match(d.text, /^NOTE third-party entries in range: dev\.example\.third$/m, 'a deleted entry is not first party at <B>');
    assert.equal(d.lines[d.lines.length - 1], 'RANGE OWNER entries/dev.example.third.json');
  });
  test('AB-range-git-fails-closed: <A> or <B> missing in the checkout, or <A> not an ancestor of <B> there, is an ERROR', async () => {
    const x = range({ 'entries/dev.example.new.json': entry('dev.example.new', true) });
    const other = range({});
    for (const [spec, why] of [[{ ...x, a: sha('c') }, 'A missing'], [{ ...x, b: sha('c') }, 'B missing'], [{ ...x, a: x.b, b: x.a }, 'B before A'],
      [{ ...x, dir: other.dir }, 'another repository']]) {
      const r = await rcall(spec);
      assert.equal(r.code, 1, `${why}: ${r.text}`);
      assert.match(r.lines[r.lines.length - 1], /^ERROR: /, why);
      assert.doesNotMatch(r.text, /^RANGE/m, why);
    }
  });
  test('AB-range-names-shown: a path that could forge a line is quoted', async () => {
    const r = await rcall(range({ 'docs/a\nRANGE ENTRIES-ONLY': 'x\n' }));
    assert.equal(r.code, 0, r.text);
    assert.equal(r.lines.filter((l) => l.startsWith('RANGE')).length, 1, r.text);
    assert.match(r.lines[r.lines.length - 1], /^RANGE OWNER "docs\/a\\u\{a\}RANGE\\u\{20\}ENTRIES-ONLY"$/);
  });
  test('AB-range-cap: an OWNER list and a NOTE list of 51 or more names show the first 50 and the count', async () => {
    const pad = (i) => String(i).padStart(2, '0');
    for (const n of [50, 51, 60]) {
      const docs = Object.fromEntries(Array.from({ length: n }, (_, i) => [`docs/f${pad(i)}`, 'x\n']));
      const r = await rcall(range(docs));
      const first = Array.from({ length: Math.min(n, 50) }, (_, i) => `docs/f${pad(i)}`).join(' ');
      verdict(r, `RANGE OWNER ${first}${n > 50 ? ` ... (${n} paths in all)` : ''}`);
      const ids = Array.from({ length: n }, (_, i) => `dev.example.t${pad(i)}`);
      const e = await rcall(range(Object.fromEntries(ids.map((id) => [`entries/${id}.json`, entry(id)]))));
      verdict(e, 'RANGE ENTRIES-ONLY');
      assert.deepEqual(e.lines.filter((l) => l.startsWith('NOTE')),
        [`NOTE third-party entries in range: ${ids.slice(0, 50).join(' ')}${n > 50 ? ` ... (${n} entries in all)` : ''}`], e.text);
    }
  });
  test('AB-range-none: without --repo-dir (and without the trusted worktree) the output is the old one, line for line, Discord wording out', async () => {
    const r = await call({ under: UNDER, others: [GOOD] });
    assert.equal(r.code, 0, r.text);
    assert.deepEqual(r.lines, [
      `B ${B} from run 300 (publish.yml, created 2026-12-10T10:00:00Z)`,
      'reviewer: the only required reviewer of environment index, read now (login and id not printed)',
      'skip run 300 (publish.yml, created 2026-12-10T10:00:00Z): the run under review',
      `A ${A} from run 200 (publish.yml, created 2026-12-01T10:00:00Z): https://github.com/eve-cyno/plugins/actions/runs/200`,
      'Confirm on that run page that the index approval shown is your own and that its commit is A.',
      `compare ${A}...${B}: ahead`,
      `Read every change other than the entries/<id>.json files and revoked.json (anything else in entries/ too): https://github.com/eve-cyno/plugins/compare/${A}...${B}`,
    ]);
  });
  test('AB-range-cli: --repo-dir prints the RANGE line and REFUSED exits 1', () => {
    for (const [files, code, re] of [[{ 'tools/check.mjs': '// x\n' }, 0, /^RANGE OWNER tools\/check\.mjs$/m],
      [{ 'vendor/eve-cyno-host/zz.txt': '2;\n', 'tools/lib/gitsafe.mjs': '// x\n' }, 1, /^RANGE REFUSED vendor\+tools\/lib\/gitsafe\.mjs$/m]]) {
      // <A> is the commit of a copy of the tools; the trusted worktree is a second worktree of the same repository, at <A>, and the
      // tool runs from there; <B> is committed on main in the checkout named by --repo-dir.
      const t = toolRepo();
      const trusted = tempDir('ab-trusted-wt-');
      fs.rmdirSync(trusted);
      git(t.dir, 'worktree', 'add', '-q', '--detach', trusted, t.head);
      fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(trusted, 'node_modules'));
      write(t.dir, files);
      const x = { dir: t.dir, a: t.head, b: commit(t.dir, 'B') };
      const under = { run: run(300, 'publish.yml', x.b, '2026-12-10T10:00:00Z'), ...PUBLISHED(300) };
      const good = { run: run(200, 'publish.yml', x.a, '2026-12-01T10:00:00Z'), ...PUBLISHED(200) };
      const extra = { [`GET ${R}/compare/${x.a}...${x.b}`]: { stdout: { status: 'ahead' } } };
      const { env } = stubEnv(BIN, routes({ under, others: [good], extra }), temps);
      const out = spawnSync(process.execPath, [path.join(trusted, 'tools', 'approved-base.mjs'), '--run', '300', '--repo-dir', x.dir], { encoding: 'utf8', env });
      assert.equal(out.status, code, out.stdout + out.stderr);
      assert.match(out.stdout, re);
      assert.match(out.stdout, /^A MATCHES TRUSTED HEAD$/m);
      assert.doesNotMatch(out.stdout + out.stderr, NAMES_REVIEWER);
    }
  });
});

// T5: with a trusted worktree (the CLI passes the checkout it runs from), <A> must be that worktree's HEAD <T>, and the worktree must be
// clean and named at its top level; otherwise NO APPROVAL (A is not T) or ERROR (no request is made). FIRST PUBLISH prints T.
describe('approved-base: <A> against the trusted worktree HEAD', () => {
  async function tcall(spec, trustedDir) {
    const { env, log } = stubEnv(BIN, routes(spec), temps);
    const r = await approvedBase({ runId: 300, env, trustedDir });
    const text = r.lines.join('\n');
    assert.doesNotMatch(text, NAMES_REVIEWER, 'the reviewer\'s login and id are never printed');
    noDiscord(text);
    return { ...r, text, calls: log() };
  }
  const at = (head) => ({ ...GOOD, run: { ...GOOD.run, head_sha: head } });

  test('AB-trusted-match: <A> equal to the trusted HEAD prints A MATCHES TRUSTED HEAD after the A line', async () => {
    const t = repo();
    const r = await tcall({ under: UNDER, others: [at(t.head)] }, t.dir);
    assert.equal(r.code, 0, r.text);
    const i = r.lines.findIndex((l) => l.startsWith(`A ${t.head} from run 200 `));
    assert.ok(i >= 0, r.text);
    assert.equal(r.lines[i + 1], 'A MATCHES TRUSTED HEAD', r.text);
    assert.equal(r.lines[i + 2], 'Confirm on that run page that the index approval shown is your own and that its commit is A.', r.text);
    assert.match(r.text, new RegExp(`^compare ${t.head}\\.\\.\\.${B}: ahead$`, 'm'));
  });
  test('AB-trusted-differs: <A> other than the trusted HEAD is NO APPROVAL, exit 1, before the compare request', async () => {
    const t = repo();
    const r = await tcall({ under: UNDER, others: [GOOD] }, t.dir);
    assert.equal(r.code, 1, r.text);
    assert.equal(r.lines[r.lines.length - 1], `NO APPROVAL: ${A} is not the trusted worktree's commit ${t.head}`, r.text);
    assert.doesNotMatch(r.text, /A MATCHES TRUSTED HEAD/);
    assert.ok(!r.calls.some((a) => /\/compare\//.test(a[a.length - 1])), 'no compare request');
  });
  test('AB-trusted-dirty: a modified, staged or untracked file in the trusted worktree is an ERROR, before any request', async () => {
    for (const [why, dirty] of [
      ['modified', (d) => fs.writeFileSync(path.join(d, 'README.md'), 'changed\n')],
      ['staged', (d) => { fs.writeFileSync(path.join(d, 'README.md'), 'changed\n'); git(d, 'add', 'README.md'); }],
      ['untracked', (d) => fs.writeFileSync(path.join(d, 'new.txt'), 'x\n')],
      ['untracked in a folder', (d) => { fs.mkdirSync(path.join(d, 'sub')); fs.writeFileSync(path.join(d, 'sub', 'new.txt'), 'x\n'); }],
      ['deleted', (d) => fs.rmSync(path.join(d, 'README.md'))],
    ]) {
      const t = repo();
      dirty(t.dir);
      const r = await tcall({ under: UNDER, others: [at(t.head)] }, t.dir);
      assert.equal(r.code, 1, `${why}: ${r.text}`);
      assert.match(r.lines[r.lines.length - 1], /^ERROR: trusted worktree .*not clean/, why);
      assert.doesNotMatch(r.text, /^A /m, why);
      assert.deepEqual(r.calls, [], `${why}: no request`);
    }
  });
  // git status is blind to a tracked file whose index entry says assume-unchanged or skip-worktree: git ls-files -v shows them.
  for (const [bit, flag] of [['assume-unchanged', '--assume-unchanged'], ['skip-worktree', '--skip-worktree']]) {
    test(`AB-trusted-${bit}: a tracked file edited under ${bit} is an ERROR, before any request`, async () => {
      const t = repo();
      git(t.dir, 'update-index', flag, 'README.md');
      fs.writeFileSync(path.join(t.dir, 'README.md'), 'changed\n');
      assert.equal(git(t.dir, 'status', '--porcelain'), '', 'git status alone sees nothing');
      const r = await tcall({ under: UNDER, others: [at(t.head)] }, t.dir);
      assert.equal(r.code, 1, r.text);
      assert.match(r.lines[r.lines.length - 1], /^ERROR: trusted worktree .*1 tracked file marked assume-unchanged or skip-worktree/, r.text);
      assert.deepEqual(r.calls, [], 'no request');
    });
  }
  test('AB-trusted-not-toplevel: a subfolder of a repository, a folder outside any repository, or a repository with no commit is an ERROR', async () => {
    const t = repo({ 'README.md': 'x\n', 'sub/f.txt': 'y\n' });
    const empty = tempDir('ab-empty-');
    git(empty, 'init', '-q', '-b', 'main');
    for (const [why, dir] of [['subfolder', path.join(t.dir, 'sub')], ['no repository', tempDir('ab-none-')], ['no commit', empty],
      ['missing', path.join(os.tmpdir(), 'approved-base-no-such-trusted')]]) {
      const r = await tcall({ under: UNDER, others: [at(t.head)] }, dir);
      assert.equal(r.code, 1, `${why}: ${r.text}`);
      assert.match(r.lines[r.lines.length - 1], /^ERROR: trusted worktree /, why);
      assert.deepEqual(r.calls, [], `${why}: no request`);
    }
  });
  test('AB-trusted-first-publish: FIRST PUBLISH prints TRUSTED HEAD <T> before it', async () => {
    const t = repo();
    const r = await tcall({ under: UNDER, others: [] }, t.dir);
    assert.equal(r.code, 3, r.text);
    const i = r.lines.indexOf(`TRUSTED HEAD ${t.head}`);
    const f = r.lines.findIndex((l) => l.startsWith('FIRST PUBLISH: '));
    assert.ok(i >= 0 && f > i, r.text);
  });
});

// AB-rollout-*: the one-time rollout bootstrap (docs/RUNBOOK.md, "Once: the rollout of the plugins flow"). After rollout step 3 the
// trusted worktree's HEAD <T> is the merge <M> the owner read in full, while <A>, the last production run, is an older commit run
// with the old workflows (job upload needs job sign). <T> is no ancestor of <A>, so the recovery refuses every run; --rollout <T>
// goes on from <T> only while no ledger exists, <A> is a strict ancestor of <T>, the flag names <T> exactly, <B> descends from <T>
// and <A>'s own workflow at <A> has the old shape. The range is read from <T>: <T>...<B>.
describe('approved-base: the rollout bootstrap (--rollout <T>)', () => {
  const NEW_PUBLISH = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'publish.yml'), 'utf8');
  const NEW_RESIGN = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'resign.yml'), 'utf8');
  /** The workflow as it was before the plugins flow: job upload needs job sign (773d0d3). */
  const oldShape = (text, from, to) => {
    const out = text.replace(`\n  upload:\n    needs: ${from}\n`, `\n  upload:\n    needs: ${to}\n`);
    assert.notEqual(out, text, 'the upload job\'s needs line was found');
    return out;
  };
  const OLD_PUBLISH = oldShape(NEW_PUBLISH, 'build', '[build, sign, sign-test]');
  const OLD_RESIGN = oldShape(NEW_RESIGN, 'head', '[head, sign]');
  const OLD = { '.github/workflows/publish.yml': OLD_PUBLISH, '.github/workflows/resign.yml': OLD_RESIGN };
  const NEW = { '.github/workflows/publish.yml': NEW_PUBLISH, '.github/workflows/resign.yml': NEW_RESIGN };

  /**
   * A repository with <R> (the root), <A> (old workflows, or `atA`), <T> (the merge of the plugins flow: the new workflows, a merge of
   * a side branch) and <B> (one change after <T>), plus the trusted worktree, a clone detached at <T>: { dir, trusted, a, t, b, r }.
   * `aSide`: <A> on a branch from <R> that <T> does not hold. `bSide`: <B> on a branch from <A> that does not hold <T>.
   */
  function rolloutRepo({ atA = OLD, aSide = false, bSide = false } = {}) {
    const dir = tempDir('ab-rollout-');
    git(dir, 'init', '-q', '-b', 'main');
    write(dir, { ...OLD, 'README.md': 'root\n' });
    const r = commit(dir, 'R');
    if (aSide) git(dir, 'checkout', '-q', '-b', 'aside');
    write(dir, { ...atA, 'README.md': 'a\n' });
    const a = commit(dir, 'A');
    if (aSide) git(dir, 'checkout', '-q', 'main');
    git(dir, 'checkout', '-q', '-b', 'flow');
    write(dir, { ...NEW, 'tools/x.mjs': 'flow\n' });
    commit(dir, 'flow');
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'merge', '-q', '--no-ff', '-m', 'M', 'flow');
    const t = git(dir, 'rev-parse', 'HEAD');
    if (bSide) git(dir, 'checkout', '-q', '-b', 'bside', a);
    write(dir, { 'README.md': 'b\n' });
    const b = commit(dir, 'B');
    git(dir, 'checkout', '-q', 'main');
    const trusted = path.join(tempDir('ab-rollout-trusted-'), 'trusted');
    git(dir, 'clone', '-q', dir, trusted);
    git(trusted, 'checkout', '-q', '--detach', t);
    return { dir, trusted, a, t, b, r };
  }
  const noLedger = () => path.join(tempDir('ab-rollout-ledger-'), 'plugins-verified.tsv');
  /** approved-base for the run under review at <B> whose <A> run (`wf`) is at <A>, from the trusted worktree at <T>. */
  async function rcall(x, { rollout = x.t, ledger = noLedger(), ownerAgreed = null, wf = 'publish.yml', trustedDir = x.trusted, repoDir = x.dir } = {}) {
    const under = { run: run(300, 'publish.yml', x.b, '2026-12-10T10:00:00Z'), ...PUBLISHED(300) };
    const good = { run: run(200, wf, x.a, '2026-12-01T10:00:00Z'), ...PUBLISHED(200) };
    const extra = { [`GET ${R}/compare/${x.a}...${x.b}`]: { stdout: { status: x.a === x.b ? 'identical' : 'ahead' } } };
    const { env, log } = stubEnv(BIN, routes({ under, others: [good], extra }), temps);
    const snap = () => (ledger === null || !fs.existsSync(ledger) ? null : fs.statSync(ledger).isDirectory() ? fs.readdirSync(ledger) : fs.readFileSync(ledger, 'utf8'));
    const before = snap();
    const r = await approvedBase({ runId: 300, env, repoDir, trustedDir, ledger, ownerAgreed, rollout });
    const text = r.lines.join('\n');
    assert.doesNotMatch(text, NAMES_REVIEWER, 'the reviewer\'s login and id are never printed');
    noDiscord(text);
    assert.deepEqual(snap(), before, 'the bootstrap never writes the ledger');
    assert.doesNotMatch(text, /^verify-run /m, 'the bootstrap runs no verify-run');
    return { ...r, text, calls: log(), ledger };
  }
  const refused = (r, re) => {
    assert.equal(r.code, 1, r.text);
    assert.match(r.lines.at(-1), /^(NO APPROVAL|ERROR): /, r.text);
    assert.match(r.lines.at(-1), re, r.text);
    assert.doesNotMatch(r.text, /^ROLLOUT |^RANGE /m, r.text);
  };
  const passes = (r, x, wf = 'publish.yml') => {
    assert.equal(r.code, 0, r.text);
    const i = r.lines.findIndex((l) => l.startsWith(`A ${x.a} from run 200 (${wf}, `));
    assert.ok(i >= 0, r.text);
    assert.match(r.lines[i], /: https:\/\/github\.com\/eve-cyno\/plugins\/actions\/runs\/200$/, '<A>\'s run page');
    assert.equal(r.lines[i + 1], `ROLLOUT ${x.a} ${x.t}`, r.text);
    assert.equal(r.lines[i + 2], `NO LEDGER ${r.ledger}: checked, no file there`, 'the ROLLOUT output names the ledger path it checked');
    assert.ok(r.lines.includes(`T ${x.t} is the merge the owner read in full ("read in full ${x.t}")`), r.text);
    assert.doesNotMatch(r.text, /no run and no ledger line name it/, 'a claim the tool does not check is never printed');
    assert.ok(r.lines.includes(`compare ${x.a}...${x.b}: ahead`), 'compare <A>...<B> still applies');
    assert.ok(r.lines.includes(`Read every change other than the entries/<id>.json files and revoked.json (anything else in entries/ too): https://${'github.com'}/eve-cyno/plugins/compare/${x.t}...${x.b}`), r.text);
    assert.equal(r.lines.at(-1), 'RANGE OWNER README.md', 'the range <T>...<B> is read in the checkout');
    assert.doesNotMatch(r.text, /A MATCHES TRUSTED HEAD|A UNVERIFIED|A FAILED|LIVE FLOOR/);
  };

  test('AB-rollout-pass: no ledger, old-shape <A> strictly before <T>, --rollout <T>, <B> after <T>: goes on with <T>...<B>', async () => {
    const x = rolloutRepo();
    passes(await rcall(x), x);
  });
  test('AB-rollout-pass-identical: <B> == <T> counts as descending from <T>', async () => {
    const x = rolloutRepo();
    const r = await rcall({ ...x, b: x.t });
    assert.equal(r.code, 0, r.text);
    assert.ok(r.lines.includes(`ROLLOUT ${x.a} ${x.t}`), r.text);
    assert.equal(r.lines.at(-1), 'RANGE ENTRIES-ONLY', r.text);
  });
  test('AB-rollout-pass-resign: an <A> of resign.yml is read in resign.yml at <A>, the same test', async () => {
    const x = rolloutRepo();
    passes(await rcall(x, { wf: 'resign.yml' }), x, 'resign.yml');
    const y = rolloutRepo({ atA: { ...OLD, '.github/workflows/resign.yml': NEW_RESIGN } });
    refused(await rcall(y, { wf: 'resign.yml' }), /job upload of resign\.yml at .* \(the new workflow shape\).*gone for good/);
    passes(await rcall(y), y, 'publish.yml');
  });
  test('AB-rollout-ledger: refused once a ledger exists, whatever it holds', async () => {
    const x = rolloutRepo();
    for (const text of ['', 'garbage\n', `VERIFIED\trun\t1\tcommit\t${x.t}\tgenerated\t2026-12-01T00:00:00Z\thead-sha256\t${'e'.repeat(64)}\n`]) {
      const ledger = noLedger();
      fs.mkdirSync(path.dirname(ledger), { recursive: true });
      fs.writeFileSync(ledger, text);
      refused(await rcall(x, { ledger }), /^NO APPROVAL: --rollout: the ledger .* exists: the rollout bootstrap is gone for good/);
    }
    const asDir = noLedger();
    fs.mkdirSync(asDir, { recursive: true });
    refused(await rcall(x, { ledger: asDir }), /exists: the rollout bootstrap is gone for good/);
    refused(await rcall(x, { ledger: null }), /^ERROR: --rollout: no ledger is named/);
  });
  test('AB-rollout-new-shape: refused when <A>\'s workflow at <A> has the new shape, the ledger absent', async () => {
    const x = rolloutRepo({ atA: NEW });
    refused(await rcall(x), new RegExp(`^NO APPROVAL: --rollout: job upload of publish\\.yml at ${x.a} does not need job sign \\(the new workflow shape\\): .*gone for good`));
  });
  test('AB-rollout-unreadable-shape: a workflow at <A> that is missing, outside the YAML subset or without the jobs is refused', async () => {
    const pub = '.github/workflows/publish.yml';
    for (const [why, atA, re] of [
      ['missing', { [pub]: null }, /^ERROR: --rollout: .*publish\.yml.*not in the tree/],
      ['not yaml', { [pub]: 'jobs:\n\tupload: x\n' }, /^ERROR: --rollout: .*publish\.yml.*cannot be read: line 2: a tab/],
      ['no upload', { [pub]: 'jobs:\n  sign:\n    runs-on: x\n' }, /^ERROR: --rollout: .*no job upload/],
      ['no sign', { [pub]: 'jobs:\n  upload:\n    needs: [build, sign]\n' }, /^ERROR: --rollout: .*no job sign/],
      ['needs a mapping', { [pub]: 'jobs:\n  sign:\n    runs-on: x\n  upload:\n    needs:\n      a: b\n' }, /^ERROR: --rollout: .*needs that is not a job name or a list of them/],
      ['no jobs', { [pub]: 'name: x\n' }, /^ERROR: --rollout: .*no jobs/],
    ]) {
      const x = rolloutRepo({ atA: { ...OLD, ...atA } });
      refused(await rcall(x), re);
      assert.ok(why);
    }
  });
  test('AB-rollout-wrong-t: --rollout that is not the trusted HEAD <T> exactly is refused', async () => {
    const x = rolloutRepo();
    for (const wrong of ['f'.repeat(40), x.a, x.b, x.r]) {
      refused(await rcall(x, { rollout: wrong }), new RegExp(`^NO APPROVAL: --rollout ${wrong} is not the trusted HEAD ${x.t}`));
    }
  });
  test('AB-rollout-b-not-after-t: refused when <B> does not descend from <T>', async () => {
    const x = rolloutRepo({ bSide: true });
    refused(await rcall(x), new RegExp(`^NO APPROVAL: --rollout: <B> ${x.b} does not descend from the trusted HEAD ${x.t}`));
  });
  test('AB-rollout-a-not-before-t: refused when <T> is not a descendant of <A>', async () => {
    const x = rolloutRepo({ aSide: true });
    refused(await rcall(x), new RegExp(`^NO APPROVAL: --rollout: <A> ${x.a} is not an ancestor of the trusted HEAD ${x.t}`));
  });
  test('AB-rollout-a-is-t: a flag given when <A> is the trusted HEAD is refused (the bootstrap does not apply)', async () => {
    const x = rolloutRepo();
    const r = await rcall({ ...x, a: x.t });
    refused(r, /^NO APPROVAL: --rollout: <A> .* is the trusted worktree's commit, so the rollout bootstrap does not apply/);
    assert.doesNotMatch(r.text, /A MATCHES TRUSTED HEAD/);
  });
  test('AB-rollout-no-flag: without the flag, today\'s "no recovery" line', async () => {
    const x = rolloutRepo();
    const r = await rcall(x, { rollout: null });
    assert.equal(r.code, 1, r.text);
    assert.equal(r.lines.at(-1), `NO APPROVAL: ${x.a} is not the trusted worktree's commit ${x.t}, and ${x.t} is not an ancestor of it: no recovery`);
  });
  test('AB-rollout-owner-agreed: the flag does not combine with --owner-agreed, before any request', async () => {
    const x = rolloutRepo();
    const r = await rcall(x, { ownerAgreed: x.a });
    refused(r, /^NO APPROVAL: --rollout does not combine with --owner-agreed/);
    assert.deepEqual(r.calls, [], 'no request');
  });
  test('AB-rollout-needs-checkouts: the flag without --repo-dir or without a trusted worktree is refused', async () => {
    const x = rolloutRepo();
    refused(await rcall(x, { repoDir: null }), /^NO APPROVAL: --rollout needs --repo-dir and the trusted worktree/);
    refused(await rcall(x, { trustedDir: null }), /^NO APPROVAL: --rollout needs --repo-dir and the trusted worktree/);
  });
  test('AB-rollout-no-a: the flag on a first publish is refused (no <A>, the bootstrap does not apply)', async () => {
    const x = rolloutRepo();
    const under = { run: run(300, 'publish.yml', x.b, '2026-12-10T10:00:00Z'), ...PUBLISHED(300) };
    const { env } = stubEnv(BIN, routes({ under, others: [] }), temps);
    const r = await approvedBase({ runId: 300, env, repoDir: x.dir, trustedDir: x.trusted, ledger: noLedger(), rollout: x.t });
    assert.equal(r.code, 1, r.lines.join('\n'));
    assert.match(r.lines.at(-1), /^NO APPROVAL: --rollout: no <A> was found, so the rollout bootstrap does not apply/);
  });
  test('AB-rollout-shape-real: the real workflows read as old at 773d0d3 and new in this checkout', (t) => {
    const shown = (wf) => spawnSync('git', ['-C', ROOT, 'show', `773d0d3:.github/workflows/${wf}`], { encoding: 'utf8' });
    for (const wf of ['publish.yml', 'resign.yml']) {
      assert.equal(uploadShape(fs.readFileSync(path.join(ROOT, '.github', 'workflows', wf), 'utf8')).shape, 'new', wf);
      const old = shown(wf);
      if (old.status !== 0) { t.skip('773d0d3 is not in this clone'); return; }
      assert.equal(uploadShape(old.stdout).shape, 'old', wf);
    }
  });
  test('AB-rollout-cli: --rollout takes 40 lower-case hex and does not combine with --owner-agreed (usage, exit 2)', () => {
    const t = toolRepo();
    const cli = (args) => spawnSync(process.execPath, [t.tool, '--run', '300', ...args], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
    for (const bad of [[], [''], ['abc'], ['A'.repeat(40)], ['a'.repeat(41)]]) assert.equal(cli(['--rollout', ...bad]).status, 2, `--rollout ${bad.join(' ')}`);
    const both = cli(['--rollout', 'a'.repeat(40), '--owner-agreed', 'a'.repeat(40)]);
    assert.equal(both.status, 2, both.stdout + both.stderr);
    assert.match(both.stderr, /--rollout does not combine with --owner-agreed/);
    const noRepo = cli(['--rollout', 'a'.repeat(40)]);
    assert.equal(noRepo.status, 1, noRepo.stdout + noRepo.stderr);
    assert.equal(noRepo.stdout.trim(), 'NO APPROVAL: --rollout needs --repo-dir and the trusted worktree', 'the flag reaches the tool');
  });
});
