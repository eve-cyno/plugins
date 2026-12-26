// VR-*: tools/verify-run.mjs (plan T6, brief item 4): after a production run, the run, the live index and the trusted worktree's
// next commit are checked, one line goes to the verified-run ledger (ruling R11) and the worktree-move commands are printed, never run.
// GitHub is the stub gh (ghstub.mjs); the live index is a bucket file served over 127.0.0.1 (awsstub.mjs), signed with throwaway keys
// made in this run; the repository, the trusted worktrees and the ledger are temp folders. No network but 127.0.0.1.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { after, before, describe, test } from 'node:test';
import { UPLOAD_STEPS, certFailure, verifyRun } from '../verify-run.mjs';
import { approvedBase } from '../approved-base.mjs';
import { indexKeys, pacer, sha256 } from '../lib/indexbuild.mjs';
import { throwawaySigner } from '../lib/throwaway.mjs';
import { REVIEWER, envDoc, makeGhStub, stubEnv } from './ghstub.mjs';
import { object, serveBucket, writeBucket } from './awsstub.mjs';
import { ROOT, cacheArchive, cleanup, manifest, pluginEntry, pluginZip, run, sha, tempDir, themeEntry, themeZip, version, writeTree } from './trees.mjs';

const require = createRequire(import.meta.url);
const I = require(path.join(ROOT, 'vendor', 'eve-cyno-host', 'host', 'dist', 'market', 'indexformat.js'));
const temps = [];
const R = 'repos/eve-cyno/plugins';
const IMMUTABLE = 'public, max-age=31536000, immutable';
const NAMES_REVIEWER = new RegExp(`${REVIEWER.login}|${REVIEWER.id}`, 'i');
const GIT_ENV = {
  ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};
const git = (dir, ...a) => {
  const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

const A100 = pluginZip(manifest({ version: '1.0.0' }));
const A110 = pluginZip(manifest({ version: '1.1.0' }));
const A120 = pluginZip(manifest({ version: '1.2.0' }));
const DUSK = themeZip();
const GONE = { id: 'dev.example.gone', versions: '*', reason: 'Withdrawn by its author.', date: '2026-01-01' };
const V100 = version('1.0.0', A100), V110 = version('1.1.0', A110), V120 = version('1.2.0', A120);
const VDUSK = version('2.0.0', DUSK, {}, 'theme');
/** <T>, the trusted worktree's commit: one plugin version. */
const T_TREE = { entries: [pluginEntry([V100])], revoked: [GONE], files: { 'package-lock.json': '{}\n' } };
/** <B>, the run's commit: two versions and a theme added, and package-lock.json changed. */
const B_TREE = { entries: [pluginEntry([V110, V100]), themeEntry([VDUSK])], revoked: [GONE], files: { 'package-lock.json': '{"lockfileVersion":3}\n' } };

let W, P, server, current = null, onLive = null, onRequest = null, signer, PUB, BIN;
let repo, TREV, BREV, SREV, CREV, trustedT, trustedS, trustedB;
const live = {}; // name -> { objects, generated, headSha }

async function publish(name, tree) {
  const dir = path.join(W, `out-${name}`);
  const r = await run('tools/build-index.mjs', ['build', '--prefix', P, '--tree', writeTree(path.join(W, `tree-${name}`), tree), '--out', dir, '--archive-cache', path.join(W, 'cache')]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const head = fs.readFileSync(path.join(dir, 'index.json'));
  const generated = JSON.parse(head).generated;
  fs.writeFileSync(path.join(dir, 'index.json.minisig'), signer.sign(head, I.indexComment(generated)));
  const objects = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const f = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(f);
      else objects[`v1/${f}`] = object(fs.readFileSync(path.join(dir, f)), 'application/octet-stream', f.startsWith('index.json') ? 'no-cache' : IMMUTABLE);
    }
  };
  walk('');
  live[name] = { objects, generated, headSha: sha256(head) };
}
function serve(objects, edge = {}) {
  current = path.join(tempDir('vr-bucket'), 'bucket.json');
  writeBucket(current, { objects, edge });
}
function trustedAt(rev) {
  const dir = path.join(tempDir('vr-trusted'), 'trusted');
  spawnSync('git', ['clone', '-q', repo, dir], { env: GIT_ENV });
  git(dir, 'checkout', '-q', '--detach', rev);
  return dir;
}

before(async () => {
  W = tempDir('verify-run');
  BIN = makeGhStub(temps);
  for (const a of [A100, A110, A120, DUSK]) cacheArchive(path.join(W, 'cache'), a);
  // onLive runs once, at the first request to the live side of a case (a newer run that shows up only after the live head is read);
  // onRequest runs before every request of a case.
  server = await serveBucket(() => { onRequest?.(); const f = onLive; onLive = null; f?.(); return current; });
  P = `http://127.0.0.1:${server.port}/v1/`;
  signer = throwawaySigner();
  PUB = path.join(W, 'index.pub');
  fs.writeFileSync(PUB, signer.pubText);
  assert.ok(indexKeys([PUB]).keys);

  repo = path.join(W, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeTree(repo, T_TREE);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'T');
  TREV = git(repo, 'rev-parse', 'HEAD');
  writeTree(repo, B_TREE);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'B');
  BREV = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'side', TREV);
  fs.writeFileSync(path.join(repo, 'side.txt'), 'side\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'S');
  SREV = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  trustedT = trustedAt(TREV);
  trustedS = trustedAt(SREV);
  trustedB = trustedAt(BREV);
  // <C>: the commit of a later run under review (approved-base's recovery), one empty commit after <B> on main.
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'C');
  CREV = git(repo, 'rev-parse', 'HEAD');

  await publish('B', B_TREE);
  await publish('MISS', { ...B_TREE, entries: [pluginEntry([V100]), themeEntry([VDUSK])] });
  await publish('EXTRA', { ...B_TREE, entries: [pluginEntry([V120, V110, V100]), themeEntry([VDUSK])] });
  await publish('NOREV', { ...B_TREE, revoked: [] });
  await new Promise((r) => setTimeout(r, 5));
  await publish('B2', B_TREE);
  assert.notEqual(live.B2.generated, live.B.generated);
});
after(() => { server?.close(); cleanup(); for (const t of temps) fs.rmSync(t, { recursive: true, force: true }); });

const RUN_ID = 4242;
/** The run under review as GET .../actions/runs/<id> and the runs lists answer it. */
const theRun = (o = {}) => ({
  id: RUN_ID, name: 'publish', path: '.github/workflows/publish.yml', head_branch: 'main', head_sha: BREV, event: 'workflow_dispatch',
  status: 'completed', conclusion: 'success', run_attempt: 1, created_at: '2026-12-07T10:00:00Z', run_started_at: '2020-01-01T00:00:00Z',
  html_url: `https://github.com/eve-cyno/plugins/actions/runs/${RUN_ID}`,
  head_repository: { id: 901, node_id: 'R_plugins', name: 'plugins', full_name: 'eve-cyno/plugins' }, ...o,
});
const approval = (envs) => ({
  environments: envs.map((name, i) => ({ id: i + 1, node_id: `EN_${name}`, name })), state: 'approved', comment: '',
  user: { login: REVIEWER.login, id: REVIEWER.id, type: 'User' },
});
// A job as GitHub lists it: one not concluded is waiting with no step run; one concluded (not skipped) ran its first step. The fourth
// element of a tuple overrides fields (a job in progress, a job that concluded without running a step).
const RAN = [{ name: 'Set up job', number: 1, status: 'completed', conclusion: 'success' }];
// The step of job upload that writes to the mirror (verify-run's UPLOAD_STEPS): read-only, a later upload counts as started only once
// that step ran. GitHub lists its own "Set up job" step for every job that reached a runner, so that step is no sign of an upload.
const PUBLISH_UPLOAD = 'Upload to the mirror (create-only archives and catalog, then compare-and-swap of the signature and the head)';
const RESIGN_UPLOAD = 'Upload the signature and the head (compare-and-swap on the live ETags)';
const step = (name, number, status, conclusion = null) => ({ name, number, status, conclusion });
/** The steps of a resign upload job: set up, check out, then its upload step with `status` and `conclusion`. */
const uploadSteps = (status, conclusion = null) => [...RAN, step("Check out the run's commit", 2, 'completed', 'success'), step(RESIGN_UPLOAD, 3, status, conclusion)];
const jobs = (runId, list) => [{ total_count: list.length, jobs: list.map(([name, conclusion, attempt = 1, over = {}], i) => ({
  id: runId * 10 + i, run_id: runId, name, status: conclusion === null ? 'waiting' : 'completed', conclusion, run_attempt: attempt,
  steps: conclusion === null || conclusion === 'skipped' ? [] : RAN, ...over,
})) }];
const GOOD_JOBS = [['build', 'success'], ['sign', 'success'], ['sign-test', 'skipped'], ['upload', 'success'], ['verify', 'success']];
const JOBS = (id) => `GET ${R}/actions/runs/${id}/jobs?filter=all&per_page=100`;
const page = (list) => [{ total_count: list.length, workflow_runs: list }];

/** The routes of one case: the run under review, its approvals and jobs, and `newer` runs ({ run, jobs }) listed beside it. */
function routes({ run = theRun(), approvals = [approval(['index']), approval(['mirror'])], jobList = GOOD_JOBS, newer = [], listed = true, deleted = false } = {}) {
  const older = theRun({ id: 4100, head_sha: TREV, created_at: '2026-12-01T10:00:00Z' });
  const all = [...(listed ? [run] : []), older, ...newer.map((n) => n.run)];
  const r = {
    [`GET ${R}/actions/runs/${run.id}`]: deleted ? { stderr: 'gh: Not Found (HTTP 404)\n', exit: 1 } : { stdout: run },
    [`GET ${R}/environments/index`]: { stdout: envDoc('index') },
    [`GET ${R}/environments/mirror`]: { stdout: envDoc('mirror') },
    [`GET ${R}/actions/runs/${run.id}/approvals`]: { stdout: approvals },
    [JOBS(run.id)]: { stdout: jobs(run.id, jobList) },
    [`GET ${R}/actions/workflows/publish.yml/runs?per_page=100`]: { stdout: page(all.filter((x) => x.path.endsWith('publish.yml'))) },
    [`GET ${R}/actions/workflows/resign.yml/runs?per_page=100`]: { stdout: page(all.filter((x) => x.path.endsWith('resign.yml'))) },
  };
  for (const n of newer) r[JOBS(n.run.id)] = { stdout: jobs(n.run.id, n.jobs) };
  return r;
}

const ledgerLine = (generated, runId = 4100) => ['VERIFIED', 'run', runId, 'commit', TREV, 'generated', generated, 'head-sha256', 'e'.repeat(64)].join('\t');
const oldLine = () => ledgerLine('2026-01-01T00:00:00.000Z');
function ledgerWith(text) {
  const f = path.join(tempDir('vr-ledger'), 'plugins-verified.tsv');
  if (text !== null) fs.writeFileSync(f, text);
  return f;
}

/** One verifyRun; every refusal leaves the ledger as it was. */
async function verify({ spec = {}, objects = live.B.objects, trusted = trustedT, ledger = ledgerWith(`${oldLine()}\n`), first = false, keyFiles = [PUB], now, later = null, hook = null, edge = {}, repoDir = repo } = {}) {
  serve(objects, edge);
  const before = fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : null;
  const { env, log } = stubEnv(BIN, routes(spec), temps);
  // `later`: the spec the routes take once the live side is first read (a run created while the tool reads the live index).
  if (later) onLive = () => fs.writeFileSync(env.STUB_ROUTES, JSON.stringify(routes({ ...spec, ...later })));
  onRequest = hook;
  const r = await verifyRun({ runId: spec.run?.id ?? RUN_ID, env, repoDir, trustedDir: trusted, ledger, first, prefix: P, keyFiles, now, pace: pacer(1000, 10) });
  onLive = null;
  onRequest = null;
  const text = r.lines.join('\n');
  assert.doesNotMatch(text, NAMES_REVIEWER, "the reviewer's login and id are never printed");
  if (r.code !== 0) assert.equal(fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : null, before, 'a refusal writes no ledger line');
  return { ...r, text, ledger, calls: log() };
}
const fails = (r, re) => {
  assert.equal(r.code, 1, r.text);
  assert.match(r.lines.at(-1), /^FAIL: /, r.text);
  assert.match(r.lines.at(-1), re, r.text);
  assert.doesNotMatch(r.text, /^VERIFIED /m);
};
const errs = (r, re) => {
  assert.equal(r.code, 1, r.text);
  assert.match(r.lines.at(-1), /^ERROR: /, r.text);
  assert.match(r.lines.at(-1), re, r.text);
  assert.doesNotMatch(r.text, /^VERIFIED /m);
};
const corrupt = (fn, zip = A110) => {
  const o = structuredClone(live.B.objects);
  const k = `v1/archives/${sha(zip)}.zip`;
  assert.ok(o[k], 'the bucket holds the archive');
  o[k] = object(fn(zip), 'application/zip', IMMUTABLE);
  return o;
};
const resignRun = (o = {}) => theRun({ path: '.github/workflows/resign.yml', name: 'resign', event: 'schedule', ...o });
const newerRun = (jobList) => ({ run: resignRun({ id: 4300, created_at: '2026-12-08T06:00:00Z' }), jobs: jobList });

describe('verify-run', () => {
  test('VR-pass: one ledger line, the VERIFIED line, the move commands with <B>, npm ci for a changed lock; nothing run', async () => {
    const at = server.requests.length;
    const r = await verify();
    assert.equal(r.code, 0, r.text);
    const want = `VERIFIED run ${RUN_ID} commit ${BREV} generated ${live.B.generated} head-sha256 ${live.B.headSha}`;
    assert.ok(r.lines.includes(want), r.text);
    const lines = fs.readFileSync(r.ledger, 'utf8').split('\n');
    assert.deepEqual(lines, [oldLine(), want.split(' ').join('\t'), ''], 'exactly one line appended, tab-separated');
    assert.ok(r.lines.includes(`git -C ${trustedT} checkout -q --detach ${BREV}`), r.text);
    assert.ok(r.lines.includes(`(cd ${trustedT} && npm ci --ignore-scripts)`), r.text);
    assert.ok(r.lines.some((l) => l.startsWith(`git -C ${trustedT} rev-parse HEAD`) && l.includes(BREV)), r.text);
    assert.ok(r.lines.includes(`git -C ${trustedT} status --porcelain`), r.text);
    assert.equal(git(trustedT, 'rev-parse', 'HEAD'), TREV, 'the tool moves nothing');
    const fetched = server.requests.slice(at).map((q) => q.url).filter((u) => u.includes('/archives/') && u.endsWith('.zip'));
    assert.deepEqual(fetched.sort(), [A100, A110, DUSK].map((a) => `/v1/archives/${sha(a)}.zip`).sort(), 'every archive of the live catalog, each once (verify-live)');
    assert.ok(r.lines.some((l) => l.startsWith('verify-live: LIVE VERIFIED ')), r.text);
    assert.ok(!r.calls.some((c) => c.some((a) => /artifacts/.test(a))), 'no run artifact is read');
  });

  test('VR-first: --first creates a missing ledger; at <T> = <B> every archive is still fetched and no npm ci line', async () => {
    const ledger = path.join(tempDir('vr-first'), 'state', 'eve-cyno', 'plugins-verified.tsv');
    const at = server.requests.length;
    const r = await verify({ ledger, first: true, trusted: trustedB });
    assert.equal(r.code, 0, r.text);
    assert.equal(fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).length, 1);
    assert.ok(!r.text.includes('npm ci'), r.text);
    assert.equal(server.requests.slice(at).filter((q) => q.url.endsWith('.zip')).length, 3, r.text);
  });

  test('VR-ledger: a missing ledger without --first, and --first with a ledger, are refused', async () => {
    const missing = await verify({ ledger: ledgerWith(null) });
    assert.equal(missing.code, 1);
    assert.match(missing.lines.at(-1), /--first/);
    const both = await verify({ first: true });
    assert.equal(both.code, 1);
    assert.match(both.lines.at(-1), /--first/);
  });

  test('VR-other-workflow: a run of another workflow', async () => fails(await verify({ spec: { run: theRun({ path: '.github/workflows/check.yml', name: 'check' }) } }), /publish\.yml or resign\.yml/));
  test('VR-attempt-2: a re-run', async () => fails(await verify({ spec: { run: theRun({ run_attempt: 2 }) } }), /attempt 2/));
  test('VR-no-approval: no approval of index by the reviewer', async () => fails(await verify({ spec: { approvals: [] } }), /no approval of index/));
  test('VR-no-mirror-approval: index approved, mirror not', async () => fails(await verify({ spec: { approvals: [approval(['index'])] } }), /mirror/));
  test('VR-upload-skipped: upload of attempt 1 skipped', async () => fails(await verify({ spec: { jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'upload' ? 'skipped' : c]) } }), /upload concluded skipped/));
  test('VR-newer-upload: a run created later has an upload that was not skipped', async () => {
    const newer = { run: theRun({ id: 4300, path: '.github/workflows/resign.yml', name: 'resign', event: 'schedule', created_at: '2026-12-08T06:00:00Z' }), jobs: [['check', 'success'], ['sign', 'success'], ['upload', 'failure']] };
    const r = await verify({ spec: { newer: [newer] } });
    fails(r, /run 4300/);
    assert.match(r.lines.at(-1), /target test/, 'the FAIL names a test-target run as a possible cause');
    assert.match(r.lines.at(-1), /next production run/, 'and what to do then');
  });
  test('VR-newer-in-progress: a later run whose upload has not concluded (null) is a refusal', async () => {
    const r = await verify({ spec: { newer: [newerRun([['check', 'success'], ['sign', 'success'], ['upload', null]])] } });
    fails(r, /run 4300.*not concluded/);
  });
  test('VR-newer-after-read: a later run with an upload that shows up only after the live head was read', async () => {
    const r = await verify({ later: { newer: [newerRun([['check', 'success'], ['sign', 'success'], ['upload', 'success']])] } });
    fails(r, /run 4300/);
  });
  test('VR-not-listed: the run is not among the listed runs (the later-runs check cannot be shown whole)', async () => errs(await verify({ spec: { listed: false } }), /not among the listed runs/));
  test('VR-created-at: a run whose created_at is not an ISO time', async () => errs(await verify({ spec: { run: theRun({ created_at: 'yesterday' }) } }), /created_at/));
  test('VR-deleted: a run that answers 404', async () => errs(await verify({ spec: { deleted: true } }), /404/));
  test('VR-verify-job: job verify of attempt 1 did not succeed', async () => fails(await verify({ spec: { jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? 'failure' : c]) } }), /job verify concluded failure/));
  test('VR-resign-pass: a passing run of resign.yml', async () => {
    const r = await verify({ spec: { run: resignRun(), jobList: [['check', 'success'], ['head', 'success'], ['sign', 'success'], ['upload', 'success'], ['verify', 'success']] } });
    assert.equal(r.code, 0, r.text);
    assert.ok(r.lines.some((l) => l.startsWith(`VERIFIED run ${RUN_ID} commit ${BREV} `)), r.text);
  });
  test('VR-both-envs: one approval naming index and mirror', async () => {
    const r = await verify({ spec: { approvals: [approval(['index', 'mirror'])] } });
    assert.equal(r.code, 0, r.text);
  });
  test('VR-old-archive: an archive already in <T> served with another byte (every live archive is checked, not only the added ones)', async () => fails(await verify({ objects: corrupt((b) => Buffer.concat([b.subarray(0, b.length - 1), Buffer.from([b.at(-1) ^ 1])]), A100) }), /verify-live/));
  test('VR-head-changed: verify-live reads another (valid) head than readLive did', async () => {
    let n = 0;
    const r = await verify({ hook: () => { if (++n === 4) serve(live.B2.objects); } });
    fails(r, /another head/);
  });
  test('VR-live-cache: verify-live refuses a head not served no-cache, though readLive accepts it', async () => {
    const o = structuredClone(live.B.objects);
    o['v1/index.json'] = { ...o['v1/index.json'], cacheControl: 'public, max-age=600' };
    fails(await verify({ objects: o }), /verify-live/);
  });
  test('VR-newer-skipped: a later run whose upload was skipped is no refusal', async () => {
    const newer = { run: theRun({ id: 4300, path: '.github/workflows/resign.yml', name: 'resign', event: 'schedule', created_at: '2026-12-08T06:00:00Z' }), jobs: [['check', 'success'], ['sign', 'skipped'], ['upload', 'skipped']] };
    const r = await verify({ spec: { newer: [newer] } });
    assert.equal(r.code, 0, r.text);
  });
  test('VR-bad-signature: the live head does not verify with the keys', async () => fails(await verify({ keyFiles: [(() => { const f = path.join(tempDir('vr-key'), 'o.pub'); fs.writeFileSync(f, throwawaySigner().pubText); return f; })()] }), /does not verify/));
  test('VR-before-start: generated before the run started', async () => fails(await verify({ spec: { run: theRun({ run_started_at: '2099-01-01T00:00:00Z' }) } }), /before the run started/));
  test('VR-ahead: generated too far ahead of now', async () => fails(await verify({ now: () => Date.parse(live.B.generated) - 600_000 }), /ahead/));
  test('VR-catalog-missing: the live catalog lacks a version of <B>', async () => fails(await verify({ objects: live.MISS.objects }), /versions differ/));
  test('VR-catalog-extra: the live catalog has a version <B> lacks', async () => fails(await verify({ objects: live.EXTRA.objects }), /versions differ/));
  test('VR-revocation-missing: a revocation of revoked.json is not live', async () => fails(await verify({ objects: live.NOREV.objects }), /revocation on main only/));
  test('VR-archive-size: an added archive served shorter', async () => fails(await verify({ objects: corrupt((b) => b.subarray(0, b.length - 1)) }), /verify-live/));
  test('VR-archive-sha: an added archive served with another byte', async () => fails(await verify({ objects: corrupt((b) => Buffer.concat([b.subarray(0, b.length - 1), Buffer.from([b.at(-1) ^ 1])])) }), /verify-live/));
  test('VR-live-unreadable: verify-live cannot read an archive now (503, 429): ERROR, not FAIL; a 404 is a FAIL', async () => {
    const k = `v1/archives/${sha(A110)}.zip`;
    for (const status of [503, 429]) {
      errs(await verify({ edge: { [k]: { status } } }), new RegExp(`^ERROR: verify-live could not read the live index now \\(FAIL unreadable .*HTTP ${status}\\); run again later$`));
    }
    fails(await verify({ edge: { [k]: { status: 404 } } }), /^FAIL: verify-live exited 1: FAIL read .*HTTP 404$/);
  });
  test('VR-not-ancestor: the trusted HEAD is not an ancestor of <B>', async () => fails(await verify({ trusted: trustedS }), /not an ancestor/));
  test('VR-replay: the ledger already holds a head as new as the live one', async () => fails(await verify({ ledger: ledgerWith(`${oldLine()}\n${ledgerLine(live.B.generated)}\n`) }), /replay/));

  test('VR-usage: the CLI exits 2 on bad arguments', async () => {
    assert.equal((await run('tools/verify-run.mjs', [])).code, 2);
    assert.equal((await run('tools/verify-run.mjs', ['--run', 'x', '--repo-dir', W, '--ledger', path.join(W, 'l.tsv')])).code, 2);
    assert.equal((await run('tools/verify-run.mjs', ['--run', '1', '--repo-dir', W, '--ledger', path.join(W, 'l.tsv'), '--prefix', P])).code, 2);
  });
});

// AB-recover-*: approved-base with a trusted worktree at <T> while <A>, the newest approved run that signed and uploaded, is a later
// commit: verify-run runs read-only for <A> and its reason decides. Option 1 (an API or live index that cannot be read, a run cancelled
// after its upload, a newer upload) goes on with the range <T>...<C> (A UNVERIFIED); any other FAIL stops unless --owner-agreed names
// <A> (A FAILED); a verify-run that would pass is refused (run it and move the worktree first); a <T> that is not an ancestor of <A> is
// refused always. <A> is run 4242 at <B>, the run under review is run 4400 at <C>, <T>'s run is 4100 (the ledger's newest line).
const U_ID = 4400;
const underRun = () => theRun({ id: U_ID, head_sha: CREV, status: 'waiting', conclusion: null, created_at: '2026-12-09T10:00:00Z' });
const UNDER_JOBS = [['build', 'success'], ['sign', null], ['sign-test', 'skipped'], ['upload', null], ['verify', null]];
const PUBLISH_LIST = `GET ${R}/actions/workflows/publish.yml/runs?per_page=100`;
const RESIGN_LIST = `GET ${R}/actions/workflows/resign.yml/runs?per_page=100`;
function abRoutes(spec) {
  const r = routes(spec);
  const older = theRun({ id: 4100, head_sha: TREV, created_at: '2026-12-01T10:00:00Z' });
  const all = [underRun(), spec.run ?? theRun(), older, ...(spec.newer ?? []).map((n) => n.run)];
  r[PUBLISH_LIST] = { stdout: page(all.filter((x) => x.path.endsWith('publish.yml'))) };
  r[RESIGN_LIST] = { stdout: page(all.filter((x) => x.path.endsWith('resign.yml'))) };
  r[`GET ${R}/actions/runs/${U_ID}`] = { stdout: underRun() };
  r[`GET ${R}/actions/runs/${U_ID}/approvals`] = { stdout: [] };
  r[JOBS(U_ID)] = { stdout: jobs(U_ID, UNDER_JOBS) };
  r[`GET ${R}/actions/runs/4100`] = { stdout: older };
  r[`GET ${R}/compare/${BREV}...${CREV}`] = { stdout: { status: 'ahead' } };
  for (const n of spec.newer ?? []) r[`GET ${R}/actions/runs/${n.run.id}/approvals`] = { stdout: [] };
  return r;
}
async function ab({ spec = {}, objects = live.B.objects, trusted = trustedT, ledger = ledgerWith(`${oldLine()}\n`), ownerAgreed = null, keyFiles = [PUB], edge = {}, patch = null, hook = null, prefix = P } = {}) {
  serve(objects, edge);
  const before = fs.readFileSync(ledger, 'utf8');
  const head = git(trusted, 'rev-parse', 'HEAD');
  const rs = abRoutes(spec);
  patch?.(rs);
  const { env, log } = stubEnv(BIN, rs, temps);
  onRequest = hook;
  let r;
  try {
    r = await approvedBase({ runId: U_ID, env, repoDir: repo, trustedDir: trusted, ledger, ownerAgreed, verify: { prefix, keyFiles, pace: pacer(1000, 10), retryMs: 0 } });
  } finally { onRequest = null; }
  const text = r.lines.join('\n');
  assert.doesNotMatch(text, NAMES_REVIEWER, "the reviewer's login and id are never printed");
  assert.equal(fs.readFileSync(ledger, 'utf8'), before, 'the read-only verify-run writes no ledger line');
  assert.equal(git(trusted, 'rev-parse', 'HEAD'), head, 'nothing moves');
  assert.doesNotMatch(text, /^VERIFIED /m);
  return { ...r, text, calls: log() };
}
/** The floor step 3 checks the live head against (RUNBOOK): after <T>'s ledger line and at or after <A>'s run_started_at. */
const FLOOR = 'LIVE FLOOR the live generated must be after 2026-01-01T00:00:00.000Z (the ledger\'s line of <T>) and at or after 2020-01-01T00:00:00Z (<A>\'s run_started_at)';
const RANGE_T = () => `Read every change other than the entries/<id>.json files and revoked.json (anything else in entries/ too): https://github.com/eve-cyno/plugins/compare/${TREV}...${CREV}`;
/** Option 1 or an owner-agreed stop: exit 0, `mark` <A>, the verdict, <T>'s run page, compare <A>...<C> still checked, range <T>...<C>. */
const goesOn = (r, mark, verdict) => {
  assert.equal(r.code, 0, r.text);
  assert.ok(r.lines.includes(`${mark} ${BREV}`), r.text);
  const v = r.lines.findIndex((l) => l.startsWith('verify-run '));
  assert.ok(v > r.lines.indexOf(`${mark} ${BREV}`), r.text);
  assert.match(r.lines[v], verdict, r.text);
  assert.ok(r.lines.includes(`T ${TREV} from run 4100 (publish.yml, created 2026-12-01T10:00:00Z): https://github.com/eve-cyno/plugins/actions/runs/4100`), r.text);
  assert.ok(r.lines.includes(FLOOR), r.text);
  assert.ok(r.lines.includes(`compare ${BREV}...${CREV}: ahead`), r.text);
  assert.ok(r.lines.includes(RANGE_T()), r.text);
  assert.ok(!r.text.includes(`compare/${BREV}...${CREV}`), r.text);
  assert.match(r.lines.at(-1), /^RANGE OWNER .*package-lock\.json/, 'the wider range feeds rangeOf');
  assert.doesNotMatch(r.text, /A MATCHES TRUSTED HEAD/);
};
/** A stop: exit 1, the verdict printed, then NO APPROVAL naming the owner's phrase; no range. */
const stops = (r, verdict) => {
  assert.equal(r.code, 1, r.text);
  assert.match(r.lines.at(-2), /^verify-run (FAIL|ERROR): /, r.text);
  assert.match(r.lines.at(-2), verdict, r.text);
  assert.match(r.lines.at(-1), new RegExp(`^NO APPROVAL: .*stop; the owner decides, and only his yes, in his own words, lets --owner-agreed ${BREV} go on`), r.text);
  assert.doesNotMatch(r.text, /A UNVERIFIED|A FAILED|^RANGE |^compare /m);
};
const MIRROR_503 = (rs) => { rs[`GET ${R}/environments/mirror`] = { stderr: 'gh: Service Unavailable (HTTP 503)\n', exit: 1 }; };
const otherKey = () => { const f = path.join(tempDir('vr-key'), 'o.pub'); fs.writeFileSync(f, throwawaySigner().pubText); return f; };

describe('approved-base recovery (verify-run read-only for <A>)', () => {
  test('AB-recover-a-api: the API cannot be read (503): A UNVERIFIED, range <T>...<C>', async () => {
    goesOn(await ab({ patch: MIRROR_503 }), 'A UNVERIFIED', /^verify-run ERROR: .*environments\/mirror.*503/);
  });
  test('AB-recover-a-live: the live index cannot be read now (an archive answers 503): A UNVERIFIED', async () => {
    goesOn(await ab({ edge: { [`v1/archives/${sha(A110)}.zip`]: { status: 503 } } }), 'A UNVERIFIED', /^verify-run ERROR: verify-live could not read the live index now/);
  });
  test('AB-recover-b-cancelled: the run was cancelled after its upload: A UNVERIFIED', async () => {
    const spec = { run: theRun({ conclusion: 'cancelled' }), jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? 'cancelled' : c]) };
    goesOn(await ab({ spec }), 'A UNVERIFIED', /^verify-run FAIL: .*job verify concluded cancelled/);
  });
  test('AB-recover-a-head: the live head cannot be read now (index.json answers 503): A UNVERIFIED', async () => {
    goesOn(await ab({ edge: { 'v1/index.json': { status: 503 } } }), 'A UNVERIFIED', /^verify-run ERROR: the live index cannot be read now/);
  });
  test('AB-recover-b-cancelled-checks: a run cancelled after its upload still stops on any other check (its catalog, a red verify)', async () => {
    const cancelledJobs = (verify) => GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? verify : c]);
    stops(await ab({ spec: { run: theRun({ conclusion: 'cancelled' }), jobList: cancelledJobs('cancelled') }, objects: live.MISS.objects }), /live catalog is not/);
    stops(await ab({ spec: { run: theRun({ conclusion: 'cancelled' }), jobList: cancelledJobs('failure') } }), /job verify concluded failure/);
  });
  test('AB-recover-c-newer: a newer run uploaded before verify-run (its upload step ran): A UNVERIFIED', async () => {
    const spec = { newer: [newerRun([['check', 'success'], ['sign', 'success'], ['upload', 'failure', 1, { steps: uploadSteps('completed', 'failure') }]])] };
    goesOn(await ab({ spec }), 'A UNVERIFIED', /^verify-run FAIL: run 4300 .*is later and has an upload not skipped/);
  });
  test('AB-recover-stop-newer-setup: a newer upload that failed before its upload step stops, and the owner decides (no wait)', async () => {
    const failedIn = (steps) => ({ newer: [newerRun([['check', 'success'], ['sign', 'success'], ['upload', 'failure', 1, { steps }]])] });
    const setup = [step('Set up job', 1, 'completed', 'failure'), step("Check out the run's commit", 2, 'completed', 'skipped'), step(RESIGN_UPLOAD, 3, 'completed', 'skipped')];
    const checkout = [...RAN, step("Check out the run's commit", 2, 'completed', 'failure'), step(RESIGN_UPLOAD, 3, 'completed', 'skipped')];
    const unlisted = [...RAN, step('Set up Node', 3, 'completed', 'failure')];
    for (const steps of [setup, checkout, unlisted]) {
      const r = await ab({ spec: failedIn(steps) });
      stops(r, new RegExp(`run 4300 .*its upload never started \\(status completed, conclusion failure\\).*the owner decides \\(his yes to going on from ${BREV}\\)`));
      assert.doesNotMatch(r.lines.at(-2), /wait/, r.text);
    }
    goesOn(await ab({ spec: failedIn(setup), ownerAgreed: BREV }), 'A FAILED', /its upload never started/);
  });
  test('VR-upload-steps: UPLOAD_STEPS names the upload step of job upload in publish.yml and resign.yml, its last step', () => {
    assert.deepEqual([...UPLOAD_STEPS].sort(), [PUBLISH_UPLOAD, RESIGN_UPLOAD].sort());
    for (const [file, name] of [['publish.yml', PUBLISH_UPLOAD], ['resign.yml', RESIGN_UPLOAD]]) {
      const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
      const job = text.slice(text.indexOf('\n  upload:\n')).split(/\n {2}[a-z-]+:\n/)[1] ?? text.slice(text.indexOf('\n  upload:\n'));
      const names = [...job.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1]);
      assert.equal(names.at(-1), name, file);
      assert.deepEqual(names.filter((n) => UPLOAD_STEPS.has(n)), [name], file);
    }
  });
  test('AB-recover-stop-verify-job: a red verify job on a completed run stops', async () => {
    const spec = { run: theRun({ conclusion: 'failure' }), jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? 'failure' : c]) };
    stops(await ab({ spec }), /job verify concluded failure/);
  });
  test('AB-recover-stop-cancelled-running: verify cancelled on a run that is not cancelled stops', async () => {
    stops(await ab({ spec: { jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? 'cancelled' : c]) } }), /job verify concluded cancelled/);
  });
  test('AB-recover-stop-catalog: a live catalog that is not <A>\'s stops', async () => stops(await ab({ objects: live.MISS.objects }), /live catalog is not/));
  test('AB-recover-stop-live-head: a live head that does not verify with the pinned key stops, with its reason', async () => {
    stops(await ab({ keyFiles: [otherKey()] }), /the live index does not verify/);
  });
  test('AB-recover-stop-not-the-runs: a live head older than the run stops', async () => {
    stops(await ab({ spec: { run: theRun({ run_started_at: '2099-01-01T00:00:00Z' }) } }), /it is not this run's/);
  });
  test('AB-recover-stop-mirror: no mirror approval stops', async () => stops(await ab({ spec: { approvals: [approval(['index'])] } }), /mirror/));
  test('AB-recover-stop-replay: a replayed head stops', async () => {
    stops(await ab({ ledger: ledgerWith(`${oldLine()}\n${ledgerLine(live.B.generated)}\n`) }), /replay/);
  });
  test('AB-recover-agreed: --owner-agreed <A> on a stop: A FAILED, range <T>...<C>', async () => {
    const spec = { run: theRun({ conclusion: 'failure' }), jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? 'failure' : c]) };
    goesOn(await ab({ spec, ownerAgreed: BREV }), 'A FAILED', /^verify-run FAIL: .*job verify concluded failure/);
    goesOn(await ab({ objects: live.MISS.objects, ownerAgreed: BREV }), 'A FAILED', /^verify-run FAIL: the live catalog is not/);
  });
  test('AB-recover-wrong-sha: --owner-agreed that is not the current <A> is refused before verify-run', async () => {
    for (const wrong of ['f'.repeat(40), TREV, CREV]) {
      const r = await ab({ ownerAgreed: wrong, spec: { run: theRun({ conclusion: 'failure' }), jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? 'failure' : c]) } });
      assert.equal(r.code, 1, r.text);
      assert.equal(r.lines.at(-1), `NO APPROVAL: --owner-agreed ${wrong} is not <A> ${BREV}: it names the current <A> exactly, for that run's approval only`);
      assert.doesNotMatch(r.text, /^verify-run /m);
    }
  });
  test('AB-recover-agreed-no-op: --owner-agreed on an option-1 case changes nothing', async () => {
    const without = await ab({ patch: MIRROR_503 });
    const withFlag = await ab({ patch: MIRROR_503, ownerAgreed: BREV });
    assert.equal(withFlag.code, without.code);
    assert.deepEqual(withFlag.lines, without.lines);
    assert.ok(withFlag.lines.includes(`A UNVERIFIED ${BREV}`), withFlag.text);
  });
  test('AB-recover-not-ancestor: a trusted HEAD that is not an ancestor of <A> is refused, with and without the flag', async () => {
    for (const ownerAgreed of [null, BREV]) {
      const r = await ab({ trusted: trustedS, ownerAgreed, patch: MIRROR_503 });
      assert.equal(r.code, 1, r.text);
      assert.equal(r.lines.at(-1), `NO APPROVAL: ${BREV} is not the trusted worktree's commit ${SREV}, and ${SREV} is not an ancestor of it: no recovery`);
      assert.doesNotMatch(r.text, /^verify-run /m);
    }
  });
  test('AB-recover-pass: verify-run would pass for <A>: refused, run it and move the trusted worktree first', async () => {
    for (const ownerAgreed of [null, BREV]) {
      const r = await ab({ ownerAgreed });
      assert.equal(r.code, 1, r.text);
      assert.match(r.lines.at(-1), new RegExp(`^NO APPROVAL: verify-run would pass for run ${RUN_ID} .*: run tools/verify-run\\.mjs for it and move the trusted worktree to ${BREV} first`), r.text);
      assert.doesNotMatch(r.text, /A UNVERIFIED|A FAILED/);
    }
  });
  test('AB-recover-no-t-run: <T>\'s run cannot be identified (the ledger\'s newest line names another commit): refused', async () => {
    const line = ['VERIFIED', 'run', 4100, 'commit', SREV, 'generated', '2026-01-01T00:00:00.000Z', 'head-sha256', 'e'.repeat(64)].join('\t');
    const r = await ab({ patch: MIRROR_503, ledger: ledgerWith(`${line}\n`) });
    assert.equal(r.code, 1, r.text);
    assert.match(r.lines.at(-1), new RegExp(`^NO APPROVAL: the run of the trusted HEAD ${TREV} cannot be identified: `), r.text);
    const other = await ab({ patch: (rs) => { MIRROR_503(rs); rs[`GET ${R}/actions/runs/4100`] = { stdout: theRun({ id: 4100, head_sha: SREV }) }; } });
    assert.equal(other.code, 1, other.text);
    assert.match(other.lines.at(-1), /cannot be identified: .*its commit is/, other.text);
  });
  test('AB-recover-stop-newer-waiting: a newer run whose upload has not started stops (wait for that run), whatever the live side shows', async () => {
    const waiting = (upload) => ({ newer: [newerRun([['check', 'success'], ['sign', 'success'], upload])] });
    for (const objects of [live.MISS.objects, live.B.objects]) {
      stops(await ab({ spec: waiting(['upload', null]), objects }), /run 4300 .*upload has not started.*wait for that run/);
    }
    stops(await ab({ spec: waiting(['upload', null, 1, { status: 'queued' }]) }), /upload has not started.*wait for that run/);
    // In progress with only its set-up steps run (its upload step still queued): not started yet, a wait.
    stops(await ab({ spec: waiting(['upload', null, 1, { status: 'in_progress', steps: uploadSteps('queued') }]) }), /upload has not started \(status in_progress, .*wait for that run/);
    // Completed without its upload step: no wait (it will not start), the owner decides.
    for (const [conclusion, steps] of [['failure', []], ['cancelled', [step('Set up job', 1, 'completed', 'skipped')]]]) {
      const r = await ab({ spec: waiting(['upload', conclusion, 1, { steps }]) });
      stops(r, new RegExp(`its upload never started \\(status completed, conclusion ${conclusion}\\).*the owner decides`));
      assert.doesNotMatch(r.lines.at(-2), /wait/, r.text);
    }
    // A job of the later run that cannot be read may be an upload that started: no wait, the owner decides.
    const unread = (rs) => { rs[JOBS(4300)] = { stdout: [{ total_count: 3, jobs: [...jobs(4300, [['check', 'success'], ['sign', 'success']])[0].jobs, 'garbage'] }] }; };
    const r = await ab({ spec: waiting(['upload', 'success', 1, { steps: uploadSteps('completed', 'success') }]), patch: unread });
    stops(r, /run 4300 .*one of its jobs cannot be read, so its upload may have started: stop; the owner decides \(his yes to going on from /);
  });
  test('AB-recover-c-newer-running: a newer run whose upload is in progress: A UNVERIFIED', async () => {
    const spec = { newer: [newerRun([['check', 'success'], ['sign', 'success'], ['upload', null, 1, { status: 'in_progress', steps: uploadSteps('in_progress') }]])] };
    goesOn(await ab({ spec }), 'A UNVERIFIED', /^verify-run FAIL: run 4300 .*is later and has an upload/);
  });
  test('AB-recover-api-transient: a 429, a rate-limit 403 or a list read short (N of M) is unreadable: A UNVERIFIED', async () => {
    for (const stderr of ['gh: Too Many Requests (HTTP 429)\n', 'gh: API rate limit exceeded for installation. (HTTP 403)\n']) {
      goesOn(await ab({ patch: (rs) => { rs[`GET ${R}/environments/mirror`] = { stderr, exit: 1 }; } }), 'A UNVERIFIED', /^verify-run ERROR: .*environments\/mirror/);
    }
    const short = (rs) => { rs[JOBS(U_ID)] = { stdout: [{ total_count: 9, jobs: jobs(U_ID, UNDER_JOBS)[0].jobs }] }; };
    goesOn(await ab({ patch: short }), 'A UNVERIFIED', /^verify-run ERROR: .*5 of 9 items read/);
  });
  test('AB-recover-stop-api: a 404, a 403 that is no rate limit, an answer that is not JSON or a page of another shape stops', async () => {
    const mirror = (route) => (rs) => { rs[`GET ${R}/environments/mirror`] = route; };
    stops(await ab({ patch: mirror({ stderr: 'gh: Not Found (HTTP 404)\n', exit: 1 }) }), /environments\/mirror.*HTTP 404/);
    stops(await ab({ patch: mirror({ stderr: 'gh: Resource not accessible by integration (HTTP 403)\n', exit: 1 }) }), /HTTP 403/);
    stops(await ab({ patch: mirror({ stderr: 'gh: connection refused\n', exit: 1 }) }), /connection refused/);
    stops(await ab({ patch: mirror({ stdout: 'not json' }) }), /not one JSON value/);
    stops(await ab({ patch: (rs) => { rs[JOBS(U_ID)] = { stdout: [{ total_count: 1 }] }; } }), /a page is not/);
  });
  test('AB-recover-stop-live-status: a live index that answers 403 (the head or an archive) stops', async () => {
    stops(await ab({ edge: { 'v1/index.json': { status: 403 } } }), /the live index cannot be read now.*403/);
    stops(await ab({ edge: { [`v1/archives/${sha(A110)}.zip`]: { status: 403 } } }), /verify-live could not read the live index now.*HTTP 403/);
  });
  test('AB-recover-retry: an unreadable verdict is read once more before A UNVERIFIED', async () => {
    const r = await ab({ patch: MIRROR_503 });
    assert.equal(r.calls.filter((c) => c.at(-1) === `${R}/environments/mirror`).length, 2, r.text);
    let n = 0;
    const again = await ab({ edge: { 'v1/index.json': { status: 503 } }, hook: () => { if (++n === 2) serve(live.B.objects); } });
    assert.equal(again.code, 1, again.text);
    assert.match(again.lines.at(-1), /^NO APPROVAL: verify-run would pass/, again.text);
  });
  test('AB-recover-local: a local error stops, and --owner-agreed does not go past it', async () => {
    for (const ownerAgreed of [null, BREV]) {
      const r = await ab({ ledger: ledgerWith('garbage\n'), ownerAgreed });
      assert.equal(r.code, 1, r.text);
      assert.match(r.lines.at(-2), /^verify-run ERROR: ledger .*not a VERIFIED line/, r.text);
      assert.match(r.lines.at(-1), /^NO APPROVAL: .*local error.*--owner-agreed does not go past/, r.text);
      assert.doesNotMatch(r.text, /A UNVERIFIED|A FAILED|^RANGE /m);
    }
  });
  test('AB-recover-stop-running: <A>\'s run still running, or cancelled before its verify job is listed: wait for the run', async () => {
    const running = { run: theRun({ status: 'in_progress', conclusion: null }), jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? null : c]) };
    stops(await ab({ spec: running }), /job verify concluded nothing yet: wait for the run to end/);
    const early = { run: theRun({ conclusion: 'cancelled' }), jobList: GOOD_JOBS.filter(([n]) => n !== 'verify') };
    stops(await ab({ spec: early }), /0 jobs named verify: wait for the run to end/);
  });
  test('VR-newer-not-started: verify-run itself (not read-only) keeps refusing a later upload not concluded', async () => {
    fails(await verify({ spec: { newer: [newerRun([['check', 'success'], ['sign', 'success'], ['upload', 'failure', 1, { steps: [] }]])] } }), /run 4300 .*upload not skipped \(failure\)/);
  });
  test('VR-cancelled: verify-run itself still fails a run cancelled after its upload', async () => {
    fails(await verify({ spec: { run: theRun({ conclusion: 'cancelled' }), jobList: GOOD_JOBS.map(([n, c]) => [n, n === 'verify' ? 'cancelled' : c]) } }), /job verify concluded cancelled/);
  });
  // The vendored reader refuses a redirect as "not reachable", the words of a network error. Read-only, that read is made once more
  // with no redirect followed: a status other than 2xx, 5xx or 429 (a 3xx, a 403, a 404) or a certificate or TLS error stops; a
  // refused connection, a time-out, a 5xx or a 429 stays transient.
  test('AB-recover-stop-redirect: the live head or an archive answers a redirect: stop, with the status', async () => {
    const away = { status: 302, location: 'https://elsewhere.example.invalid/' };
    stops(await ab({ edge: { 'v1/index.json': away } }), /^verify-run ERROR: the live index cannot be read now, and a read that follows no redirect got HTTP 302: no passing network error \(index\.json: not reachable .*\)$/);
    stops(await ab({ edge: { [`v1/archives/${sha(A110)}.zip`]: away } }), new RegExp(`^verify-run ERROR: verify-live could not read the live index now, and a read that follows no redirect got HTTP 302: no passing network error \\(FAIL unreadable .*archives/${sha(A110)}\\.zip: not reachable `));
  });
  test('AB-recover-stop-tls: a TLS error on the live index stops, as a certificate error would', async () => {
    stops(await ab({ prefix: P.replace('http:', 'https:') }), /a read that follows no redirect got a certificate or TLS error \(ERR_SSL_[A-Z_]+\)/);
  });
  test('AB-recover-a-refused: a live index that refuses the connection is transient: A UNVERIFIED', async () => {
    const closed = await new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
    goesOn(await ab({ prefix: `http://127.0.0.1:${closed}/v1/` }), 'A UNVERIFIED', /^verify-run ERROR: the live index cannot be read now \(index\.json: not reachable .*\); run again later$/);
  });
  test('AB-recover-a-dropped: a read that drops the connection, then a probe that answers 503, stays transient: A UNVERIFIED', async () => {
    let n = 0;
    const flaky = http.createServer((req, res) => { if (++n % 2 === 1) { req.socket.destroy(); return; } res.writeHead(503); res.end(); });
    const port = await new Promise((resolve) => flaky.listen(0, '127.0.0.1', () => resolve(flaky.address().port)));
    try {
      goesOn(await ab({ prefix: `http://127.0.0.1:${port}/v1/` }), 'A UNVERIFIED', /^verify-run ERROR: the live index cannot be read now \(index\.json: not reachable .*\); run again later$/);
      assert.equal(n, 4, 'two reads of the head, each followed by one probe');
    } finally { await new Promise((resolve) => flaky.close(resolve)); }
  });
  /** A live edge that drops every odd request (the read) and answers `status` to every even one (the probe). */
  const dropThen = async (status, run) => {
    let n = 0;
    const edge = http.createServer((req, res) => { if (++n % 2 === 1) { req.socket.destroy(); return; } res.writeHead(status); res.end(); });
    const port = await new Promise((resolve) => edge.listen(0, '127.0.0.1', () => resolve(edge.address().port)));
    try { return await run(`http://127.0.0.1:${port}/v1/`); } finally { await new Promise((resolve) => edge.close(resolve)); }
  };
  test('AB-recover-stop-4xx: a dropped read whose probe answers 403 or 404 (any status but 2xx, 5xx or 429) stops, with the status', async () => {
    for (const status of [403, 404]) {
      await dropThen(status, async (prefix) => stops(await ab({ prefix }), new RegExp(`^verify-run ERROR: the live index cannot be read now, and a read that follows no redirect got HTTP ${status}: no passing network error \\(index\\.json: not reachable .*\\)$`)));
    }
  });
  test('AB-recover-a-429: a dropped read whose probe answers 429 or 500 stays transient: A UNVERIFIED', async () => {
    for (const status of [429, 500]) {
      await dropThen(status, async (prefix) => goesOn(await ab({ prefix }), 'A UNVERIFIED', /^verify-run ERROR: the live index cannot be read now \(index\.json: not reachable .*\); run again later$/));
    }
  });
  test('VR-redirect: verify-run itself (not read-only) makes no extra read and keeps the old ERROR on a redirect', async () => {
    const at = server.requests.length;
    const r = await verify({ edge: { 'v1/index.json': { status: 302, location: 'https://elsewhere.example.invalid/' } } });
    errs(r, /^ERROR: the live index cannot be read now \(index\.json: not reachable \(network error, time-out or a redirect\)\); run again later$/);
    assert.equal(r.reason, 'unreadable');
    assert.equal(server.requests.slice(at).filter((q) => q.url === '/v1/index.json').length, 1, 'one read of the head, no probe');
  });
  test('VR-cert-failure: a certificate or TLS code is told apart from a network error or a time-out', () => {
    for (const code of ['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'ERR_SSL_WRONG_VERSION_NUMBER']) {
      assert.equal(certFailure(code), true, code);
    }
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT', 'ERR_TLS_HANDSHAKE_TIMEOUT', 'ENOTFOUND', undefined, null, 42]) {
      assert.equal(certFailure(code), false, String(code));
    }
  });
  test('VR-local-git: <B> or <T> missing from --repo-dir is a local error, which no --owner-agreed goes past', async () => {
    const empty = path.join(tempDir('vr-git'), 'empty');
    fs.mkdirSync(empty);
    git(empty, 'init', '-q');
    const noB = await verify({ repoDir: empty });
    errs(noB, new RegExp(`^ERROR: ${BREV} is not a commit in `));
    assert.equal(noB.reason, 'local');
    const shallow = path.join(tempDir('vr-git'), 'shallow');
    fs.mkdirSync(shallow);
    git(shallow, 'init', '-q');
    git(shallow, 'fetch', '-q', '--depth', '1', `file://${repo}`, BREV);
    const noT = await verify({ repoDir: shallow });
    errs(noT, new RegExp(`^ERROR: the trusted HEAD ${TREV} is not a commit in `));
    assert.equal(noT.reason, 'local');
  });
  test('AB-recover-no-start: <A>\'s run names no run_started_at (or not an ISO time string), so step 3 has no floor: refused', async () => {
    for (const started of [null, 'yesterday', ['2020-01-01T00:00:00Z']]) {
      for (const ownerAgreed of [null, BREV]) {
        const r = await ab({ spec: { run: theRun({ run_started_at: started }) }, patch: MIRROR_503, ownerAgreed });
        assert.equal(r.code, 1, r.text);
        assert.match(r.lines.at(-1), new RegExp(`^NO APPROVAL: run ${RUN_ID} .*names no run_started_at, so step 3 has no floor for the live head: stop; no --owner-agreed value goes past it$`), r.text);
        assert.doesNotMatch(r.text, /^LIVE FLOOR|A UNVERIFIED|A FAILED|^verify-run /m);
      }
    }
  });
});
