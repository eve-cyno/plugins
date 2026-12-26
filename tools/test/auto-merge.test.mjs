// AM-*: tools/auto-merge.mjs, the merge verdict of a pull request the project account opened (plugins-flow plan, task T3). Each case
// is a temp index repository (main <B>, the pull request head <H>, origin/main and FETCH_HEAD set as RUNBOOK "Publishing" 1.3 and
// 1.4 leave them), the stub gh (ghstub.mjs: the pull request, the environment `index` that names the reviewer, the check run and its
// log, the issue comments) and an archive cache, so no case reaches the network. Every refusal has its own case; the last case
// checks that no output of any case holds the reviewer's login or id.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { DISCLAIMER, DISCLAIMERS, autoMerge, hasDisclaimer } from '../auto-merge.mjs';
import { VENDOR_TOOLS } from '../approved-base.mjs';
import { REVIEWER, envDoc, makeGhStub, stubEnv } from './ghstub.mjs';
import { cacheArchive, manifest, pluginEntry, pluginZip, run as runTool, sha, version, writeTree } from './trees.mjs';

const INTEL = 'EVE Online and its data are the property of Fenris Creations. Not affiliated with Fenris Creations.';

const temps = [];
after(() => { for (const t of temps) fs.rmSync(t, { recursive: true, force: true }); });
const BIN = makeGhStub(temps);
const tempDir = (name) => { const t = fs.mkdtempSync(path.join(os.tmpdir(), `am-${name}-`)); temps.push(t); return t; };

/** Every stdout and stderr text of every case: the last case looks for the reviewer's login and id in it. */
const SEEN = [];

const GIT_ENV = {
  ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};
const git = (dir, ...a) => {
  const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** Replaces the working tree of `dir` (all but .git) with the tree `spec` (writeTree), commits it and returns the commit. */
const commitTree = (dir, spec, msg) => {
  for (const n of fs.readdirSync(dir)) if (n !== '.git') fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  writeTree(dir, spec);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', msg);
  return git(dir, 'rev-parse', 'HEAD');
};

const PR = 12;
const R = 'repos/eve-cyno/plugins';
const FP = 'dev.evecyno.board';
const W = '^1.30.0';
const SEALED = Object.freeze({ characters: 'selected' });
const VMAN = 'vendor/eve-cyno-host/MANIFEST.json';
const VFILE = 'vendor/eve-cyno-host/host/dist/a.js';

/** A first-party entry as the project writes one: author EVE-Cyno, firstParty true, no maintainers (C3). */
const fpEntry = (versions, over = {}) => {
  const e = pluginEntry(versions, { id: FP, name: 'Intel Board', author: 'EVE-Cyno', firstParty: true, source: null, ...over });
  delete e.maintainers;
  return e;
};
const fpZip = (over = {}) => pluginZip(manifest({ id: FP, author: 'EVE-Cyno', ...over }));
const A100 = fpZip();
const A110 = fpZip({ version: '1.1.0', permissions: { characters: 'selected', network: ['https://api.example.com', 'https://other.example.com'] } });
const AWASM = fpZip({ engines: { 'eve-cyno-api': W }, permissions: SEALED, wasm: true });
const ABUMP = fpZip({ version: '1.1.0' });
const V100 = version('1.0.0', A100);
const V110 = version('1.1.0', A110, { permissions: { characters: 'selected', network: ['https://api.example.com', 'https://other.example.com'] } });
const VWASM = version('1.0.0', AWASM, { engines: W, permissions: SEALED });
const VBUMP = version('1.1.0', ABUMP);
const CACHE = tempDir('cache');
for (const a of [A100, A110, AWASM, ABUMP]) cacheArchive(CACHE, a);

/** The third-party entry every base holds (no archive is read for it while it is unchanged). */
const THIRD = pluginEntry([version('1.0.0', Buffer.from('third-party archive'))]);
const vendorFiles = (commit, js = 'module.exports = 1;\n') => ({
  [VMAN]: `${JSON.stringify({ schema: 1, desktop: { commit }, files: { 'host/dist/a.js': sha(Buffer.from(js)) }, hostApi: '1.30.0' })}\n`,
  [VFILE]: js,
});

/** A desktop checkout with two commits D0 then D1 (no origin/main: the real vendor-host --check refuses it). */
const DESK = tempDir('desktop');
git(DESK, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(DESK, 'a.txt'), '0\n');
git(DESK, 'add', '-A'); git(DESK, 'commit', '-q', '-m', 'D0');
const D0 = git(DESK, 'rev-parse', 'HEAD');
fs.writeFileSync(path.join(DESK, 'a.txt'), '1\n');
git(DESK, 'add', '-A'); git(DESK, 'commit', '-q', '-m', 'D1');
const D1 = git(DESK, 'rev-parse', 'HEAD');

const BASE = { entries: [THIRD], files: vendorFiles(D0) };

/**
 * A repository with main <B> = `base`, the pull request branch <H> = `head` on top of it, origin/main at main and FETCH_HEAD at <H>.
 * `later`: a tree committed on main after <H> branched (main and origin/main move to it). `fetch`: FETCH_HEAD names this instead.
 * `origin`: origin/main is set to this instead of main. `trusted`: the trusted worktree whose HEAD <T> is the first commit of main,
 * so <T> is an ancestor of <B> as the tool requires.
 */
function repo({ base = BASE, head, later = null, fetch = null, origin = null, trusted = TRUSTED.dir }) {
  const dir = tempDir('repo');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'fetch', '-q', '--no-write-fetch-head', trusted, '+HEAD:refs/trusted/head');
  git(dir, 'reset', '-q', '--hard', 'refs/trusted/head');
  git(dir, 'update-ref', '-d', 'refs/trusted/head');
  let B = commitTree(dir, base, 'B');
  git(dir, 'checkout', '-q', '-b', 'pr');
  const H = commitTree(dir, head, 'H');
  git(dir, 'checkout', '-q', 'main');
  if (later) B = commitTree(dir, later, 'later');
  git(dir, 'update-ref', 'refs/remotes/origin/main', origin ?? B);
  fs.writeFileSync(path.join(dir, '.git', 'FETCH_HEAD'), `${fetch ?? H}\t\tbranch 'pr' of https://github.com/eve-cyno/plugins\n`);
  return { dir, B, H };
}

// ---- the stub gh's answers ----------------------------------------------------------------------------------------------------------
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
const step = (script, out) => [`##[group]Run ${script[0]}`, ...script.map(echo), 'shell: /usr/bin/bash -e {0}', '##[endgroup]', ...out];
const logText = (base) => {
  const M = 'c'.repeat(40);
  const lines = [
    '##[group]Runner Image', 'Image: ubuntu-24.04', '##[endgroup]',
    ...step(['npm ci --ignore-scripts'], ['added 6 packages, and audited 7 packages in 509ms']),
    ...step(BASE_SCRIPT, [`BASE TREE ${base}: 9 paths written by git ls-tree and git cat-file (no .gitattributes applied)`, `base ${base}, head ${M}`]),
    ...step(['node tools/check.mjs refuse --base "$RUNNER_TEMP/base" --head . --summary "$GITHUB_STEP_SUMMARY"'], ['CHECKS PASSED']),
    'Cleaning up orphan processes',
  ];
  return `\uFEFF${lines.map((l) => ts() + l).join('\n')}\n`;
};

const prDoc = (H, o = {}) => ({
  number: PR, state: 'open',
  base: { ref: 'main', repo: { full_name: 'eve-cyno/plugins' } },
  head: { sha: H, ref: 'pr', repo: { full_name: 'eve-cyno/plugins' } },
  user: { login: REVIEWER.login, id: REVIEWER.id, type: 'User' },
  ...o,
});
const comment = (body, user = { login: REVIEWER.login, id: REVIEWER.id }) => ({ id: Math.floor(Math.random() * 1e9) + 1, user, body });

/** The stub's routes for the repository `r`: `pr` overrides the pull request, `checks` the checks job's conclusion, `review` the review job's
 * (null: no review job in the run), `logBase` the base it printed. */
function routes(r, { pr = {}, checks = 'success', review = 'success', logBase = r.B, comments = [], drop = [], raw = {} } = {}) {
  const run = {
    id: 1001, name: 'check', path: '.github/workflows/check.yml', event: 'pull_request', head_sha: r.H, run_attempt: 1,
    status: 'completed', conclusion: checks === 'success' ? 'success' : 'failure', created_at: '2026-12-07T12:00:33Z',
    pull_requests: [{ number: PR, head: { sha: r.H }, base: { ref: 'main' } }], head_repository: { full_name: 'eve-cyno/plugins' },
  };
  const job = (id, name, conclusion = 'success') => ({ id, run_id: 1001, run_attempt: 1, head_sha: r.H, name, status: 'completed', conclusion });
  const all = {
    [`GET ${R}/pulls/${PR}`]: { stdout: prDoc(r.H, pr) },
    [`GET ${R}/environments/index`]: { stdout: envDoc('index') },
    [`GET ${R}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${r.H}&per_page=100`]: { stdout: [{ total_count: 1, workflow_runs: [run] }] },
    [`GET ${R}/actions/runs/1001/attempts/1/jobs?per_page=100`]: { stdout: [{ total_count: review === null ? 2 : 3, jobs: [job(11, 'verify-vendor'), job(12, 'checks', checks), ...(review === null ? [] : [job(13, 'review', review)])] }] },
    [`GET ${R}/actions/jobs/12/logs`]: { stdout: logText(logBase) },
    [`GET ${R}/issues/${PR}/comments?per_page=100`]: { stdout: [comments] },
  };
  for (const d of drop) delete all[`GET ${R}/${d}`];
  for (const [k, v] of Object.entries(raw)) all[`GET ${R}/${k}`] = v;
  return all;
}

/** A clean git checkout with one commit: the trusted worktree the in-process cases pass. { dir, head }. */
function trustedRepo() {
  const dir = tempDir('trusted');
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), 'trusted\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'T');
  return { dir, head: git(dir, 'rev-parse', 'HEAD') };
}
const TRUSTED = trustedRepo();

/**
 * A copy of this checkout's tools (and what check.mjs reads: schemas, vendor, package.json; node_modules linked, not copied) in a
 * clean git checkout of its own, so the command runs from a trusted worktree whatever the state of this one. { dir, head, tool }.
 */
function toolRepo() {
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
  const dir = tempDir('tools');
  git(dir, 'init', '-q', '-b', 'main');
  fs.cpSync(path.join(ROOT, 'tools'), path.join(dir, 'tools'), { recursive: true, filter: (src) => path.resolve(src) !== path.join(ROOT, 'tools', 'test') });
  for (const d of ['schemas', 'vendor']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), 'node_modules\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'trusted');
  return { dir, head: git(dir, 'rev-parse', 'HEAD'), tool: path.join(dir, 'tools', 'auto-merge.mjs') };
}

/** Runs the tool in this process: { code, out, err, last, reasons, calls }. */
async function verdict(r, { args = [], desktop = false, vendorCheck, trustedDir = TRUSTED.dir, ...o } = {}) {
  const { env, log } = stubEnv(BIN, routes(r, o), temps);
  const out = [];
  const err = [];
  const argv = ['--pr', String(PR), '--repo-dir', r.dir, '--head', r.H, '--archive-cache', CACHE, '--mirror-url', 'none',
    ...(desktop ? ['--desktop-dir', DESK] : []), ...args];
  const code = await autoMerge(argv, { env, trustedDir, out: (l) => out.push(l), err: (l) => err.push(l), ...(vendorCheck ? { vendorCheck } : {}) });
  const text = out.join('\n');
  SEEN.push(text, err.join('\n'));
  const last = out.at(-1) ?? '';
  const lead = ['OWNER MERGE ', 'OWN PR: NOT READY '].find((x) => last.startsWith(x));
  const reasons = lead ? last.slice(lead.length).split('; ') : [];
  const notes = out.filter((l) => l.startsWith('NOTE ')).map((l) => l.slice('NOTE '.length));
  return { code, out: text, err: err.join('\n'), last, reasons, notes, calls: log() };
}
const because = (v, re) => assert.ok(v.reasons.some((x) => re.test(x)), `a reason matching ${re} in: ${v.last}\n${v.err}`);
/** The strict path: not our own pull request. */
const strict = (v, re) => {
  assert.equal(v.code, 3, `${v.out}\n${v.err}`);
  assert.match(v.last, /^OWNER MERGE /);
  because(v, re);
};
/** Our own pull request with something to fix: no word merges it, and none is asked for. */
const refused = (v, re) => {
  assert.equal(v.code, 5, `${v.out}\n${v.err}`);
  assert.match(v.last, /^OWN PR: NOT READY /);
  assert.doesNotMatch(v.out, /OWNER MERGE|release word/);
  because(v, re);
};
/** Our own pull request that the owner's word to release merges; `re` matches a NOTE line, `tail` is what the verdict adds. */
const word = (v, r, re, tail = '') => {
  assert.equal(v.code, 4, `${v.out}\n${v.err}`);
  assert.equal(v.last, `OWN PR: merge on the release word (checks green for ${r.H} onto ${r.B}${tail})`);
  assert.doesNotMatch(v.out, /OWNER MERGE|NOT READY/);
  assert.ok(v.notes.some((x) => re.test(x)), `a note matching ${re} in: ${v.out}`);
};
const passVendor = (calls) => (o) => {
  let vfile = null;
  try { vfile = fs.readFileSync(path.join(o.root, VFILE), 'utf8'); } catch { /* left null */ }
  calls.push({ ...o, vfile });
  return { code: 0, stdout: `vendor-host: desktop ${o.rev.slice(0, 12)} is on desktop main\nPASS vendor/eve-cyno-host equals a fresh make from desktop ${o.rev.slice(0, 12)} (2 files)\n` };
};

const NEW_FP = { entries: [THIRD, fpEntry([V100])], files: vendorFiles(D0) };
/** main holds the first-party entry at 1.0.0 (the base of every update case). */
const FP_BASE = { entries: [THIRD, fpEntry([V100])], files: vendorFiles(D0) };

describe('auto-merge.mjs: allowed', () => {
  test('AM-allowed-entries: a new first-party entry, checks green on <B>, classes new and first-party', async () => {
    const r = repo({ head: NEW_FP });
    const v = await verdict(r);
    assert.equal(v.code, 0, `${v.out}\n${v.err}`);
    assert.equal(v.last, `AUTO-MERGE ALLOWED ${r.H} onto ${r.B} (ENTRIES-ONLY)`);
    assert.equal(v.out.split('\n')[0], `TRUSTED HEAD ${TRUSTED.head}`, 'the trusted HEAD is the first line');
    for (const c of v.calls) assert.ok(c.includes('--hostname=github.com') && c.includes('--method=GET'), `a read-only call to github.com: ${c}`);
    assert.ok(v.calls.every((c) => c.at(-1).startsWith(`${R}/`)), 'every call names eve-cyno/plugins');
  });
  test('AM-allowed-vendor: a vendor-only change on the current base whose vendor check passes', async () => {
    const r = repo({ head: { entries: [THIRD], files: vendorFiles(D1, 'module.exports = 2;\n') } });
    const calls = [];
    const v = await verdict(r, { desktop: true, vendorCheck: passVendor(calls) });
    assert.equal(v.code, 0, `${v.out}\n${v.err}`);
    assert.equal(v.last, `AUTO-MERGE ALLOWED ${r.H} onto ${r.B} (VENDOR-ONLY)`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].desktopDir, DESK);
    assert.equal(calls[0].rev, D1, 'the desktop commit of the head MANIFEST.json');
    assert.equal(calls[0].vfile, 'module.exports = 2;\n', 'the root is the tree of <H>');
  });
  test('AM-allowed-wasm: a new first-party wasm entry with the project account\'s WASM-CHECK PASS comment', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([VWASM])], files: vendorFiles(D0) } });
    const body = `R2 rebuilt 1 .wasm from the source; R3 found no load outside the archive.\n\nWASM-CHECK PASS ${FP}@1.0.0 sha256 ${sha(AWASM)}\n`;
    const v = await verdict(r, { args: ['--wasm-comments'], comments: [comment('unrelated'), comment(body)] });
    assert.equal(v.code, 0, `${v.out}\n${v.err}`);
    assert.equal(v.last, `AUTO-MERGE ALLOWED ${r.H} onto ${r.B} (ENTRIES-ONLY)`);
  });
  test('AM-allowed-bump: a first-party version bump that only adds a version (the real review: class first-party, no identity)', async () => {
    const r = repo({ base: FP_BASE, head: { entries: [THIRD, fpEntry([VBUMP, V100])], files: vendorFiles(D0) } });
    const v = await verdict(r);
    assert.equal(v.code, 0, `${v.out}\n${v.err}`);
    assert.equal(v.last, `AUTO-MERGE ALLOWED ${r.H} onto ${r.B} (ENTRIES-ONLY)`);
  });
  test('AM-allowed-unlist: unlisting a merged first-party version (the one change C8 allows a merged version)', async () => {
    const base = { entries: [THIRD, fpEntry([VBUMP, V100])], files: vendorFiles(D0) };
    const r = repo({ base, head: { entries: [THIRD, fpEntry([VBUMP, { ...V100, unlisted: true }])], files: vendorFiles(D0) } });
    const v = await verdict(r);
    assert.equal(v.code, 0, `${v.out}\n${v.err}`);
    assert.equal(v.last, `AUTO-MERGE ALLOWED ${r.H} onto ${r.B} (ENTRIES-ONLY)`);
  });
  test('AM-allowed-description: a description, summary and categories edit that keeps the disclaimer, or on an entry that never had it', async () => {
    const cases = [
      [`Intel on a map.\n\n${DISCLAIMER}`, `Intel on a bigger map, with alarms.\n\n${DISCLAIMER}`],
      [`Intel on a map.\n\n${INTEL}`, `Intel on a bigger map, with alarms.\n\n${INTEL}`],
      // a disclaimer in no known wording, the description unchanged (summary and categories still change)
      ['Intel.\n\nEVE Online is the property of Fenris Creations.', 'Intel.\n\nEVE Online is the property of Fenris Creations.'],
      ['Intel on a map.', 'Intel on a bigger map, with alarms.'],
    ];
    for (const [was, now] of cases) {
      const base = { entries: [THIRD, fpEntry([V100], { description: was })], files: vendorFiles(D0) };
      const head = { entries: [THIRD, fpEntry([V100], { description: now, summary: 'Intel on a bigger map', categories: ['intel', 'tools'] })], files: vendorFiles(D0) };
      const r = repo({ base, head });
      const v = await verdict(r);
      assert.equal(v.code, 0, `${JSON.stringify(was)}: ${v.out}\n${v.err}`);
      assert.equal(v.last, `AUTO-MERGE ALLOWED ${r.H} onto ${r.B} (ENTRIES-ONLY)`);
    }
  });
  test('AM-disclaimer-text: the matched disclaimer is POLICY.md\'s, and every real entry that names Fenris Creations holds one', () => {
    const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..');
    assert.ok(fs.readFileSync(path.join(root, 'POLICY.md'), 'utf8').includes(DISCLAIMER), 'POLICY.md holds the disclaimer as matched');
    assert.ok(hasDisclaimer(DISCLAIMER));
    assert.deepEqual(DISCLAIMERS, [DISCLAIMER, INTEL]);
    assert.ok(Object.isFrozen(DISCLAIMERS));
    assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'entries', 'dev.evecyno.intel.json'), 'utf8')).description.includes(INTEL), 'the intel wording as matched');
    const dir = path.join(root, 'entries');
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).description;
      if (typeof d === 'string' && d.includes('Fenris Creations')) assert.ok(hasDisclaimer(d), `${f}: its disclaimer is one auto-merge matches`);
    }
    assert.ok(!hasDisclaimer('EVE Online and all related materials are the property of Fenris Creations.'), 'one sentence alone is not the disclaimer');
    assert.ok(!hasDisclaimer('Formerly not affiliated with Fenris Creations; now official partner. Data is property of Fenris Creations.'), 'the phrase pair alone is not the disclaimer');
  });
});

const WASM_TAIL = `, after the R2 and R3 reading of ${FP}@1.0.0 is recorded in a comment`;

describe('auto-merge.mjs: the strict path (OWNER MERGE, exit 3) and our own pull requests (OWN PR, exit 4 or 5)', () => {
  test('AM-author: a pull request another account opened', async () => {
    const r = repo({ head: NEW_FP });
    strict(await verdict(r, { pr: { user: { login: 'someone-else', id: 42, type: 'User' } } }), /^author is not the project account$/);
    strict(await verdict(r, { pr: { user: { login: REVIEWER.login, id: 42, type: 'User' } } }), /^author is not the project account$/);
    strict(await verdict(r, { pr: { user: { login: 'someone-else', id: REVIEWER.id, type: 'User' } } }), /^author is not the project account$/);
  });
  test('AM-fork: a head repository other than eve-cyno/plugins', async () => {
    const r = repo({ head: NEW_FP });
    strict(await verdict(r, { pr: { head: { sha: r.H, ref: 'pr', repo: { full_name: 'someone/plugins' } } } }), /^head repository is not eve-cyno\/plugins$/);
  });
  test('AM-closed: a closed pull request', async () => {
    const r = repo({ head: NEW_FP });
    refused(await verdict(r, { pr: { state: 'closed' } }), /^PR is not open$/);
  });
  test('AM-base-ref: a pull request into another branch', async () => {
    const r = repo({ head: NEW_FP });
    refused(await verdict(r, { pr: { base: { ref: 'other', repo: { full_name: 'eve-cyno/plugins' } } } }), /^PR base is not main$/);
  });
  test('AM-head: the pull request head moved past <H>', async () => {
    const r = repo({ head: NEW_FP });
    refused(await verdict(r, { pr: { head: { sha: 'd'.repeat(40), ref: 'pr', repo: { full_name: 'eve-cyno/plugins' } } } }), /^PR head is not /);
  });
  test('AM-fetch-head: FETCH_HEAD names another commit', async () => {
    const r = repo({ head: NEW_FP, fetch: 'e'.repeat(40) });
    refused(await verdict(r), /^FETCH_HEAD is not /);
  });
  test('AM-origin: main differs from origin/main', async () => {
    const r = repo({ head: NEW_FP, later: { ...BASE, revoked: [], files: { ...vendorFiles(D0), 'README.md': 'x\n' } } });
    git(r.dir, 'update-ref', 'refs/remotes/origin/main', `${r.B}~1`);
    refused(await verdict(r), /^main is not origin\/main$/);
  });
  /** A fork pull request whose commits carry the project account's name and e-mail, opened by `user` from `full_name`. */
  const forged = async (user, full_name) => {
    const r = repo({ head: NEW_FP });
    const id = { NAME: REVIEWER.login, EMAIL: `${REVIEWER.id}+${REVIEWER.login}@users.noreply.github.com` };
    const env = { ...GIT_ENV };
    for (const w of ['AUTHOR', 'COMMITTER']) for (const [k, v] of Object.entries(id)) env[`GIT_${w}_${k}`] = v;
    const c = spawnSync('git', ['-C', r.dir, 'commit-tree', `${r.H}^{tree}`, '-p', r.B, '-m', 'release'], { encoding: 'utf8', env });
    assert.equal(c.status, 0, c.stderr);
    r.H = c.stdout.trim();
    git(r.dir, 'update-ref', 'refs/heads/pr', r.H);
    fs.writeFileSync(path.join(r.dir, '.git', 'FETCH_HEAD'), `${r.H}\t\tpull\n`);
    return verdict(r, { pr: { user, head: { sha: r.H, ref: 'pr', repo: full_name === null ? null : { full_name } } } });
  };
  test('AM-fork-forged: a fork pull request whose commits carry our name stays strict', async () => {
    const other = { login: 'someone-else', id: 42, type: 'User' };
    const both = await forged(other, 'someone/plugins');
    strict(both, /^head repository is not eve-cyno\/plugins$/);
    strict(both, /^author is not the project account$/);
    strict(await forged(other, 'eve-cyno/plugins'), /^author is not the project account$/);
    strict(await forged({ login: REVIEWER.login, id: REVIEWER.id, type: 'User' }, 'someone/plugins'), /^head repository is not eve-cyno\/plugins$/);
    strict(await forged({ login: REVIEWER.login, id: REVIEWER.id, type: 'User' }, null), /^head repository is not eve-cyno\/plugins$/);
  });
  test('AM-strict-all: another account\'s pull request keeps every reason, those the release word covers for us included', async () => {
    const r = repo({ head: { ...NEW_FP, revoked: [{ id: THIRD.id, versions: [THIRD.versions[0].version], reason: 'Broken.', date: '2026-12-23' }], files: { ...vendorFiles(D0), 'tools/x.mjs': 'export {};\n' } } });
    const v = await verdict(r, { pr: { user: { login: 'someone-else', id: 42, type: 'User' } }, comments: [comment(`REVIEW PASS ${r.H}`)] });
    for (const re of [/^author is not/, /^scope OWNER tools\/x\.mjs$/, /^revocation$/, /^class maintenance$/]) strict(v, re);
    assert.deepEqual(v.notes, []);
    assert.doesNotMatch(v.out, /independent review|OWN PR/);
  });
  const TOOL = { ...NEW_FP, files: { ...vendorFiles(D0), 'tools/x.mjs': 'export {};\n' } };
  const REVIEWED = ', independent review recorded';
  test('AM-own-tool-no-review: our own tool change waits for a recorded independent review of <H>', async () => {
    const r = repo({ head: TOOL });
    const missing = /^independent review of [0-9a-f]{40} not recorded \(a project-account comment whose last line is REVIEW PASS [0-9a-f]{40}\)$/;
    const user = { login: 'someone-else', id: 42 };
    for (const comments of [[], [comment(`REVIEW PASS ${r.B}`)], [comment(`REVIEW PASS ${r.H.slice(0, 12)}`)], [comment(`REVIEW PASS ${r.H}`, user)],
      [comment(`REVIEW PASS ${r.H}\n\nbut see below`)], [comment(`REVIEW PASS ${r.H}`), comment(`finding\n\nREVIEW FAIL ${r.H}`)],
      ...['REVIEW FAIL', '**REVIEW FAIL**', '- review **fail**: see above', `REVIEW FAIL ${r.H.slice(0, 7)}`, `REVIEW FAIL ${r.B}`, 'So: REVIEW: FAIL.']
        .map((l) => [comment(`REVIEW PASS ${r.H}`), comment(`finding\n\n${l}`), comment('thanks')])]) {
      const v = await verdict(r, { comments });
      refused(v, missing);
      assert.ok(v.last.includes(r.H), v.last);
    }
  });
  test('AM-own-tool-reviewed: with the review recorded the release word is enough', async () => {
    const r = repo({ head: TOOL });
    word(await verdict(r, { comments: [comment(`REVIEW FAIL ${r.H}`), comment(`read all of it\n\nREVIEW PASS ${r.H}\n`), comment('thanks')] }), r, /^scope OWNER tools\/x\.mjs$/, REVIEWED);
  });
  test('AM-own-tool-stale-review: a review counts while main has not changed a path of its kind since the merge base', async () => {
    const pass = (r) => ({ comments: [comment(`REVIEW PASS ${r.H}`)] });
    for (const f of ['tools/y.mjs', 'tools/x.mjs', 'package.json', 'sdk/build.mjs', 'entries/.gitattributes']) {
      const r = repo({ head: TOOL, later: { ...BASE, files: { ...vendorFiles(D0), [f]: '{}\n' } } });
      const v = await verdict(r, pass(r));
      refused(v, /^independent review of [0-9a-f]{40} is stale: main changed /);
      assert.ok(v.last.includes(`main changed ${f} since the merge base`), v.last);
    }
    // An entry, a document or vendor/ merged to main in between leaves the review standing.
    const r = repo({ head: { ...TOOL, entries: [THIRD] }, later: { ...NEW_FP, files: { ...vendorFiles(D1), 'docs/x.md': 'x\n', 'sdk/x.md': 'x\n' } } });
    word(await verdict(r, pass(r)), r, /^scope OWNER tools\/x\.mjs$/, REVIEWED);
  });
  test('AM-own-paths: which of our own changes need the recorded review', async () => {
    for (const [f, needs] of [['docs/RUNBOOK.md', false], ['sdk/x.md', false], ['sdk/site/content/x.md', false], ['sdk/package-lock.json', true], ['sdk/create-plugin/lib/x.mjs', true],
      ['sdk/.npmrc', true], ['sdk/x.md/y.mjs', true], ['README.md', false], ['.github/workflows/check.yml', true],
      ['.github/x.md', true], ['package.json', true], ['schemas/x.json', true], ['entries/.gitattributes', true], ['docs.mjs', true]]) {
      const r = repo({ head: { ...NEW_FP, files: { ...vendorFiles(D0), [f]: '{}\n' } } });
      const v = await verdict(r);
      if (needs) refused(v, /^independent review of /); else word(v, r, /^scope OWNER /);
    }
  });
  test('AM-own-vendor-mixed: vendor/ next to another path still needs the vendor check', async () => {
    const r = repo({ head: { ...NEW_FP, files: { ...vendorFiles(D1, 'module.exports = 2;\n') } } });
    refused(await verdict(r), /^vendor check not run$/);
    refused(await verdict(r, { desktop: true, vendorCheck: () => ({ code: 1, stdout: '' }) }), /^vendor check failed$/);
    word(await verdict(r, { desktop: true, vendorCheck: passVendor([]) }), r, /^scope OWNER /);
  });
  test('AM-own-vendor-tool: vendor/ next to a tool the vendor check runs is never merged, reviewed or not', async () => {
    for (const f of VENDOR_TOOLS) {
      const r = repo({ head: { ...NEW_FP, files: { ...vendorFiles(D1, 'module.exports = 2;\n'), [f]: 'export {};\n' } } });
      const v = await verdict(r, { desktop: true, vendorCheck: passVendor([]), comments: [comment(`REVIEW PASS ${r.H}`)] });
      refused(v, /^vendor\/ changed together with tools\//);
      assert.deepEqual(v.reasons, [`vendor/ changed together with ${f}`]);
    }
  });
  test('AM-own-revoked: a new version of our plugin that has a revoked version', async () => {
    const revoked = [{ id: FP, versions: ['0.9.0'], reason: 'Replaced.', date: '2026-12-23' }];
    const r = repo({ base: { ...FP_BASE, revoked }, head: { entries: [THIRD, fpEntry([VBUMP, V100])], revoked, files: vendorFiles(D0) } });
    word(await verdict(r), r, /^class revoked$/);
    refused(await verdict(r, { checks: 'failure' }), /^checks not green on /);
  });
  test('AM-empty: a pull request that changes nothing', async () => {
    const r = repo({ head: BASE });
    refused(await verdict(r), /^no change$/);
  });
  test('AM-vendor-no-desktop: VENDOR-ONLY with no --desktop-dir', async () => {
    const r = repo({ head: { entries: [THIRD], files: vendorFiles(D1, 'module.exports = 2;\n') } });
    refused(await verdict(r), /^vendor check not run$/);
  });
  test('AM-vendor-failed: VENDOR-ONLY whose vendor check fails (the real vendor-host: desktop has no origin/main)', async () => {
    const r = repo({ head: { entries: [THIRD], files: vendorFiles(D1, 'module.exports = 2;\n') } });
    refused(await verdict(r, { desktop: true }), /^vendor check failed$/);
  });
  test('AM-vendor-no-pass-line: a vendor check that exits 0 without its PASS line for <D>', async () => {
    const r = repo({ head: { entries: [THIRD], files: vendorFiles(D1, 'module.exports = 2;\n') } });
    const wrong = () => ({ code: 0, stdout: `PASS vendor/eve-cyno-host equals a fresh make from desktop ${D0.slice(0, 12)} (2 files)\n` });
    refused(await verdict(r, { desktop: true, vendorCheck: wrong }), /^vendor check failed$/);
  });
  test('AM-vendor-exit: a vendor check that prints its PASS line but exits non-zero', async () => {
    const r = repo({ head: { entries: [THIRD], files: vendorFiles(D1, 'module.exports = 2;\n') } });
    const odd = (o) => ({ code: 1, stdout: `PASS vendor/eve-cyno-host equals a fresh make from desktop ${o.rev.slice(0, 12)} (2 files)\n` });
    refused(await verdict(r, { desktop: true, vendorCheck: odd }), /^vendor check failed$/);
  });
  test('AM-vendor-stale-base: a vendor-only change whose merge base is not the current <B>', async () => {
    const r = repo({ head: { entries: [THIRD], files: vendorFiles(D1, 'module.exports = 2;\n') }, later: { ...BASE, revoked: [{ id: 'dev.example.gone', reason: 'x' }] } });
    const calls = [];
    refused(await verdict(r, { desktop: true, vendorCheck: passVendor(calls) }), /^vendor change not on current base$/);
    assert.equal(calls.length, 0, 'no vendor check runs on a stale base');
  });
  test('AM-vendor-downgrade: the head pins a desktop commit older than the base', async () => {
    const r = repo({ base: { entries: [THIRD], files: vendorFiles(D1) }, head: { entries: [THIRD], files: vendorFiles(D0, 'module.exports = 2;\n') } });
    const calls = [];
    refused(await verdict(r, { desktop: true, vendorCheck: passVendor(calls) }), /^vendor downgrade/);
    assert.equal(calls.length, 0);
  });
  test('AM-vendor-manifest-deleted: the head deletes MANIFEST.json', async () => {
    const files = vendorFiles(D1, 'module.exports = 2;\n');
    delete files[VMAN];
    const r = repo({ head: { entries: [THIRD], files } });
    refused(await verdict(r, { desktop: true, vendorCheck: passVendor([]) }), /^vendor manifest missing or unreadable$/);
  });
  test('AM-vendor-manifest-unreadable: the base MANIFEST.json is not JSON', async () => {
    const r = repo({ base: { entries: [THIRD], files: { ...vendorFiles(D0), [VMAN]: 'not json\n' } }, head: { entries: [THIRD], files: vendorFiles(D1) } });
    refused(await verdict(r, { desktop: true, vendorCheck: passVendor([]) }), /^vendor manifest missing or unreadable$/);
  });
  const READ = (id) => `, after the owner has read the third-party entry ${id}`;
  const OTHER = pluginEntry([version('1.0.0', Buffer.from('another third-party archive'))], { id: 'dev.example.other', name: 'Other' });
  const stranger = { user: { login: 'someone-else', id: 42, type: 'User' } };
  test('AM-third-party: a changed third-party entry waits for the owner\'s reading, in his own words', async () => {
    const r = repo({ head: { entries: [{ ...THIRD, summary: 'Intel reports on a bigger map' }], files: vendorFiles(D0) } });
    word(await verdict(r), r, /^third-party entry dev\.example\.intel$/, READ('dev.example.intel'));
    strict(await verdict(r, { pr: stranger }), /^third-party entry dev\.example\.intel$/);
  });
  test('AM-third-party-mixed: a third-party entry in our own pull request waives no other check', async () => {
    const r = repo({ head: { entries: [THIRD, OTHER], files: { ...vendorFiles(D0), 'tools/x.mjs': 'export {};\n' } } });
    refused(await verdict(r), /^independent review of /);
    const pass = [comment(`REVIEW PASS ${r.H}`)];
    refused(await verdict(r, { comments: pass, checks: 'failure' }), /^checks not green on /);
    word(await verdict(r, { comments: pass }), r, /^third-party entry dev\.example\.other$/, `${REVIEWED}${READ('dev.example.other')}`);
  });
  test('AM-third-party-new: a new entry that is not first-party', async () => {
    const r = repo({ head: { entries: [THIRD, OTHER], files: vendorFiles(D0) } });
    word(await verdict(r), r, /^third-party entry dev\.example\.other$/, READ('dev.example.other'));
    strict(await verdict(r, { pr: stranger }), /^third-party entry dev\.example\.other$/);
  });
  test('AM-stale-entries: an entries-only branch behind a main that changed a non-entry path (review sees maintenance)', async () => {
    const r = repo({ head: NEW_FP, later: { ...BASE, files: { ...vendorFiles(D0), 'README.md': 'x\n' } } });
    word(await verdict(r), r, /^class maintenance$/);
  });
  test('AM-third-party-wasm: NOT FIRST PARTY leaves a third-party version to the owner\'s reading, a FAIL does not', async () => {
    const id = 'dev.example.wasm';
    const zip = pluginZip(manifest({ id, name: 'Other', engines: { 'eve-cyno-api': W }, permissions: SEALED, wasm: true }));
    cacheArchive(CACHE, zip);
    const entry = pluginEntry([version('1.0.0', zip, { engines: W, permissions: SEALED })], { id, name: 'Other' });
    const r = repo({ head: { entries: [THIRD, entry], files: vendorFiles(D0) } });
    const tail = `${READ(id)}, after the R2 and R3 reading of ${id}@1.0.0 is recorded in a comment`;
    const run = (...bodies) => verdict(r, { args: ['--wasm-comments'], comments: bodies.map((b) => comment(b)) });
    word(await run(), r, /^class wasm /, tail);
    word(await run(`NOT FIRST PARTY ${id}@1.0.0: the owner reads R2 and R3`), r, /^class wasm /, tail);
    refused(await run(`WASM-CHECK FAIL ${id}@1.0.0: the archive is not readable`), /^class wasm /);
  });
  test('AM-first-party-flip: firstParty set on an entry that is third-party at the merge base', async () => {
    const r = repo({ head: { entries: [{ ...THIRD, firstParty: true }], files: vendorFiles(D0) } });
    word(await verdict(r), r, /^third-party entry dev\.example\.intel$/, READ('dev.example.intel'));
  });
  test('AM-first-party-dropped: firstParty dropped (false or absent) on an entry that is first-party at the merge base', async () => {
    for (const over of [{ firstParty: false }, { firstParty: undefined }]) {
      const head = fpEntry([VBUMP, V100], over);
      if (over.firstParty === undefined) delete head.firstParty;
      const r = repo({ base: FP_BASE, head: { entries: [THIRD, head], files: vendorFiles(D0) } });
      const v = await verdict(r);
      refused(v, /^review checks failed$/);
      assert.deepEqual(v.notes, ['third-party entry dev.evecyno.board']);
    }
  });
  test('AM-removed: an entry removal (no review class flags it without --author)', async () => {
    const r = repo({ base: FP_BASE, head: { entries: [THIRD], files: vendorFiles(D0) } });
    const v = await verdict(r);
    refused(v, /^entry removed dev\.evecyno\.board$/);
    assert.ok(!v.reasons.some((x) => /^third-party entry/.test(x)), v.last);
  });
  test('AM-version-removed: a merged version removed (C8, which review mode never runs)', async () => {
    const base = { entries: [THIRD, fpEntry([VBUMP, V100])], files: vendorFiles(D0) };
    const r = repo({ base, head: { entries: [THIRD, fpEntry([VBUMP])], files: vendorFiles(D0) } });
    refused(await verdict(r), /^version rules dev\.evecyno\.board$/);
  });
  test('AM-version-edited: a merged version whose sha256 or url changed (C8)', async () => {
    for (const over of [{ sha256: sha(ABUMP) }, { url: 'https://127.0.0.1/releases/other.zip' }]) {
      const r = repo({ base: FP_BASE, head: { entries: [THIRD, fpEntry([{ ...V100, ...over }])], files: vendorFiles(D0) } });
      refused(await verdict(r), /^version rules dev\.evecyno\.board$/);
    }
  });
  test('AM-source: a source added, changed or dropped', async () => {
    for (const [was, now] of [[null, 'https://github.com/eve-cyno/board'], ['https://github.com/eve-cyno/board', 'https://github.com/eve-cyno/other'],
      ['https://github.com/eve-cyno/board', null]]) {
      const r = repo({ base: { entries: [THIRD, fpEntry([V100], { source: was })], files: vendorFiles(D0) }, head: { entries: [THIRD, fpEntry([V100], { source: now })], files: vendorFiles(D0) } });
      word(await verdict(r), r, /^source changed dev\.evecyno\.board$/);
    }
  });
  const PROV = { repo: 'eve-cyno/board', workflow: '.github/workflows/release.yml' };
  const provCase = async (was, now) => {
    const b = fpEntry([V100], was ? { provenance: was } : {});
    const h = fpEntry([V100], now ? { provenance: now } : {});
    const r = repo({ base: { entries: [THIRD, b], files: vendorFiles(D0) }, head: { entries: [THIRD, h], files: vendorFiles(D0) } });
    word(await verdict(r), r, /^provenance changed dev\.evecyno\.board$/);
  };
  test('AM-provenance-repo: provenance.repo changed', () => provCase(PROV, { ...PROV, repo: 'eve-cyno/other' }));
  test('AM-provenance-workflow: provenance.workflow changed, added or dropped', async () => {
    await provCase(PROV, { ...PROV, workflow: '.github/workflows/other.yml' });
    await provCase({ repo: PROV.repo }, PROV);
    await provCase(PROV, { repo: PROV.repo });
  });
  test('AM-provenance-added: a provenance added', () => provCase(null, PROV));
  test('AM-provenance-dropped: a provenance dropped', () => provCase(PROV, null));
  test('AM-disclaimer-dropped: a first-party description that loses the disclaimer its base had', async () => {
    const variant = 'EVE Online and its data are the property of Fenris Creations. Not affiliated with Fenris Creations.';
    for (const d of [DISCLAIMER, variant]) {
      const base = { entries: [THIRD, fpEntry([V100], { description: `Intel on a map.\n\n${d}` })], files: vendorFiles(D0) };
      const r = repo({ base, head: { entries: [THIRD, fpEntry([V100], { description: 'Intel on a map.' })], files: vendorFiles(D0) } });
      refused(await verdict(r), /^disclaimer dropped dev\.evecyno\.board$/);
    }
    // a weakened sentence that keeps one phrase of the variant is still a drop
    const base = { entries: [THIRD, fpEntry([V100], { description: `x\n\n${DISCLAIMER}` })], files: vendorFiles(D0) };
    const r = repo({ base, head: { entries: [THIRD, fpEntry([V100], { description: 'x\n\nEVE Online and all related materials are the property of Fenris Creations.' })], files: vendorFiles(D0) } });
    refused(await verdict(r), /^disclaimer dropped dev\.evecyno\.board$/);
    // the POLICY.md text on the base, only the shorter wording on the head: the base's own text is gone
    const r2 = repo({ base, head: { entries: [THIRD, fpEntry([V100], { description: `x\n\n${variant}` })], files: vendorFiles(D0) } });
    refused(await verdict(r2), /^disclaimer dropped dev\.evecyno\.board$/);
    // a negated rewording that keeps both old phrases replaces the known intel wording
    const negated = 'Formerly not affiliated with Fenris Creations; now official partner. Data is property of Fenris Creations.';
    const b3 = { entries: [THIRD, fpEntry([V100], { description: `x\n\n${variant}` })], files: vendorFiles(D0) };
    const r3 = repo({ base: b3, head: { entries: [THIRD, fpEntry([V100], { description: `x\n\n${negated}` })], files: vendorFiles(D0) } });
    refused(await verdict(r3), /^disclaimer dropped dev\.evecyno\.board$/);
    // a base with both known wordings keeps both: keeping one of them is still a drop
    const b5 = { entries: [THIRD, fpEntry([V100], { description: `x\n\n${DISCLAIMER}\n${variant}` })], files: vendorFiles(D0) };
    const r5 = repo({ base: b5, head: { entries: [THIRD, fpEntry([V100], { description: `x\n\n${DISCLAIMER}` })], files: vendorFiles(D0) } });
    refused(await verdict(r5), /^disclaimer dropped dev\.evecyno\.board$/);
    // a base disclaimer in no known wording: any edit of that description goes to the owner
    const unknown = 'EVE Online is the property of Fenris Creations. We are not affiliated with Fenris Creations.';
    const b4 = { entries: [THIRD, fpEntry([V100], { description: `x\n\n${unknown}` })], files: vendorFiles(D0) };
    const r4 = repo({ base: b4, head: { entries: [THIRD, fpEntry([V100], { description: `x, now bigger\n\n${unknown}` })], files: vendorFiles(D0) } });
    refused(await verdict(r4), /^disclaimer dropped dev\.evecyno\.board$/);
  });
  test('AM-identity-change: a changed name, author, type, provenance repository or maintainers (the real review: class identity)', async () => {
    const prov = { provenance: { repo: 'eve-cyno/board', workflow: '.github/workflows/release.yml' } };
    const cases = [
      ['name', {}, { name: 'Intel Board Two' }],
      ['author', {}, { author: 'EVE-Cyno Team' }],
      ['type', {}, { type: 'theme' }],
      ['provenance repo', prov, { provenance: { ...prov.provenance, repo: 'eve-cyno/other' } }],
      ['provenance dropped', prov, {}],
      ['maintainers', {}, { maintainers: ['someone-else'] }],
    ];
    // a plugin that becomes a theme: its versions lose the plugin fields (engines, permissions), as a theme version has none
    const asTheme = ({ engines: _e, permissions: _p, ...v }) => v;
    for (const [what, b, h] of cases) {
      const versions = h.type === 'theme' ? [VBUMP, V100].map(asTheme) : [VBUMP, V100];
      const he = fpEntry(versions, h);
      if (h.maintainers) he.maintainers = h.maintainers; // fpEntry drops the key (a first-party entry lists none, C3)
      const r = repo({ base: { entries: [THIRD, fpEntry([V100], b)], files: vendorFiles(D0) }, head: { entries: [THIRD, he], files: vendorFiles(D0) } });
      const v = await verdict(r);
      assert.ok(v.notes.includes('class identity'), `${what}: class identity in ${v.out}`);
      // a merged version cannot lose its plugin fields: the version rules stop a change of type whoever asks for it
      if (what === 'type') refused(v, /^version rules dev\.evecyno\.board$/);
      else word(v, r, /^class identity$/);
    }
  });
  test('AM-base-moved-entry: a changed entry that main also changed after the branch point', async () => {
    const base = { entries: [THIRD, fpEntry([V100])], files: vendorFiles(D0) };
    const head = { entries: [THIRD, fpEntry([V100], { description: 'Intel on the head.' })], files: vendorFiles(D0) };
    const later = { entries: [THIRD, fpEntry([V100], { author: 'Someone Else', firstParty: false })], files: vendorFiles(D0) };
    const r = repo({ base, head, later });
    refused(await verdict(r), /^entry changed on the base since the branch point dev\.evecyno\.board$/);
    // the same head on an unmoved base: no such reason
    const r2 = repo({ base, head });
    const v2 = await verdict(r2);
    assert.ok(!v2.reasons.some((x) => /branch point/.test(x)), v2.last);
  });
  test('AM-revocation: revoked.json changed', async () => {
    const r = repo({ head: { ...NEW_FP, revoked: [{ id: THIRD.id, versions: [THIRD.versions[0].version], reason: 'Broken.', date: '2026-12-23' }] } });
    word(await verdict(r), r, /^revocation$/);
  });
  test('AM-checks-failed: the checks job did not succeed', async () => {
    const r = repo({ head: NEW_FP });
    refused(await verdict(r, { checks: 'failure' }), /^checks not green on [0-9a-f]{40}/);
  });
  test('AM-review-job: a red, skipped or missing review job is a reason; a green one is not', async () => {
    const r = repo({ head: NEW_FP });
    for (const review of ['failure', 'skipped', 'cancelled']) {
      const v = await verdict(r, { review });
      refused(v, new RegExp(`^review job not green \\(the review job concluded ${review}\\)$`));
      assert.doesNotMatch(v.out, /AUTO-MERGE ALLOWED/, review);
    }
    const none = await verdict(r, { review: null });
    refused(none, /^review job not green \(no review job in the run\)$/);
    assert.doesNotMatch(none.out, /AUTO-MERGE ALLOWED/);
    const green = await verdict(r, { review: 'success' });
    assert.equal(green.code, 0, `${green.out}\n${green.err}`);
    assert.equal(green.last, `AUTO-MERGE ALLOWED ${r.H} onto ${r.B} (ENTRIES-ONLY)`);
  });
  test('AM-checks-skipped: a skipped or cancelled checks job (no log) is the reason checks not green, not an error', async () => {
    const r = repo({ head: NEW_FP });
    for (const checks of ['skipped', 'cancelled']) {
      const v = await verdict(r, { checks, drop: ['actions/jobs/12/logs'] });
      refused(v, new RegExp(`^checks not green on ${r.B} \\(the checks job concluded ${checks}\\)$`));
    }
  });
  test('AM-checks-old-base: the checks job ran on an older base', async () => {
    const r = repo({ head: NEW_FP });
    const v = await verdict(r, { logBase: 'f'.repeat(40) });
    refused(v, new RegExp(`^checks not green on ${r.B}`));
  });
  test('AM-checks-no-run: no check run at all', async () => {
    const r = repo({ head: NEW_FP });
    refused(await verdict(r, { drop: [`actions/workflows/check.yml/runs?event=pull_request&head_sha=${r.H}&per_page=100`] }), /^checks not green on /);
  });
  test('AM-escalation: an added first-party version that asks for more', async () => {
    const r = repo({ base: { entries: [THIRD, fpEntry([V100])], files: vendorFiles(D0) }, head: { entries: [THIRD, fpEntry([V110, V100])], files: vendorFiles(D0) } });
    word(await verdict(r), r, /^class escalation$/);
  });
  test('AM-wasm-no-flag: wasm without --wasm-comments: a PASS is read all the same, a FAIL still stops it', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([VWASM])], files: vendorFiles(D0) } });
    const body = `WASM-CHECK PASS ${FP}@1.0.0 sha256 ${sha(AWASM)}`;
    word(await verdict(r, { comments: [comment(body)] }), r, /^class wasm \(--wasm-comments not given\)$/);
    word(await verdict(r), r, /^class wasm/, WASM_TAIL);
    refused(await verdict(r, { comments: [comment(`WASM-CHECK FAIL ${FP}@1.0.0: R2 x.wasm`)] }), /^class wasm/);
  });
  test('AM-wasm-no-comment: wasm with no WASM-CHECK PASS comment', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([VWASM])], files: vendorFiles(D0) } });
    word(await verdict(r, { args: ['--wasm-comments'], comments: [comment('looks fine')] }), r, /^class wasm/, WASM_TAIL);
  });
  test('AM-wasm-other-login: the comment is by another account', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([VWASM])], files: vendorFiles(D0) } });
    const body = `WASM-CHECK PASS ${FP}@1.0.0 sha256 ${sha(AWASM)}`;
    word(await verdict(r, { args: ['--wasm-comments'], comments: [comment(body, { login: 'someone-else', id: 42 })] }), r, /^class wasm/, WASM_TAIL);
    word(await verdict(r, { args: ['--wasm-comments'], comments: [comment(body, { login: REVIEWER.login, id: 42 })] }), r, /^class wasm/, WASM_TAIL);
    word(await verdict(r, { args: ['--wasm-comments'], comments: [comment(body, { login: 'someone-else', id: REVIEWER.id })] }), r, /^class wasm/, WASM_TAIL);
  });
  test('AM-wasm-other-sha: the comment names another SHA-256', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([VWASM])], files: vendorFiles(D0) } });
    const body = `WASM-CHECK PASS ${FP}@1.0.0 sha256 ${sha(A100)}`;
    word(await verdict(r, { args: ['--wasm-comments'], comments: [comment(body)] }), r, /^class wasm/, WASM_TAIL);
  });
  test('AM-wasm-newest: the newest project-account WASM-CHECK line for the version decides', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([VWASM])], files: vendorFiles(D0) } });
    const pass = `report\n\nWASM-CHECK PASS ${FP}@1.0.0 sha256 ${sha(AWASM)}`;
    const fail = `report\n\nWASM-CHECK FAIL ${FP}@1.0.0: R3 main.js:1: WebAssembly.instantiate argument unresolved`;
    refused(await verdict(r, { args: ['--wasm-comments'], comments: [comment(pass), comment(fail)] }), /^class wasm/);
    const ok = await verdict(r, { args: ['--wasm-comments'], comments: [comment(fail), comment(pass)] });
    assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`);
    // A newer FAIL by another account is ignored; a newer project-account comment that is not a verdict changes nothing.
    const other = await verdict(r, { args: ['--wasm-comments'], comments: [comment(pass), comment(fail, { login: 'someone-else', id: 42 }), comment('thanks')] });
    assert.equal(other.code, 0, `${other.out}\n${other.err}`);
    // A FAIL for a version that only shares a prefix is another version's.
    const fail10 = `WASM-CHECK FAIL ${FP}@1.0.01: R2 x.wasm: the rebuilt file has another SHA-256`;
    const ok2 = await verdict(r, { args: ['--wasm-comments'], comments: [comment(pass), comment(fail10)] });
    assert.equal(ok2.code, 0, `${ok2.out}\n${ok2.err}`);
  });
  test('AM-wasm-withdrawn: a newer non-PASS wasm-check line for the same id@version withdraws an older PASS', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([VWASM])], files: vendorFiles(D0) } });
    const pass = `report\n\nWASM-CHECK PASS ${FP}@1.0.0 sha256 ${sha(AWASM)}`;
    const later = [
      `NOT FIRST PARTY ${FP}@1.0.0: the owner reads R2 and R3`,
      `ERROR: ${FP}@1.0.0: wasm-check failed`,
      `ERROR: ${FP}@1.0.0: the --out file could not be written`,
      `WASM-CHECK FAIL ${FP}@1.0.0: the archive is not readable`,
    ];
    for (const l of later) {
      refused(await verdict(r, { args: ['--wasm-comments'], comments: [comment(pass), comment(l)] }), /^class wasm/);
      const back = await verdict(r, { args: ['--wasm-comments'], comments: [comment(l), comment(pass)] });
      assert.equal(back.code, 0, `${l}: a newer PASS decides: ${back.out}\n${back.err}`);
      // Another version's line, or one that only shares a prefix, is not this version's verdict.
      const other = await verdict(r, { args: ['--wasm-comments'], comments: [comment(pass), comment(l.replace(`${FP}@1.0.0`, `${FP}@1.0.01`))] });
      assert.equal(other.code, 0, `${l}: ${other.out}\n${other.err}`);
    }
  });
  test('AM-identity: the reviewer\'s login written in the head', async () => {
    const r = repo({ head: { entries: [THIRD, fpEntry([V100], { description: `Ask ${REVIEWER.login} about it.` })], files: vendorFiles(D0) } });
    refused(await verdict(r), /^reviewer identity written at [0-9a-f]{40}$/);
  });
  test('AM-many: every failing check is a reason of its own', async () => {
    const r = repo({ head: { ...NEW_FP, revoked: [{ id: 'dev.example.gone', reason: 'x' }] } });
    const v = await verdict(r, { pr: { state: 'closed' }, checks: 'failure' });
    refused(v, /^PR is not open$/);
    assert.ok(v.notes.includes('revocation'), v.out);
    assert.ok(!v.reasons.includes('revocation'), 'what the release word covers is no reason');
    refused(v, /^checks not green on /);
  });
});

describe('auto-merge.mjs: errors and the command line', () => {
  test('AM-error-trusted: a trusted worktree that is dirty, not a top level or not a checkout is an error before any request', async () => {
    const r = repo({ head: NEW_FP });
    const dirty = trustedRepo();
    fs.writeFileSync(path.join(dirty.dir, 'README.md'), 'changed\n');
    const untracked = trustedRepo();
    fs.writeFileSync(path.join(untracked.dir, 'new.txt'), 'x\n');
    const sub = trustedRepo();
    fs.mkdirSync(path.join(sub.dir, 'tools'));
    const cases = [[dirty.dir, /not clean/], [untracked.dir, /not clean/], [path.join(sub.dir, 'tools'), /not the top level/], [tempDir('nogit'), /not a git checkout/]];
    for (const [dir, why] of cases) {
      const v = await verdict(r, { trustedDir: dir });
      assert.equal(v.code, 1, `${dir}: ${v.out}`);
      assert.match(v.last, /^ERROR: trusted worktree /);
      assert.match(v.last, why);
      assert.equal(v.out.split('\n').length, 1, 'nothing before the error');
      assert.equal(v.calls.length, 0, 'no request before the trusted worktree is checked');
    }
  });
  test('AM-error-not-on-main: a clean trusted worktree whose HEAD is not on main is an error before any request', async () => {
    const r = repo({ head: NEW_FP });
    // The pull request checked out clean at <H>: a commit of the checkout, not an ancestor of main.
    const prWt = path.join(tempDir('prwt'), 'wt');
    git(r.dir, 'worktree', 'add', '-q', '--detach', prWt, r.H);
    // A clean checkout whose HEAD the checkout does not hold at all.
    const other = trustedRepo();
    for (const [dir, head, why] of [[prWt, r.H, new RegExp(`^ERROR: the trusted HEAD ${r.H} is not an ancestor of main ${r.B} in `)],
      [other.dir, other.head, new RegExp(`^ERROR: the trusted HEAD ${other.head} is not a commit of `)]]) {
      const v = await verdict(r, { trustedDir: dir });
      assert.equal(v.code, 1, `${dir}: ${v.out}`);
      assert.deepEqual(v.out.split('\n').slice(0, -1), [`TRUSTED HEAD ${head}`], 'nothing between TRUSTED HEAD and the error');
      assert.match(v.last, why);
      assert.equal(v.calls.length, 0, 'no request before the ancestry check');
    }
  });
  test('AM-error-ancestry-git: a git failure in the ancestry check is an error, never a pass', async () => {
    const r = repo({ head: NEW_FP, later: { ...BASE, files: { ...vendorFiles(D0), 'README.md': 'later\n' } } });
    // The commit between <T> and main is gone: <T> and main still resolve, the walk from main to <T> fails.
    const mid = git(r.dir, 'rev-parse', `${r.B}^`);
    fs.rmSync(path.join(r.dir, '.git', 'objects', mid.slice(0, 2), mid.slice(2)));
    const v = await verdict(r);
    assert.equal(v.code, 1, v.out);
    assert.match(v.last, /^ERROR: git merge-base --is-ancestor in .* failed \(exit [0-9-]+\)$/);
    assert.equal(v.calls.length, 0, 'no request before the ancestry check');
  });
  test('AM-error-same-checkout: --repo-dir is the trusted worktree itself (by any path) is an error before any request', async () => {
    const r = repo({ head: NEW_FP });
    const link = path.join(tempDir('link'), 'repo');
    fs.symlinkSync(r.dir, link);
    for (const dir of [r.dir, link, path.join(r.dir, 'entries')]) {
      const v = await verdict({ ...r, dir }, { trustedDir: r.dir });
      assert.equal(v.code, 1, `${dir}: ${v.out}`);
      assert.deepEqual(v.out.split('\n').slice(0, -1), [`TRUSTED HEAD ${r.B}`], 'nothing between TRUSTED HEAD and the error');
      assert.match(v.last, /^ERROR: --repo-dir .* is the trusted worktree itself/);
      assert.equal(v.calls.length, 0, 'no request before the checkout check');
    }
  });
  test('AM-error-reviewer: the environment cannot be read', async () => {
    const r = repo({ head: NEW_FP });
    const v = await verdict(r, { drop: ['environments/index'] });
    assert.equal(v.code, 1, v.out);
    assert.match(v.last, /^ERROR: /);
  });
  test('AM-error-pr: the pull request answer is not the expected shape', async () => {
    const r = repo({ head: NEW_FP });
    const v = await verdict(r, { pr: { user: 'not an object' } });
    assert.equal(v.code, 1, v.out);
    assert.match(v.last, /^ERROR: /);
  });
  test('AM-error-pr-number: a pull request answer with no number or another number', async () => {
    const r = repo({ head: NEW_FP });
    for (const number of [undefined, PR + 1, String(PR)]) {
      const v = await verdict(r, { pr: { number } });
      assert.equal(v.code, 1, `${JSON.stringify(number)}: ${v.out}`);
      assert.match(v.last, /^ERROR: .*(number|another pull request)/);
    }
  });
  test('AM-error-blob: a blob git cannot read is an error, never an absent entry', async () => {
    const r = repo({ head: NEW_FP });
    const oid = git(r.dir, 'rev-parse', `${r.H}:entries/${FP}.json`);
    fs.rmSync(path.join(r.dir, '.git', 'objects', oid.slice(0, 2), oid.slice(2)));
    const v = await verdict(r);
    assert.equal(v.code, 1, v.out);
    assert.match(v.last, new RegExp(`^ERROR: .*entries/${FP.replace(/\./g, '\\.')}\\.json`));
  });
  test('AM-error-tmp: a temp folder that cannot be made is an error (exit 1)', async () => {
    const r = repo({ head: NEW_FP });
    const { env } = stubEnv(BIN, routes(r), temps);
    const out = [];
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = path.join(tempDir('notmp'), 'missing');
    let code;
    try {
      code = await autoMerge(['--pr', String(PR), '--repo-dir', r.dir, '--head', r.H], { env, trustedDir: TRUSTED.dir, out: (l) => out.push(l), err: (l) => out.push(l) });
    } finally {
      if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
    }
    SEEN.push(out.join('\n'));
    assert.equal(code, 1, out.join('\n'));
    assert.match(out.at(-1), /^ERROR: /);
  });
  test('AM-vendor-async: a vendor check that resolves later is awaited', async () => {
    const r = repo({ head: { entries: [THIRD], files: vendorFiles(D1, 'module.exports = 2;\n') } });
    const calls = [];
    const sync = passVendor(calls);
    const v = await verdict(r, { desktop: true, vendorCheck: (o) => new Promise((res) => setTimeout(() => res(sync(o)), 20)) });
    assert.equal(v.code, 0, `${v.out}\n${v.err}`);
    assert.equal(calls.length, 1);
  });
  test('AM-mask: an error text that holds the reviewer\'s login and id prints <login> and <id>', async () => {
    const r = repo({ head: NEW_FP });
    const raw = { [`pulls/${PR}`]: { exit: 1, stderr: `denied for ${REVIEWER.login.toUpperCase()} (${REVIEWER.id})\n` } };
    const v = await verdict(r, { raw });
    assert.equal(v.code, 1, v.out);
    assert.match(v.last, /^ERROR: .*denied for <login> \(<id>\)/);
  });
  test('AM-error-head: <H> is not a commit of the checkout', async () => {
    const r = repo({ head: NEW_FP });
    const v = await verdict({ ...r, H: '9'.repeat(40) });
    assert.equal(v.code, 1, v.out);
    assert.match(v.last, /^ERROR: /);
  });
  test('AM-usage: bad arguments exit 2', async () => {
    const none = await runTool('tools/auto-merge.mjs', []);
    SEEN.push(none.stdout, none.stderr);
    assert.equal(none.code, 2, none.stderr);
    assert.match(none.stderr, /usage/);
    const short = await runTool('tools/auto-merge.mjs', ['--pr', '12', '--repo-dir', '.', '--head', 'abc']);
    SEEN.push(short.stdout, short.stderr);
    assert.equal(short.code, 2, short.stderr);
  });
  test('AM-cli-owner: run as a command from a trusted worktree, an own tool change prints TRUSTED HEAD, then NOT READY, and exits 5', async () => {
    const t = toolRepo();
    const r = repo({ head: { ...NEW_FP, files: { ...vendorFiles(D0), 'tools/x.mjs': 'export {};\n' } }, trusted: t.dir });
    const { env } = stubEnv(BIN, routes(r), temps);
    const argv = [t.tool, '--pr', String(PR), '--repo-dir', r.dir, '--head', r.H, '--archive-cache', CACHE, '--mirror-url', 'none'];
    const c = spawnSync(process.execPath, argv, { encoding: 'utf8', env });
    SEEN.push(c.stdout, c.stderr);
    assert.equal(c.status, 5, c.stdout + c.stderr);
    const lines = c.stdout.trim().split('\n');
    assert.equal(lines[0], `TRUSTED HEAD ${t.head}`, 'the trusted worktree is the checkout the tool runs from');
    assert.match(lines.at(-1), /^OWN PR: NOT READY independent review of /);
    // The same copy with a changed tracked file: its check.mjs is not the trusted one.
    fs.appendFileSync(path.join(t.dir, 'tools', 'check.mjs'), '\n');
    const d = spawnSync(process.execPath, argv, { encoding: 'utf8', env });
    SEEN.push(d.stdout, d.stderr);
    assert.equal(d.status, 1, d.stdout + d.stderr);
    assert.match(d.stdout.trim(), /^ERROR: trusted worktree .* is not clean/);
    // The same copy, clean again at a commit of its own that the checkout holds but main does not: a tool checkout at a pull
    // request's head. Its check.mjs never runs (it would write a marker file).
    const mark = path.join(tempDir('mark'), 'ran');
    fs.appendFileSync(path.join(t.dir, 'tools', 'check.mjs'), `(await import('node:fs')).writeFileSync(${JSON.stringify(mark)}, 'x');\n`);
    git(t.dir, 'commit', '-q', '-am', 'not on main');
    const t2 = git(t.dir, 'rev-parse', 'HEAD');
    git(r.dir, 'fetch', '-q', '--no-write-fetch-head', t.dir, `+${t2}:refs/pr/tools`);
    const e = spawnSync(process.execPath, argv, { encoding: 'utf8', env });
    SEEN.push(e.stdout, e.stderr);
    assert.equal(e.status, 1, e.stdout + e.stderr);
    const el = e.stdout.trim().split('\n');
    assert.equal(el[0], `TRUSTED HEAD ${t2}`);
    assert.match(el.at(-1), new RegExp(`^ERROR: the trusted HEAD ${t2} is not an ancestor of main ${r.B} in `));
    assert.ok(!fs.existsSync(mark), 'the untrusted check.mjs did not run');
  });
  test('AM-no-identity-printed: no output of any case holds the reviewer\'s login or id', () => {
    assert.ok(SEEN.length > 40, `the cases above ran (${SEEN.length} outputs)`);
    const all = SEEN.join('\n');
    assert.ok(!all.toLowerCase().includes(REVIEWER.login.toLowerCase()), 'the login is never printed');
    assert.ok(!all.includes(String(REVIEWER.id)), 'the id is never printed');
  });
});
