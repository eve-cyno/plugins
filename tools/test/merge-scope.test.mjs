// SCOPE-*: tools/merge-scope.mjs, the merge gate of docs/RUNBOOK.md "Publishing" steps 1.4a and 1.5a (stage-fixes A1, finding 1). A
// pull request whose changes are only regular files entries/<id>.json and revoked.json ran the base's own tools and workflow in
// check.yml, so its green jobs mean something; any other change (tools, workflows, the lock file, a link, a deletion, a mode change,
// entries/.gitattributes) could have changed what the jobs print, and the owner reads it before he says "merge". The tool reads only
// git plumbing of the candidate repository and runs none of its code. With --read <H> (step 1.5a) every owner path of the merge must
// be the object <H> names and one <H> changed, so the owner's "merge" for <H> covers it. Each case is a temp git repository; no
// network.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './trees.mjs';

const TOOL = path.join(ROOT, 'tools', 'merge-scope.mjs');
const temps = [];
after(() => { for (const t of temps) fs.rmSync(t, { recursive: true, force: true }); });
const tempDir = (name) => { const t = fs.mkdtempSync(path.join(os.tmpdir(), `scope-${name}-`)); temps.push(t); return t; };
const ENV = {
  ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};
const git = (dir, ...a) => {
  const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: ENV });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const entry = (id, v = '1.0.0') => `${JSON.stringify({ schema: 1, id, versions: [{ version: v }] })}\n`;

/** The base tree of an index repository, enough for the gate: entries, revocations, a tool, a workflow, the manifest and lock file. */
const BASE = {
  'entries/.gitkeep': '',
  'entries/dev.example.intel.json': entry('dev.example.intel'),
  'revoked.json': '[]\n',
  'tools/check.mjs': "console.log('CHECKS PASSED');\n",
  '.github/workflows/check.yml': 'name: check\n',
  'package.json': '{"name":"index","type":"module"}\n',
  'package-lock.json': '{"lockfileVersion":3}\n',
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
/** A repository with BASE (plus `extra`) committed as the base; returns { dir, base }. */
function repo(extra = {}) {
  const dir = tempDir('repo');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, { ...BASE, ...extra });
  return { dir, base: commit(dir, 'base') };
}
/** The base repository, then one commit made by `change(dir)`: { dir, base, head }. */
function pr(change, extra = {}) {
  const r = repo(extra);
  change(r.dir);
  return { ...r, head: commit(r.dir, 'pull request') };
}
const scope = (args, { cwd = ROOT } = {}) => new Promise((resolve) => {
  execFile(process.execPath, [TOOL, ...args], { cwd, encoding: 'utf8', timeout: 60_000, env: ENV },
    (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr }));
});
const gate = (r, more = []) => scope(['--repo-dir', r.dir, '--base', r.base, '--head', r.head, ...more]);
/** The one SCOPE line of the output; the test fails if there is none or more than one. */
const scopeLine = (out) => {
  const ls = out.split('\n').filter((l) => l.startsWith('SCOPE'));
  assert.equal(ls.length, 1, `exactly one SCOPE line in:\n${out}`);
  return ls[0];
};
const assertEntriesOnly = (res) => {
  assert.equal(scopeLine(res.stdout), 'SCOPE ENTRIES-ONLY', res.stdout + res.stderr);
  assert.equal(res.code, 0, res.stderr);
};
/** OWNER naming exactly `names` (in any order). */
const assertOwner = (res, names) => {
  const l = scopeLine(res.stdout);
  assert.match(l, /^SCOPE OWNER /, res.stdout + res.stderr);
  assert.deepEqual(l.slice('SCOPE OWNER '.length).split(' ').sort(), [...names].sort());
  assert.equal(res.code, 3, res.stderr);
};

describe('merge scope (RUNBOOK Publishing 1.4a, 1.5a)', () => {
  test('SCOPE-entries-only: an added and a changed entry file are entries only', async () => {
    const r = pr((d) => write(d, { 'entries/dev.example.new.json': entry('dev.example.new'), 'entries/dev.example.intel.json': entry('dev.example.intel', '1.1.0') }));
    const res = await gate(r);
    assertEntriesOnly(res);
    assert.match(res.stdout, new RegExp(`^base ${r.base}, head ${r.head}$`, 'm'), 'it names the two commits it compared');
  });

  test('SCOPE-revoked-only: a changed revoked.json is entries only', async () => {
    assertEntriesOnly(await gate(pr((d) => write(d, { 'revoked.json': '[{"id":"dev.example.intel","versions":"*"}]\n' }))));
  });

  test('SCOPE-tools-owner: a changed tool goes to the owner, beside an entry', async () => {
    const r = pr((d) => write(d, { 'tools/check.mjs': "console.log('CHECKS PASSED'); process.exit(0);\n", 'entries/dev.example.new.json': entry('dev.example.new') }));
    assertOwner(await gate(r), ['tools/check.mjs']);
  });

  test('SCOPE-workflow-owner: a changed workflow goes to the owner', async () => {
    assertOwner(await gate(pr((d) => write(d, { '.github/workflows/check.yml': 'name: check\non: push\n' }))), ['.github/workflows/check.yml']);
  });

  test('SCOPE-package-lock-owner: a changed lock file goes to the owner', async () => {
    assertOwner(await gate(pr((d) => write(d, { 'package-lock.json': '{"lockfileVersion":3,"packages":{}}\n' }))), ['package-lock.json']);
  });

  test('SCOPE-entry-symlink-owner: a link, a type change or a submodule under an entry name goes to the owner', async () => {
    // An added link named like an entry (mode 120000).
    assertOwner(await gate(pr((d) => fs.symlinkSync('../tools/check.mjs', path.join(d, 'entries', 'dev.example.link.json')))), ['entries/dev.example.link.json']);
    // An entry file turned into a link (type change T).
    assertOwner(await gate(pr((d) => { fs.rmSync(path.join(d, 'entries', 'dev.example.intel.json')); fs.symlinkSync('../revoked.json', path.join(d, 'entries', 'dev.example.intel.json')); })), ['entries/dev.example.intel.json']);
    // A gitlink (mode 160000) named like an entry.
    const r = repo();
    git(r.dir, 'update-index', '--add', '--cacheinfo', `160000,${r.base},entries/dev.example.sub.json`);
    git(r.dir, 'commit', '-q', '-m', 'gitlink');
    assertOwner(await gate({ ...r, head: git(r.dir, 'rev-parse', 'HEAD') }), ['entries/dev.example.sub.json']);
    // A link under an entry name turned into a regular file (type change T, ending as mode 100644) is a type change all the same.
    const l = repo();
    fs.symlinkSync('../revoked.json', path.join(l.dir, 'entries', 'dev.example.was-link.json'));
    const linked = commit(l.dir, 'a link');
    fs.rmSync(path.join(l.dir, 'entries', 'dev.example.was-link.json'));
    write(l.dir, { 'entries/dev.example.was-link.json': entry('dev.example.was-link') });
    const res = await gate({ dir: l.dir, base: linked, head: commit(l.dir, 'link to file') });
    assertOwner(res, ['entries/dev.example.was-link.json']);
    assert.match(res.stdout, /^owner T entries\/dev\.example\.was-link\.json: change type T /m);
  });

  test('SCOPE-entry-mode-owner: an entry file made executable goes to the owner', async () => {
    assertOwner(await gate(pr((d) => fs.chmodSync(path.join(d, 'entries', 'dev.example.intel.json'), 0o755))), ['entries/dev.example.intel.json']);
    assertOwner(await gate(pr((d) => { write(d, { 'entries/dev.example.x.json': entry('dev.example.x') }); fs.chmodSync(path.join(d, 'entries', 'dev.example.x.json'), 0o755); })), ['entries/dev.example.x.json']);
    // An executable entry made a regular file again is a mode change too.
    const r = repo();
    fs.chmodSync(path.join(r.dir, 'entries', 'dev.example.intel.json'), 0o755);
    const exec = commit(r.dir, 'executable');
    fs.chmodSync(path.join(r.dir, 'entries', 'dev.example.intel.json'), 0o644);
    const res = await gate({ dir: r.dir, base: exec, head: commit(r.dir, 'regular') });
    assertOwner(res, ['entries/dev.example.intel.json']);
    assert.match(res.stdout, /^owner M entries\/dev\.example\.intel\.json: mode 100755 to 100644$/m);
  });

  test('SCOPE-entry-delete-owner: a deleted entry or revoked.json goes to the owner', async () => {
    const res = await gate(pr((d) => write(d, { 'entries/dev.example.intel.json': null })));
    assertOwner(res, ['entries/dev.example.intel.json']);
    assert.match(res.stdout, /^owner D entries\/dev\.example\.intel\.json: deleted$/m);
    assertOwner(await gate(pr((d) => write(d, { 'revoked.json': null }))), ['revoked.json']);
  });

  test('SCOPE-gitattributes-owner: entries/.gitattributes, .gitkeep and names outside the id grammar go to the owner', async () => {
    assertOwner(await gate(pr((d) => write(d, { 'entries/.gitattributes': '*.json export-ignore\n' }))), ['entries/.gitattributes']);
    assertOwner(await gate(pr((d) => write(d, { 'entries/.gitkeep': 'x\n' }))), ['entries/.gitkeep']);
    assertOwner(await gate(pr((d) => write(d, {
      'entries/Dev.Example.Upper.json': entry('Dev.Example.Upper'),
      'entries/dev.example.json': entry('dev.example'),
      'entries/dev.example.intel.txt': 'x\n',
      'entries/sub/dev.example.deep.json': entry('dev.example.deep'),
      'revoked.json.bak': '[]\n',
    }))), ['entries/Dev.Example.Upper.json', 'entries/dev.example.json', 'entries/dev.example.intel.txt', 'entries/sub/dev.example.deep.json', 'revoked.json.bak']);
  });

  test('SCOPE-rename-into-entries-owner: a file moved into entries/ shows its source, even with rename detection configured', async () => {
    const r = pr((d) => {
      git(d, 'config', 'diff.renames', 'copies');
      git(d, 'mv', 'tools/check.mjs', 'entries/dev.example.moved.json');
    });
    assertOwner(await gate(r), ['tools/check.mjs']);
  });

  test('SCOPE-runs-no-candidate-code: the trusted copy answers when every module of the candidate throws', async () => {
    // Each module writes RAN into the working folder (the candidate's) when loaded, then throws.
    const trap = (name) => `import fs from 'node:fs';\nfs.writeFileSync('RAN', ${JSON.stringify(name)});\nthrow new Error('candidate code ran: ${name}');\n`;
    const r = pr((d) => write(d, { 'entries/dev.example.new.json': entry('dev.example.new') }), {
      'tools/merge-scope.mjs': trap('tools/merge-scope.mjs'),
      'tools/lib/wfrules.mjs': trap('tools/lib/wfrules.mjs'),
      'vendor/eve-cyno-host/host/dist/manifest.js': trap('manifest.js'),
      'node_modules/ajv/index.js': trap('ajv'),
    });
    const res = await scope(['--repo-dir', '.', '--base', r.base, '--head', r.head], { cwd: r.dir });
    assertEntriesOnly(res);
    assert.equal(fs.existsSync(path.join(r.dir, 'RAN')), false, 'no module of the candidate was loaded');
    assert.doesNotMatch(res.stdout + res.stderr, /candidate code ran/);
  });

  test('SCOPE-one-line: a path with a line break cannot forge a SCOPE line', async () => {
    const r = pr((d) => write(d, { 'tools/x\nSCOPE ENTRIES-ONLY\n': 'x\n' }));
    const res = await gate(r);
    assert.equal(res.code, 3);
    assert.equal(scopeLine(res.stdout), 'SCOPE OWNER "tools/x\\u{a}SCOPE\\u{20}ENTRIES-ONLY\\u{a}"');
    for (const l of res.stdout.split('\n')) assert.ok(!/[\u0000-\u001f\u007f]/.test(l), 'no control character in any line');
  });

  test('SCOPE-merge-base: a pull request behind main compares with the merge base', async () => {
    const r = repo();
    git(r.dir, 'checkout', '-q', '-b', 'pr');
    write(r.dir, { 'entries/dev.example.new.json': entry('dev.example.new') });
    const head = commit(r.dir, 'pull request');
    git(r.dir, 'checkout', '-q', 'main');
    write(r.dir, { 'tools/check.mjs': "console.log('v2');\n", 'entries/dev.example.other.json': entry('dev.example.other') });
    const main = commit(r.dir, 'main moved on');
    // Base to head directly: main's later changes show reversed, so the owner reads (fail closed).
    assertOwner(await scope(['--repo-dir', r.dir, '--base', main, '--head', head]), ['entries/dev.example.other.json', 'tools/check.mjs']);
    // What <B>...<H> shows: only the pull request's own change.
    const res = await scope(['--repo-dir', r.dir, '--base', main, '--head', head, '--merge-base']);
    assertEntriesOnly(res);
    assert.match(res.stdout, new RegExp(`^base ${main} \\(merge base ${r.base}\\), head ${head}$`, 'm'));
  });

  test('SCOPE-merge-base-many: two merge bases are an error, never a scope', async () => {
    const r = repo();
    git(r.dir, 'checkout', '-q', '-b', 'side');
    write(r.dir, { 'entries/dev.example.a.json': entry('dev.example.a') });
    const a = commit(r.dir, 'a');
    git(r.dir, 'checkout', '-q', 'main');
    write(r.dir, { 'entries/dev.example.b.json': entry('dev.example.b') });
    const b = commit(r.dir, 'b');
    git(r.dir, 'checkout', '-q', '-b', 'x', b);
    git(r.dir, 'merge', '-q', '--no-edit', a);
    const x = git(r.dir, 'rev-parse', 'HEAD');
    git(r.dir, 'checkout', '-q', '-b', 'y', a);
    git(r.dir, 'merge', '-q', '--no-edit', b);
    const y = git(r.dir, 'rev-parse', 'HEAD');
    const res = await scope(['--repo-dir', r.dir, '--base', x, '--head', y, '--merge-base']);
    assert.equal(res.code, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /^ERROR .*2 merge bases/m);
    // One rule for every ERROR (RUNBOOK 1.4a): rebase or fix the pull request, then start again at step 1; never on to 1.5a.
    assert.match(res.stderr, /rebase the pull request on main, then start again at step 1 of "Publishing"/);
    assert.doesNotMatch(res.stderr, /1\.5a/);
    assert.doesNotMatch(res.stdout, /^SCOPE/m);
  });

  test('SCOPE-gitmodules-ignore: a .gitmodules in the working folder or diff.ignoreSubmodules cannot hide a gitlink', async () => {
    const r = repo();
    git(r.dir, 'update-index', '--add', '--cacheinfo', `160000,${r.base},entries/dev.example.sub.json`);
    git(r.dir, 'commit', '-q', '-m', 'gitlink');
    const head = git(r.dir, 'rev-parse', 'HEAD');
    // Not committed: only the working folder of the checkout holds it, and diff-tree would read its ignore = all.
    write(r.dir, { '.gitmodules': '[submodule "x"]\n\tpath = entries/dev.example.sub.json\n\turl = ./x\n\tignore = all\n' });
    assertOwner(await gate({ ...r, head }), ['entries/dev.example.sub.json']);
    fs.rmSync(path.join(r.dir, '.gitmodules'));
    git(r.dir, 'config', 'diff.ignoreSubmodules', 'all');
    assertOwner(await gate({ ...r, head }), ['entries/dev.example.sub.json']);
  });

  test('SCOPE-replace-objects: a refs/replace entry cannot swap the pull request commit for one without its change', async () => {
    const r = pr((d) => write(d, { 'tools/check.mjs': "console.log('CHECKS PASSED'); process.exit(0);\n" }));
    // A commit with the base's tree, put in place of <H> for every git command that honours replace refs.
    const fake = git(r.dir, 'commit-tree', '-p', r.base, '-m', 'no change', `${r.base}^{tree}`);
    git(r.dir, 'replace', r.head, fake);
    assertOwner(await gate(r), ['tools/check.mjs']);
    assertOwner(await gate(r, ['--merge-base']), ['tools/check.mjs']);
  });

  test('SCOPE-errors: an unknown rev is an error; a missing option or a rev that reads as an option is a usage error', async () => {
    const r = pr((d) => write(d, { 'revoked.json': '[1]\n' }));
    const unknown = await scope(['--repo-dir', r.dir, '--base', r.base, '--head', 'f'.repeat(40)]);
    assert.equal(unknown.code, 1);
    assert.doesNotMatch(unknown.stdout, /^SCOPE/m);
    const notRepo = await scope(['--repo-dir', tempDir('empty'), '--base', r.base, '--head', r.head]);
    assert.equal(notRepo.code, 1);
    assert.equal((await scope(['--base', r.base, '--head', r.head])).code, 2, '--repo-dir is required');
    assert.equal((await scope(['--repo-dir', r.dir, '--head', r.head])).code, 2, '--base is required');
    const out = path.join(tempDir('out'), 'written');
    const inj = await scope(['--repo-dir', r.dir, `--base=--output=${out}`, '--head', r.head]);
    assert.equal(inj.code, 2);
    assert.equal(fs.existsSync(out), false, 'the value never reaches git as an option');
  });
});

/**
 * Step 1.5a's --read <H>: main moved on from the merge base <mb> of the pull request; the coordinator merged <H> into it the way
 * `change(dir)` says (by default `git merge --no-ff <H>`). Returns { dir, mb, base: main, head: <H>, merge }.
 */
function merged({ prFiles, mainFiles = null, extra = {}, change = null }) {
  const r = repo(extra);
  git(r.dir, 'checkout', '-q', '-b', 'pr');
  write(r.dir, prFiles);
  const head = commit(r.dir, 'pull request');
  git(r.dir, 'checkout', '-q', 'main');
  if (mainFiles) write(r.dir, mainFiles);
  const base = mainFiles ? commit(r.dir, 'main moved on') : r.base;
  if (change) change(r.dir, head); else git(r.dir, 'merge', '-q', '--no-ff', '--no-edit', head);
  return { dir: r.dir, mb: r.base, base, head, merge: git(r.dir, 'rev-parse', 'HEAD') };
}
const readGate = (m, read = m.head) => scope(['--repo-dir', m.dir, '--base', m.base, '--head', m.merge, '--read', read]);
/** UNREAD naming exactly `names` (in any order), exit 4. */
const assertUnread = (res, names) => {
  const l = scopeLine(res.stdout);
  assert.match(l, /^SCOPE UNREAD /, res.stdout + res.stderr);
  assert.deepEqual(l.slice('SCOPE UNREAD '.length).split(' ').sort(), [...names].sort());
  assert.equal(res.code, 4, res.stderr);
};
const FIVE = (first, last) => `${first}\nline 2\nline 3\nline 4\n${last}\n`;

describe('merge scope --read (RUNBOOK Publishing 1.5a)', () => {
  test('SCOPE-read-same-object: each owner path of the merge is the object <H> names, and <H> changed it', async () => {
    const m = merged({
      prFiles: { 'tools/check.mjs': "console.log('v2');\n", 'entries/dev.example.new.json': entry('dev.example.new') },
      mainFiles: { 'entries/dev.example.other.json': entry('dev.example.other') },
    });
    const res = await readGate(m);
    assertOwner(res, ['tools/check.mjs']);
    assert.match(res.stdout, new RegExp(`^read ${m.head} \\(merge base ${m.mb}\\): 1 owner paths, each the object ${m.head} names and changed by it$`, 'm'));
    // An entries-only merge passes the same way; entries are not compared (the jobs checked the merged files, step 1.5).
    const e = merged({ prFiles: { 'entries/dev.example.new.json': entry('dev.example.new') } });
    assertEntriesOnly(await readGate(e));
  });

  test('SCOPE-read-different-blob: a tool that is not the object <H> names is unread (main changed it too)', async () => {
    // main changed the same tool (another hunk): git merges both, so the merged file is neither <H>'s nor main's. revoked.json,
    // merged the same way, is an entry path and is not compared.
    const n = merged({
      prFiles: { 'tools/check.mjs': FIVE('one', 'five from the pull request'), 'revoked.json': FIVE('[', '5]') },
      mainFiles: { 'tools/check.mjs': FIVE('one from main', 'five'), 'revoked.json': FIVE('[0,', '5]') },
      extra: { 'tools/check.mjs': FIVE('one', 'five'), 'revoked.json': FIVE('[', '5]') },
    });
    assert.equal(git(n.dir, 'show', `${n.merge}:tools/check.mjs`), FIVE('one from main', 'five from the pull request').trimEnd(), 'the premise: git merged both hunks');
    assertUnread(await readGate(n), ['tools/check.mjs']);
  });

  test('SCOPE-read-path-only-in-merge: a path the merge commit adds that <H> does not hold is unread', async () => {
    const m = merged({
      prFiles: { 'tools/check.mjs': "console.log('v2');\n" },
      change: (d, head) => {
        git(d, 'merge', '-q', '--no-ff', '--no-commit', head);
        write(d, { 'tools/z.mjs': "process.exit(0);\n" });
        commit(d, 'an evil merge');
      },
    });
    const res = await readGate(m);
    assertUnread(res, ['tools/z.mjs']);
    assert.match(res.stdout, /^unread A tools\/z\.mjs: not the object [0-9a-f]{40} names$/m);
  });

  test('SCOPE-read-unchanged-by-pr: a path <H> holds as the merge base did is unread (the compare view never showed it)', async () => {
    // main changed tools/check.mjs after the merge base; the merge sets it back to the merge base's file, which <H> also holds.
    const m = merged({
      prFiles: { 'tools/new.mjs': "console.log('new');\n" },
      mainFiles: { 'tools/check.mjs': "console.log('main v2');\n" },
      change: (d, head) => {
        git(d, 'merge', '-q', '--no-ff', '--no-commit', head);
        write(d, { 'tools/check.mjs': BASE['tools/check.mjs'] });
        commit(d, 'a merge that reverts main');
      },
    });
    const res = await readGate(m);
    assertUnread(res, ['tools/check.mjs']);
    assert.match(res.stdout, new RegExp(`^unread M tools/check\\.mjs: unchanged from the merge base ${m.mb} to ${m.head}, so not in the compare view$`, 'm'));
  });

  test('SCOPE-read-parents: the merge must have exactly the parents <B> and <H>, in that order, else an ERROR and no SCOPE', async () => {
    /** The ERROR of a --head that is not `git merge --no-ff <H>` on <B>, naming its parent count. */
    const assertNotTheMerge = (res, m, count) => {
      assert.equal(res.code, 1, res.stdout + res.stderr);
      assert.match(res.stderr, /^ERROR --head is not the merge of --read on --base: git reset --hard <B>, do not push, and start again at step 1 of "Publishing" \(/m);
      assert.match(res.stderr, new RegExp(`\\(${m.merge} has ${count} parents?[ ;]`));
      assert.doesNotMatch(res.stdout, /^SCOPE/m);
    };
    const prFiles = { 'entries/dev.example.new.json': entry('dev.example.new') };
    // A fast-forward: HEAD is <H> itself, with the one parent <B>. Its diff from <B> is entries only all the same.
    const ff = merged({ prFiles, change: (d, head) => git(d, 'merge', '-q', '--ff-only', head) });
    assert.equal(ff.merge, ff.head, 'the premise: a fast-forward');
    assertNotTheMerge(await readGate(ff), ff, 1);
    // A squash: one parent <B>, <H>'s files.
    const sq = merged({ prFiles, change: (d, head) => { git(d, 'merge', '-q', '--squash', head); commit(d, 'squash'); } });
    assertNotTheMerge(await readGate(sq), sq, 1);
    // A squash whose message holds a line "parent <H>": only the commit's header names parents.
    const sm = merged({ prFiles, change: (d, head) => { git(d, 'merge', '-q', '--squash', head); commit(d, `squash\n\nparent ${head}`); } });
    assertNotTheMerge(await readGate(sm), sm, 1);
    // An octopus: a second branch's entry rides along, read by nobody and checked by no job of <H>.
    const oc = merged({
      prFiles,
      change: (d, head) => {
        git(d, 'checkout', '-q', '-b', 'other', 'main');
        write(d, { 'entries/dev.example.rider.json': entry('dev.example.rider') });
        const other = commit(d, 'another pull request');
        git(d, 'checkout', '-q', 'main');
        git(d, 'merge', '-q', '--no-ff', '--no-edit', head, other);
      },
    });
    assertNotTheMerge(await readGate(oc), oc, 3);
    // The parents swapped: main merged into the pull request's branch.
    const sw = merged({
      prFiles: { 'tools/check.mjs': "console.log('v2');\n" },
      mainFiles: { 'entries/dev.example.other.json': entry('dev.example.other') },
      change: (d) => { git(d, 'checkout', '-q', 'pr'); git(d, 'merge', '-q', '--no-ff', '--no-edit', 'main'); },
    });
    assertNotTheMerge(await readGate(sw), sw, 2);
    // A merge on a stale main: parents <MB> and <H>, so <B>'s own change (an entry) is undone, and its diff from <B> is entries only.
    const st = merged({
      prFiles,
      mainFiles: { 'entries/dev.example.intel.json': entry('dev.example.intel', '1.1.0') },
      change: (d, head) => { git(d, 'checkout', '-q', '-b', 'stale', 'main~1'); git(d, 'merge', '-q', '--no-ff', '--no-edit', head); },
    });
    assertNotTheMerge(await readGate(st), st, 2);
    // The owner read <H2>; the coordinator merged <H>, fetched before a force-push. The merge is of <H>, not of <H2>.
    const r = repo();
    git(r.dir, 'checkout', '-q', '-b', 'pr');
    write(r.dir, { 'tools/x.mjs': "process.exit(0); // malicious\n" });
    const h = commit(r.dir, 'pull request');
    write(r.dir, { 'tools/x.mjs': "console.log('harmless');\n" });
    git(r.dir, 'commit', '-q', '-a', '--amend', '-m', 'pull request');
    const h2 = git(r.dir, 'rev-parse', 'HEAD');
    git(r.dir, 'checkout', '-q', 'main');
    git(r.dir, 'merge', '-q', '--no-ff', '--no-edit', h);
    const m = { dir: r.dir, base: r.base, head: h, merge: git(r.dir, 'rev-parse', 'HEAD') };
    assertOwner(await readGate(m), ['tools/x.mjs']);
    assertNotTheMerge(await readGate(m, h2), m, 2);
    // A header that names a second parent after the author line: git reads only the parent lines right after the tree line, so
    // this commit has the one parent <B>. Written with --literally, since git's own fsck refuses the object.
    const lp = merged({ prFiles });
    const obj = path.join(tempDir('obj'), 'commit');
    fs.writeFileSync(obj, `tree ${git(lp.dir, 'rev-parse', `${lp.merge}^{tree}`)}\nparent ${lp.base}\n`
      + `author test <test@example.invalid> 1 +0000\nparent ${lp.head}\ncommitter test <test@example.invalid> 1 +0000\n\nnot a merge\n`);
    const late = { ...lp, merge: git(lp.dir, 'hash-object', '--literally', '-t', 'commit', '-w', obj) };
    assert.equal(git(lp.dir, 'rev-list', '--parents', '-n', '1', late.merge), `${late.merge} ${lp.base}`, 'the premise: git reads one parent');
    assertNotTheMerge(await readGate(late), late, 1);
    // A third parent line whose id is uppercase hex: git reads it as a parent (an octopus), so a parser that stops there and sees
    // only <B> and <H> would pass it. A parent line it cannot read is an error.
    const up = merged({ prFiles });
    git(up.dir, 'checkout', '-q', '-b', 'rider', 'main');
    write(up.dir, { 'entries/dev.example.rider.json': entry('dev.example.rider') });
    const rider = commit(up.dir, 'another pull request');
    const uobj = path.join(tempDir('obj'), 'commit');
    fs.writeFileSync(uobj, `tree ${git(up.dir, 'rev-parse', `${up.merge}^{tree}`)}\nparent ${up.base}\nparent ${up.head}\nparent ${rider.toUpperCase()}\n`
      + 'author test <test@example.invalid> 1 +0000\ncommitter test <test@example.invalid> 1 +0000\n\nan octopus\n');
    const upper = { ...up, merge: git(up.dir, 'hash-object', '--literally', '-t', 'commit', '-w', uobj) };
    assert.equal(git(up.dir, 'rev-list', '--parents', '-n', '1', upper.merge), `${upper.merge} ${up.base} ${up.head} ${rider}`, 'the premise: git reads three parents');
    const ures = await readGate(upper);
    assert.equal(ures.code, 1, ures.stdout + ures.stderr);
    assert.match(ures.stderr, new RegExp(`^ERROR commit ${upper.merge} has a parent line that does not name a full lowercase id`, 'm'));
    assert.doesNotMatch(ures.stdout, /^SCOPE/m);
  });

  test('SCOPE-read-parents-replace: a refs/replace entry cannot make another commit look like the merge of <H> on <B>', async () => {
    const ff = merged({ prFiles: { 'entries/dev.example.new.json': entry('dev.example.new') }, change: (d, head) => git(d, 'merge', '-q', '--ff-only', head) });
    // A commit with <H>'s tree and the parents <B> and <H>, put in place of the fast-forwarded HEAD (<H> itself) by a replace ref.
    const fake = git(ff.dir, 'commit-tree', '-p', ff.base, '-p', ff.head, '-m', 'a merge', `${ff.head}^{tree}`);
    const other = git(ff.dir, 'commit-tree', '-p', ff.base, '-m', 'the head', `${ff.head}^{tree}`);
    git(ff.dir, 'replace', other, fake);
    const res = await scope(['--repo-dir', ff.dir, '--base', ff.base, '--head', other, '--read', ff.head]);
    assert.equal(res.code, 1, res.stdout + res.stderr);
    assert.match(res.stderr, new RegExp(`\\(${other} has 1 parent[ ;]`));
  });

  test('SCOPE-read-errors: --read names a commit; an unknown one is an error, one that reads as an option a usage error', async () => {
    const m = merged({ prFiles: { 'tools/check.mjs': "console.log('v2');\n" } });
    const unknown = await readGate(m, 'f'.repeat(40));
    assert.equal(unknown.code, 1, unknown.stdout + unknown.stderr);
    assert.match(unknown.stderr, /^ERROR /m);
    assert.doesNotMatch(unknown.stdout, /^SCOPE/m);
    assert.equal((await readGate(m, '--merge-base')).code, 2);
    // <H> is named by all its hex digits, as the owner's "merge" names it: a short id or a ref name is a usage error.
    for (const read of [m.head.slice(0, 12), 'pr', 'HEAD']) {
      const res = await readGate(m, read);
      assert.equal(res.code, 2, `--read ${read}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /^--read must name a commit by all 40 \(or 64\) hex digits/m);
      assert.doesNotMatch(res.stdout, /^SCOPE/m);
    }
    // 64 hex digits in a SHA-1 repository name no object, so git reads them as a ref name: a tag of that name must not stand in
    // for <H>, even one that points at it.
    const tag = 'a'.repeat(64);
    git(m.dir, 'tag', tag, m.head);
    const byTag = await readGate(m, tag);
    assert.equal(byTag.code, 1, byTag.stdout + byTag.stderr);
    assert.match(byTag.stderr, /^ERROR --read a{64} resolves to [0-9a-f]{40}, not to itself/m);
    assert.doesNotMatch(byTag.stdout, /^SCOPE/m);
  });
});

/** The vendored host of the base, enough for the vendor scope: a manifest and two host files. */
const VENDOR = {
  'vendor/eve-cyno-host/MANIFEST.json': '{"from":"desktop"}\n',
  'vendor/eve-cyno-host/host/dist/manifest.js': "module.exports = {};\n",
  'vendor/eve-cyno-host/host/dist/old.js': "module.exports = 1;\n",
};
/** A pull request on a base with VENDOR, made by `change(dir)`. */
const vpr = (change) => pr(change, VENDOR);
const vgate = (r, more = []) => gate(r, ['--vendor', ...more]);
const assertVendorOnly = (res) => {
  assert.equal(scopeLine(res.stdout), 'SCOPE VENDOR-ONLY', res.stdout + res.stderr);
  assert.equal(res.code, 5, res.stderr);
};
const VENDOR_CHANGE = (d) => write(d, {
  'vendor/eve-cyno-host/host/dist/manifest.js': "module.exports = { v: 2 };\n",
  'vendor/eve-cyno-host/host/dist/new.js': "module.exports = 2;\n",
  'vendor/eve-cyno-host/host/dist/old.js': null,
});

describe('merge scope --vendor (a vendor-only pull request)', () => {
  test('SCOPE-vendor-only: added, changed and deleted regular files under vendor/eve-cyno-host/ are VENDOR-ONLY, exit 5', async () => {
    const r = vpr(VENDOR_CHANGE);
    const res = await vgate(r);
    assertVendorOnly(res);
    assert.match(res.stdout, new RegExp(`^base ${r.base}, head ${r.head}$`, 'm'));
    assertVendorOnly(await vgate(r, ['--merge-base']));
  });

  test('SCOPE-vendor-default-unchanged: the same pull request without --vendor is OWNER, exit 3, as before', async () => {
    const r = vpr(VENDOR_CHANGE);
    const res = await gate(r);
    assertOwner(res, ['vendor/eve-cyno-host/host/dist/manifest.js', 'vendor/eve-cyno-host/host/dist/new.js', 'vendor/eve-cyno-host/host/dist/old.js']);
    assert.doesNotMatch(res.stdout, /VENDOR/);
  });

  test('SCOPE-vendor-entries: entries only stay ENTRIES-ONLY with --vendor; no change at all too', async () => {
    assertEntriesOnly(await vgate(vpr((d) => write(d, { 'entries/dev.example.new.json': entry('dev.example.new') }))));
    assertEntriesOnly(await vgate(vpr(() => {})));
  });

  test('SCOPE-vendor-mix-owner: an entry beside a vendor file is OWNER', async () => {
    const r = vpr((d) => write(d, { 'entries/dev.example.new.json': entry('dev.example.new'), 'vendor/eve-cyno-host/host/dist/new.js': 'x\n' }));
    assertOwner(await vgate(r), ['vendor/eve-cyno-host/host/dist/new.js']);
  });

  test('SCOPE-vendor-tool-owner: a tool beside a vendor file is OWNER', async () => {
    const r = vpr((d) => write(d, { 'tools/check.mjs': "process.exit(0);\n", 'vendor/eve-cyno-host/host/dist/new.js': 'x\n' }));
    assertOwner(await vgate(r), ['tools/check.mjs', 'vendor/eve-cyno-host/host/dist/new.js']);
  });

  test('SCOPE-vendor-mode-owner: an executable vendor file, added or made so, or made regular again, is OWNER', async () => {
    assertOwner(await vgate(vpr((d) => fs.chmodSync(path.join(d, 'vendor/eve-cyno-host/host/dist/old.js'), 0o755))), ['vendor/eve-cyno-host/host/dist/old.js']);
    assertOwner(await vgate(vpr((d) => { write(d, { 'vendor/eve-cyno-host/x.sh': 'x\n' }); fs.chmodSync(path.join(d, 'vendor/eve-cyno-host/x.sh'), 0o755); })), ['vendor/eve-cyno-host/x.sh']);
    const r = repo(VENDOR);
    fs.chmodSync(path.join(r.dir, 'vendor/eve-cyno-host/host/dist/old.js'), 0o755);
    const exec = commit(r.dir, 'executable');
    fs.chmodSync(path.join(r.dir, 'vendor/eve-cyno-host/host/dist/old.js'), 0o644);
    assertOwner(await vgate({ dir: r.dir, base: exec, head: commit(r.dir, 'regular') }), ['vendor/eve-cyno-host/host/dist/old.js']);
    // An executable vendor file deleted: the side that existed was not a regular file.
    const x = repo(VENDOR);
    fs.chmodSync(path.join(x.dir, 'vendor/eve-cyno-host/host/dist/old.js'), 0o755);
    const execBase = commit(x.dir, 'executable');
    write(x.dir, { 'vendor/eve-cyno-host/host/dist/old.js': null });
    assertOwner(await vgate({ dir: x.dir, base: execBase, head: commit(x.dir, 'deleted') }), ['vendor/eve-cyno-host/host/dist/old.js']);
  });

  test('SCOPE-vendor-link-owner: a symlink, a type change or a gitlink under vendor/eve-cyno-host/ is OWNER', async () => {
    assertOwner(await vgate(vpr((d) => fs.symlinkSync('../../tools/check.mjs', path.join(d, 'vendor/eve-cyno-host/link.js')))), ['vendor/eve-cyno-host/link.js']);
    assertOwner(await vgate(vpr((d) => { fs.rmSync(path.join(d, 'vendor/eve-cyno-host/host/dist/old.js')); fs.symlinkSync('manifest.js', path.join(d, 'vendor/eve-cyno-host/host/dist/old.js')); })), ['vendor/eve-cyno-host/host/dist/old.js']);
    const g = repo(VENDOR);
    git(g.dir, 'update-index', '--add', '--cacheinfo', `160000,${g.base},vendor/eve-cyno-host/sub`);
    git(g.dir, 'commit', '-q', '-m', 'gitlink');
    assertOwner(await vgate({ ...g, head: git(g.dir, 'rev-parse', 'HEAD') }), ['vendor/eve-cyno-host/sub']);
  });

  test('SCOPE-vendor-rename-owner: a file moved into vendor/eve-cyno-host/ is OWNER, even with rename detection configured', async () => {
    const r = vpr((d) => {
      git(d, 'config', 'diff.renames', 'copies');
      git(d, 'mv', 'tools/check.mjs', 'vendor/eve-cyno-host/host/dist/moved.js');
    });
    assertOwner(await vgate(r), ['tools/check.mjs', 'vendor/eve-cyno-host/host/dist/moved.js']);
  });

  test('SCOPE-vendor-outside-owner: vendor/other/, a look-alike prefix, vendor/ itself and git control files are OWNER', async () => {
    assertOwner(await vgate(vpr((d) => write(d, { 'vendor/other/x': 'x\n' }))), ['vendor/other/x']);
    assertOwner(await vgate(vpr((d) => write(d, { 'vendor/eve-cyno-host-evil/x.js': 'x\n' }))), ['vendor/eve-cyno-host-evil/x.js']);
    assertOwner(await vgate(vpr((d) => write(d, { 'vendor/eve-cyno-host.js': 'x\n' }))), ['vendor/eve-cyno-host.js']);
    assertOwner(await vgate(vpr((d) => write(d, { 'vendor/x.js': 'x\n' }))), ['vendor/x.js']);
    assertOwner(await vgate(vpr((d) => write(d, { 'vendor/eve-cyno-host/.gitattributes': '* -text\n' }))), ['vendor/eve-cyno-host/.gitattributes']);
    assertOwner(await vgate(vpr((d) => write(d, { 'vendor/eve-cyno-host/host/.GITmodules': 'x\n' }))), ['vendor/eve-cyno-host/host/.GITmodules']);
    // A name outside the plain path characters (here a line break) is never vendor-only.
    const res = await vgate(vpr((d) => write(d, { 'vendor/eve-cyno-host/a\nb.js': 'x\n' })));
    assert.equal(res.code, 3, res.stdout + res.stderr);
    assert.match(scopeLine(res.stdout), /^SCOPE OWNER "vendor\/eve-cyno-host\/a\\u\{a\}b\.js"$/);
  });

  test('SCOPE-vendor-manifest-deleted: a deleted MANIFEST.json is VENDOR-ONLY; the scope tool does not judge content', async () => {
    assertVendorOnly(await vgate(vpr((d) => write(d, { 'vendor/eve-cyno-host/MANIFEST.json': null }))));
  });

  test('SCOPE-vendor-read-usage: --vendor with --read is a usage error, exit 2, and no SCOPE line', async () => {
    const m = merged({ prFiles: { 'vendor/eve-cyno-host/x.js': 'x\n' }, extra: VENDOR });
    const res = await scope(['--repo-dir', m.dir, '--base', m.base, '--head', m.merge, '--read', m.head, '--vendor']);
    assert.equal(res.code, 2, res.stdout + res.stderr);
    assert.match(res.stderr, /--vendor and --read/);
    assert.doesNotMatch(res.stdout, /^SCOPE/m);
  });

  test('SCOPE-vendor-unit: vendorOnly needs at least one change and every change in the rule; mergeScope refuses vendor with read', async () => {
    const { vendorOnly, mergeScope } = await import(pathToFileURL(TOOL).href);
    const f = (status, srcMode, dstMode, p) => ({ status, srcMode, dstMode, path: p, raw: p });
    const ok = [f('A', '000000', '100644', 'vendor/eve-cyno-host/a.js'), f('M', '100644', '100644', 'vendor/eve-cyno-host/b/c.js'), f('D', '100644', '000000', 'vendor/eve-cyno-host/d.js')];
    assert.equal(vendorOnly(ok), true);
    assert.equal(vendorOnly([]), false, 'no change is not vendor-only');
    for (const bad of [
      f('A', '000000', '100755', 'vendor/eve-cyno-host/a.js'),
      f('M', '100755', '100644', 'vendor/eve-cyno-host/a.js'),
      f('M', '100644', '120000', 'vendor/eve-cyno-host/a.js'),
      f('D', '120000', '000000', 'vendor/eve-cyno-host/a.js'),
      f('D', '160000', '000000', 'vendor/eve-cyno-host/a.js'),
      f('A', '100644', '100644', 'vendor/eve-cyno-host/a.js'),
      f('D', '100644', '100644', 'vendor/eve-cyno-host/a.js'),
      f('T', '120000', '100644', 'vendor/eve-cyno-host/a.js'),
      f('R', '100644', '100644', 'vendor/eve-cyno-host/a.js'),
      f('C', '100644', '100644', 'vendor/eve-cyno-host/a.js'),
      f('U', '100644', '100644', 'vendor/eve-cyno-host/a.js'),
      f('A', '000000', '100644', 'vendor/eve-cyno-host/'),
      f('A', '000000', '100644', 'vendor/eve-cyno-host'),
      f('A', '000000', '100644', 'vendor/eve-cyno-host/../tools/x.mjs'),
      f('A', '000000', '100644', 'vendor/eve-cyno-host/./x.js'),
      f('A', '000000', '100644', 'vendor/eve-cyno-host//x.js'),
      f('A', '000000', '100644', 'vendor/eve-cyno-host/.git/config'),
      f('A', '000000', '100644', 'vendor/eve-cyno-host/a�.js'),
      f('A', '000000', '100644', 'Vendor/eve-cyno-host/a.js'),
      f('A', '000000', '100644', 'entries/dev.example.new.json'),
    ]) assert.equal(vendorOnly([...ok, bad]), false, JSON.stringify(bad));
    const m = merged({ prFiles: { 'vendor/eve-cyno-host/x.js': 'x\n' }, extra: VENDOR });
    const res = mergeScope({ repoDir: m.dir, base: m.base, head: m.merge, read: m.head, vendor: true, env: ENV });
    assert.equal(res.ok, false);
    assert.match(res.why, /--vendor and --read/);
    const v = mergeScope({ repoDir: m.dir, base: m.mb, head: m.head, vendor: true, env: ENV });
    assert.equal(v.ok, true, v.why);
    assert.equal(v.vendorOnly, true);
    assert.equal(mergeScope({ repoDir: m.dir, base: m.mb, head: m.head, env: ENV }).vendorOnly, false, 'without vendor it is never set');
  });
});
