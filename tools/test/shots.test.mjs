// Tests SH-*: screenshots in entry versions (SHOTS D2-D4, D9; tools/lib/entries.mjs): the schema, the path and URL checks over the
// vendored host's shotPathOk and shotUrlOf, the host's shotsProblem on the built catalog version, the repo byte policy (C19), C8 on a
// merged version, C9 mirror names of shots, and the index-build mapping. The rules are the vendored host's; this file copies none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkEntry, checkVersionRules, checkMirrorName, checkCatalogMirrors, shotMirrorUrl, toListing, toIndexSource, MARKET_URL_PREFIX,
  SHOT_POLICY_BYTES,
} from '../lib/entries.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const I = require(path.join(ROOT, 'vendor', 'eve-cyno-host', 'host', 'dist', 'market', 'indexformat.js'));

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);
const SHOT_D = 'd'.repeat(64);
const SHOT_E = 'e'.repeat(64);
const SHOT_F = 'f'.repeat(64);

const shot = (path, sha, extra = {}) => ({ path, caption: 'The intel board', width: 1280, height: 800, size: 90_000, sha256: sha, ...extra });
const version = (v, sha, extra = {}) => ({
  version: v, released: '2026-12-01', changes: 'Faster.',
  url: `https://downloads.eve-cyno.dev/plugins/dev.example.intel/${v}/intel-${v}.zip`, sha256: sha, size: 1234,
  engines: '^1.20.0', permissions: { characters: 'selected', network: ['https://api.example.com'] }, ...extra,
});
const entry = (over = {}) => ({
  schema: 1, id: 'dev.example.intel', type: 'plugin', name: 'Intel Board', author: 'Example Author', summary: 'Intel reports on a map',
  description: 'Reads chat logs.', categories: ['intel'], source: 'https://github.com/example/intel',
  maintainers: ['example-login'], versions: [version('1.1.0', SHA_B), version('1.0.0', SHA_A)], ...over,
});
const withShots = (shots, v = '1.1.0', sha = SHA_B, extra = {}) => entry({ versions: [version(v, sha, { screenshots: shots, ...extra }), version('1.0.0', SHA_A)] });
const theme = (shots) => ({
  schema: 1, id: 'dev.example.darkish', type: 'theme', name: 'Darkish', author: 'Example Author', summary: 'A dark theme',
  description: '', categories: ['themes'], source: 'https://github.com/example/darkish',
  versions: [{
    version: '1.0.0', released: '2026-12-01', changes: '', url: 'https://downloads.eve-cyno.dev/plugins/dev.example.darkish/1.0.0/d.zip',
    sha256: SHA_A, size: 99, ...(shots ? { screenshots: shots } : {}),
  }],
});
const has = (list, check, re) => list.some(p => p.check === check && (re ? re.test(p.message) : true));
const show = (list) => JSON.stringify(list);

describe('SH schema', () => {
  test('SH-schema-max: the schema caps screenshots at the host SHOT_MAX', () => {
    const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas', 'entry.v1.json'), 'utf8'));
    const caps = [];
    const walk = (n) => { if (n && typeof n === 'object') for (const [k, v] of Object.entries(n)) { if (k === 'screenshots' && v?.maxItems !== undefined) caps.push(v.maxItems); walk(v); } };
    walk(schema);
    assert.ok(caps.length > 0, 'the schema has a screenshots maxItems');
    assert.deepEqual(caps, caps.map(() => I.SHOT_MAX));
  });
  test('SH-ok: one and five shots pass, with and without the shots/ prefix', () => {
    assert.deepEqual(checkEntry(withShots([shot('shots/board.webp', SHOT_D)])), []);
    const five = ['a', 'b', 'c', 'd', 'e'].map((n, i) => shot(`shots/${n}.png`, String(i + 1).repeat(64)));
    assert.deepEqual(checkEntry(withShots(five)), []);
    assert.deepEqual(checkEntry(withShots([shot('board.png', SHOT_D)])), []);
  });
  test('SH-empty: an empty list is refused (leave the key out instead)', () => {
    assert.ok(has(checkEntry(withShots([])), 'C1', /screenshots/), show(checkEntry(withShots([]))));
  });
  test('SH-six: six items are refused', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((n, i) => shot(`shots/${n}.png`, String(i + 1).repeat(64)));
    const r = checkEntry(withShots(six));
    assert.ok(has(r, 'C1', /screenshots/), show(r));
  });
  test('SH-keys: exactly the six keys, each of its type', () => {
    for (const k of ['path', 'caption', 'width', 'height', 'size', 'sha256']) {
      const s = shot('shots/a.png', SHOT_D); delete s[k];
      assert.ok(has(checkEntry(withShots([s])), 'C1', /schema/), `missing ${k}`);
    }
    assert.ok(has(checkEntry(withShots([shot('shots/a.png', SHOT_D, { url: 'https://x.example/a.png' })])), 'C1', /schema.*url/), 'an extra key');
    for (const [k, v] of [['path', 5], ['caption', 5], ['width', '1280'], ['height', 1.5], ['size', '9'], ['sha256', 7]]) {
      assert.ok(has(checkEntry(withShots([shot('shots/a.png', SHOT_D, { [k]: v })])), 'C1', /schema/), `${k} ${JSON.stringify(v)}`);
    }
    assert.ok(has(checkEntry(withShots('shots/a.png')), 'C1', /schema/), 'not a list');
  });
});

describe('SH path and URL', () => {
  test('SH-path-cases: every path case of Task 4A.2 is refused, no throw', () => {
    const bad = ['../a.png', 'shots/../a.png', '/a.png', 'https://x/a.png', 'Shots/a.png', 'a.PNG', 'a.png?x', '%2e%2e/a.png',
      'shots/sub/a.png', `${'a'.repeat(62)}.png`, '.png', '', 'a.jpg', 'a.png '];
    for (const p of bad) {
      const r = checkEntry(withShots([shot(p, SHOT_D)]));
      assert.ok(has(r, 'C1', /screenshots\[0\]\.path .* is not a screenshot path/), `${JSON.stringify(p)}: ${show(r)}`);
    }
    assert.deepEqual(checkEntry(withShots([shot(`${'a'.repeat(61)}.png`, SHOT_D)])), [], 'a 61-character name is the longest');
  });
  test('SH-github: a GitHub release asset URL with a bare name passes', () => {
    const e = entry({
      versions: [version('1.1.0', SHA_B, {
        url: 'https://github.com/example/intel/releases/download/v1.1.0/intel-1.1.0.zip', screenshots: [shot('board.webp', SHOT_D)],
      }), version('1.0.0', SHA_A)],
    });
    assert.deepEqual(checkEntry(e), []);
  });
  test('SH-derived-url: an archive URL that passes but whose shot URL does not is refused', () => {
    // 2,048 characters exactly: the archive URL passes urlProblem, the shot URL resolved against it (a longer last segment) does not.
    const head = 'https://downloads.example.com/';
    const url = `${head}${'x'.repeat(2048 - head.length - 6)}/a.zip`;
    assert.equal(url.length, 2048);
    const e = entry({ versions: [version('1.1.0', SHA_B, { url, screenshots: [shot('shots/a-long-name.webp', SHOT_D)] }), version('1.0.0', SHA_A)] });
    const r = checkEntry(e);
    assert.ok(has(r, 'C1', /screenshots\[0\]\.path.*2048/), show(r));
    assert.ok(!has(r, 'C1', /1\.1\.0: url /), 'the archive URL itself passes');
  });
  test('SH-dup-path: two items of one version may not share a path', () => {
    const r = checkEntry(withShots([shot('shots/a.png', SHOT_D), shot('shots/a.png', SHOT_E)]));
    assert.ok(has(r, 'C1', /screenshots\[1\]\.path.*twice/), show(r));
  });
  test('SH-dup-sha: two items of one version may not share a sha256', () => {
    const r = checkEntry(withShots([shot('shots/a.png', SHOT_D), shot('shots/b.png', SHOT_D)]));
    assert.ok(has(r, 'C1', /screenshots\[1\]\.sha256.*twice/), show(r));
  });
  test('SH-shared-across-versions: the same file in two versions is legal (D3)', () => {
    const e = entry({ versions: [version('1.1.0', SHA_B, { screenshots: [shot('shots/a.png', SHOT_D)] }), version('1.0.0', SHA_A, { screenshots: [shot('shots/a.png', SHOT_D)] })] });
    assert.deepEqual(checkEntry(e), []);
  });
});

describe('SH host rules on the built catalog version', () => {
  test('SH-host-limits: the host shotsProblem names the field (side, pixels, size, caption)', () => {
    for (const [extra, field] of [
      [{ width: 319 }, 'width'], [{ height: 2561 }, 'height'], [{ width: 2560, height: 2560 }, 'pixels'],
      [{ size: 1_048_577 }, 'size'], // C19 too, and the host check still runs
      [{ caption: 'x'.repeat(121) }, 'caption'],
      [{ caption: '' }, 'caption'],
      [{ caption: 'two\nlines' }, 'caption'],
      [{ sha256: 'D'.repeat(64) }, 'sha256'],
    ]) {
      const r = checkEntry(withShots([shot('shots/a.png', SHOT_D, extra)]));
      assert.ok(has(r, 'C1', new RegExp(`shotsProblem.*screenshots\\[0\\]\\.${field}`)), `${JSON.stringify(extra)}: ${show(r)}`);
    }
  });
  test('SH-host-edges: each limit at its edge passes', () => {
    for (const extra of [{ width: 320, height: 320 }, { width: 2560, height: 1638 }, { size: SHOT_POLICY_BYTES }, { caption: 'x'.repeat(120) }]) {
      assert.deepEqual(checkEntry(withShots([shot('shots/a.png', SHOT_D, extra)])), [], JSON.stringify(extra));
    }
  });
  test('SH-unlisted: the shots of an unlisted version are read by the host too', () => {
    const e = entry({ versions: [version('1.1.0', SHA_B), version('1.0.0', SHA_A, { unlisted: true, screenshots: [shot('shots/a.png', SHOT_D, { width: 10 })] })] });
    assert.ok(has(checkEntry(e), 'C1', /screenshots\[0\]\.width/));
  });
});

describe('SH C19 repo byte policy', () => {
  test('SH-policy: 307,200 bytes pass, 307,201 are refused as a repo policy', () => {
    assert.equal(SHOT_POLICY_BYTES, 307_200);
    assert.deepEqual(checkEntry(withShots([shot('shots/a.png', SHOT_D, { size: 307_200 })])), []);
    const r = checkEntry(withShots([shot('shots/a.png', SHOT_D, { size: 307_201 })]));
    assert.ok(has(r, 'C19', /screenshots\[0\].*307201.*repo policy.*307200/), show(r));
    const both = checkEntry(withShots([shot('A.png', SHOT_D, { size: 307_201 })]));
    assert.ok(has(both, 'C1', /path/) && has(both, 'C19', /repo policy/), `a path refusal and the policy are both reported: ${show(both)}`);
  });
});

describe('SH C8', () => {
  test('SH-c8: shots added to a merged version fail C8 (D9), shots on a new version pass', () => {
    const base = entry();
    const head = entry({ versions: [version('1.1.0', SHA_B, { screenshots: [shot('shots/a.png', SHOT_D)] }), version('1.0.0', SHA_A)] });
    assert.ok(has(checkVersionRules(head, base), 'C8', /1\.1\.0: screenshots of a merged version never changes/));
    const added = entry({ versions: [version('1.2.0', SHA_C, { screenshots: [shot('shots/a.png', SHOT_D)] }), ...base.versions] });
    assert.deepEqual(checkVersionRules(added, base), []);
    const changed = structuredClone(head); changed.versions[0].screenshots[0].caption = 'Another';
    assert.ok(has(checkVersionRules(changed, head), 'C8', /screenshots of a merged version never changes/));
  });
});

describe('SH theme', () => {
  test('SH-theme: a theme version may carry shots, in the listing and the source', () => {
    const t = theme([shot('shots/dark.webp', SHOT_D)]);
    assert.deepEqual(checkEntry(t), []);
    assert.deepEqual(toListing(t).versions[0].screenshots, [
      { url: `${MARKET_URL_PREFIX}shots/${SHOT_D}.webp`, sha256: SHOT_D, size: 90_000, width: 1280, height: 800, caption: 'The intel board' },
    ]);
    const v = toIndexSource([t], [], () => 'a.zip', (sha, ext) => `shots/${sha}.${ext}`).plugins[0].versions[0];
    assert.equal(v.screenshots.length, 1);
    assert.ok(has(checkEntry(theme([shot('shots/dark.webp', SHOT_D, { height: 1 })])), 'C1', /height/));
  });
});

describe('SH C9 mirror names', () => {
  test('SH-c9-ok: shots/<sha>.<png|webp> is a shot mirror name', () => {
    assert.equal(shotMirrorUrl(SHOT_D, 'webp'), `${MARKET_URL_PREFIX}shots/${SHOT_D}.webp`);
    assert.equal(checkMirrorName(shotMirrorUrl(SHOT_D, 'png'), SHOT_D, 'shot'), null);
    assert.equal(checkMirrorName(shotMirrorUrl(SHOT_D, 'webp'), SHOT_D, 'shot'), null);
  });
  test('SH-c9-wrong: any other name is refused, and an archive and a shot name never stand for each other', () => {
    for (const u of [`${MARKET_URL_PREFIX}shots/${SHOT_E}.png`, `${MARKET_URL_PREFIX}shots/${SHOT_D}.jpg`, `${MARKET_URL_PREFIX}shots/${SHOT_D}.PNG`,
      `${MARKET_URL_PREFIX}archives/${SHOT_D}.zip`, `${MARKET_URL_PREFIX}archives/${SHOT_D}.png`, `https://evil.example/v1/shots/${SHOT_D}.png`, 5, undefined]) {
      assert.match(checkMirrorName(u, SHOT_D, 'shot') ?? '', /mirror/, String(u));
    }
    assert.match(checkMirrorName(shotMirrorUrl(SHOT_D, 'png'), SHOT_D) ?? '', /mirror/, 'a shot name is not an archive name');
  });
  test('SH-c9-kind: an unknown kind throws instead of falling back to the archive rule', () => {
    assert.throws(() => checkMirrorName(shotMirrorUrl(SHOT_D, 'png'), SHOT_D, 'shots'), /kind/);
    assert.throws(() => checkMirrorName(shotMirrorUrl(SHOT_D, 'png'), SHOT_D, null), /kind/);
  });
  test('SH-c9-catalog: the listing carries shot mirror URLs; a tampered one is named by id and version', () => {
    const l = toListing(withShots([shot('shots/a.png', SHOT_D), shot('b.webp', SHOT_E)]));
    assert.deepEqual(l.versions[0].screenshots.map(s => s.url), [shotMirrorUrl(SHOT_D, 'png'), shotMirrorUrl(SHOT_E, 'webp')]);
    assert.deepEqual(checkCatalogMirrors({ plugins: [l] }), []);
    l.versions[0].screenshots[1].url = shotMirrorUrl(SHOT_F, 'webp');
    const r = checkCatalogMirrors({ plugins: [l] });
    assert.equal(r.length, 1, show(r));
    assert.equal(r[0].check, 'C9');
    assert.match(r[0].message, /dev\.example\.intel 1\.1\.0: screenshots\[1\]/);
    assert.deepEqual(checkCatalogMirrors({ plugins: [{ id: 'x', versions: [{ version: '1.0.0', archive: { url: `${MARKET_URL_PREFIX}archives/${SHA_A}.zip`, sha256: SHA_A }, screenshots: 'no' }] }] }).length, 1, 'no throw on a hostile catalog');
  });
});

describe('SH mapping to the index-build source', () => {
  const arch = (id, v) => `archives/${id}-${v}.zip`;
  test('SH-map-no-shotFile: without shotFile the source versions carry no screenshots (treeDiff)', () => {
    const s = toIndexSource([withShots([shot('shots/a.png', SHOT_D)])], [], arch);
    for (const v of s.plugins[0].versions) assert.equal('screenshots' in v, false);
  });
  test('SH-map-shotFile: each item gets its file from shotFile(sha, ext), in the index-build source shape', () => {
    const calls = [];
    const s = toIndexSource([withShots([shot('shots/a.png', SHOT_D), shot('b.webp', SHOT_E)])], [], arch, (sha, ext) => { calls.push([sha, ext]); return `shots/${sha}.${ext}`; });
    assert.deepEqual(calls, [[SHOT_D, 'png'], [SHOT_E, 'webp']]);
    assert.deepEqual(s.plugins[0].versions[0].screenshots, [
      { file: `shots/${SHOT_D}.png`, caption: 'The intel board', width: 1280, height: 800, size: 90_000, sha256: SHOT_D },
      { file: `shots/${SHOT_E}.webp`, caption: 'The intel board', width: 1280, height: 800, size: 90_000, sha256: SHOT_E },
    ]);
    assert.equal('screenshots' in s.plugins[0].versions[1], false, 'a version without shots gets none');
  });
  test('SH-map-no-mutation: the inputs are not changed', () => {
    const e = withShots([shot('shots/a.png', SHOT_D)]); const copy = structuredClone(e);
    toIndexSource([e], [], arch, (sha, ext) => `${sha}.${ext}`);
    toListing(e);
    assert.deepEqual(e, copy);
  });
});
