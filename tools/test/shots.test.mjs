// Tests SH-*: screenshots in entry versions (SHOTS D2-D4, D9; tools/lib/entries.mjs): the schema, the path and URL checks over the
// vendored host's shotPathOk and shotUrlOf, the host's shotsProblem on the built catalog version, the repo byte policy (C19), C8 on a
// merged version, C9 mirror names of shots, and the index-build mapping. The rules are the vendored host's; this file copies none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { after } from 'node:test';
import { buildIndex, fromMirror, obtainFile, pacer } from '../lib/indexbuild.mjs';
import { cleanup, manifest, pluginEntry, pluginZip, pngBytes, sha, shotItem, tempDir, themeEntry, themeZip, version as tver, webpBytes, writeTree } from './trees.mjs';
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

// ---- the build: obtain, check and list the files ---------------------------------------------------------------------------------------
describe('SH build', () => {
  after(cleanup);
  const PFX = 'http://127.0.0.1:9/v1/';
  const A1 = pluginZip(manifest({ version: '1.0.0' }));
  const A2 = pluginZip(manifest({ version: '1.1.0' }));
  const TH = themeZip();
  const PNG = pngBytes(1280, 800), WEBP = webpBytes(1280, 800, 4);
  /** A fake author server: `download(url)` answers from `files` ({url: bytes}) and counts the calls. */
  const author = (files) => {
    const calls = [], caps = new Map();
    const download = async (url, o) => {
      calls.push(url); caps.set(url, o?.maxBytes);
      const b = files.get(url);
      return b ? { ok: true, bytes: b, sha256: sha(b) } : { ok: false, error: 'http_404', why: `HTTP 404 for ${url}` };
    };
    return { download, calls, caps };
  };
  const urlOf = (v, p) => I.shotUrlOf(v.url, p);
  const run = async (entries, files, { cache, name = 'b' } = {}) => {
    const T = tempDir('shots-build');
    const tree = writeTree(path.join(T, 'tree'), { entries });
    const a = author(files);
    const out = path.join(T, `out-${name}`), list = path.join(T, `list-${name}.json`);
    const r = await buildIndex({ tree, prefix: PFX, out, cache: cache ?? path.join(T, 'cache'), archivesJson: list, download: a.download });
    return { r, a, out, list, T, rows: fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, 'utf8')) : null };
  };
  const archFiles = (...pairs) => new Map(pairs.flatMap(([v, b]) => [[v.url, b]]));

  test('SH-build-lists: shots land in shots/ and the list names them after the archives', async () => {
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.png', PNG), shotItem('map.webp', WEBP)] });
    const files = archFiles([v1, A1]);
    files.set(urlOf(v1, 'shots/board.png'), PNG); files.set(urlOf(v1, 'map.webp'), WEBP);
    const { r, a, out, rows } = await run([pluginEntry([v1])], files);
    assert.equal(r.ok, true, r.why);
    assert.deepEqual(fs.readFileSync(path.join(out, 'shots', `${sha(PNG)}.png`)), PNG);
    assert.deepEqual(fs.readFileSync(path.join(out, 'shots', `${sha(WEBP)}.webp`)), WEBP);
    assert.deepEqual(rows.map(x => x.name), [`archives/${sha(A1)}.zip`, `shots/${sha(PNG)}.png`, `shots/${sha(WEBP)}.webp`].sort());
    const row = rows.find(x => x.name === `shots/${sha(PNG)}.png`);
    assert.deepEqual(row, { name: `shots/${sha(PNG)}.png`, sha256: sha(PNG), size: PNG.length, url: urlOf(v1, 'shots/board.png') });
    assert.equal(r.archives.length, 3);
    assert.equal(a.caps.get(urlOf(v1, 'shots/board.png')), I.SHOT_MAX_BYTES, 'a shot is downloaded with the shot cap');
    assert.equal(a.caps.get(v1.url), I.MAX_ARCHIVE_BYTES, 'an archive with the archive cap');
  });

  test('SH-build-shared: one shot named by two versions and two listings gives one file and one row', async () => {
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.png', PNG)] });
    const v2 = tver('1.1.0', A2, { screenshots: [shotItem('shots/board.png', PNG)] });
    const t1 = tver('2.0.0', TH, { screenshots: [shotItem('board.png', PNG)] }, 'theme');
    const files = archFiles([v1, A1], [v2, A2], [t1, TH]);
    for (const v of [v1, v2]) files.set(urlOf(v, 'shots/board.png'), PNG);
    files.set(urlOf(t1, 'board.png'), PNG);
    const { r, out, rows } = await run([pluginEntry([v2, v1]), themeEntry([t1])], files);
    assert.equal(r.ok, true, r.why);
    assert.deepEqual(fs.readdirSync(path.join(out, 'shots')), [`${sha(PNG)}.png`]);
    assert.equal(rows.filter(x => x.name.startsWith('shots/')).length, 1);
    assert.equal(rows.length, 4);
  });

  test('SH-build-c5: a shot from the author with another SHA-256 fails the build (C5)', async () => {
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.png', PNG)] });
    const files = archFiles([v1, A1]);
    files.set(urlOf(v1, 'shots/board.png'), pngBytes(1280, 800, 1));
    const { r, out, list } = await run([pluginEntry([v1])], files);
    assert.equal(r.ok, false);
    assert.match(r.why, /dev\.example\.intel 1\.0\.0: screenshot shots\/board\.png: C5 .*size or SHA-256/);
    assert.ok(!fs.existsSync(out) && !fs.existsSync(list), 'nothing is kept');
  });

  test('SH-build-c4: a shot the author does not serve fails the build (C4)', async () => {
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.png', PNG)] });
    const { r } = await run([pluginEntry([v1])], archFiles([v1, A1]));
    assert.equal(r.ok, false);
    assert.match(r.why, /screenshot shots\/board\.png: C4 /);
  });

  test('SH-build-type: PNG bytes declared as a .webp shot fail the build (the header, never the name)', async () => {
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.webp', PNG)] });
    const files = archFiles([v1, A1]); files.set(urlOf(v1, 'shots/board.webp'), PNG);
    const { r } = await run([pluginEntry([v1])], files);
    assert.equal(r.ok, false);
    assert.match(r.why, /screenshot shots\/board\.webp: C5 the file's header is png 1280x800, not the declared webp 1280x800/);
  });

  test('SH-build-sides: sides that differ from the declared width and height fail the build', async () => {
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.png', PNG, { width: 1000 })] });
    const files = archFiles([v1, A1]); files.set(urlOf(v1, 'shots/board.png'), PNG);
    const { r } = await run([pluginEntry([v1])], files);
    assert.equal(r.ok, false);
    assert.match(r.why, /header is png 1280x800, not the declared png 1000x800/);
  });

  test('SH-build-not-an-image: bytes that are no still image fail the build', async () => {
    const junk = Buffer.from('not an image at all, but of some length'); 
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.png', junk)] });
    const files = archFiles([v1, A1]); files.set(urlOf(v1, 'shots/board.png'), junk);
    const { r } = await run([pluginEntry([v1])], files);
    assert.equal(r.ok, false);
    assert.match(r.why, /not a still PNG or WebP/);
  });

  test('SH-build-cache: the second build reads archives and shots from the cache', async () => {
    const v1 = tver('1.0.0', A1, { screenshots: [shotItem('shots/board.png', PNG)] });
    const files = archFiles([v1, A1]); files.set(urlOf(v1, 'shots/board.png'), PNG);
    const first = await run([pluginEntry([v1])], files, { name: 'one' });
    assert.equal(first.r.ok, true, first.r.why);
    assert.equal(first.a.calls.length, 2);
    assert.ok(fs.existsSync(path.join(first.T, 'cache', `${sha(PNG)}.png`)), 'the shot is kept as <sha>.<ext>');
    const tree = path.join(first.T, 'tree'), a = author(new Map());
    const r = await buildIndex({ tree, prefix: PFX, out: path.join(first.T, 'out-two'), cache: path.join(first.T, 'cache'), download: a.download });
    assert.equal(r.ok, true, r.why);
    assert.equal(a.calls.length, 0, 'no download');
  });

  test('SH-build-cap: obtainFile and fromMirror use the cap of the kind', async () => {
    const T = tempDir('shots-cap');
    const over = I.SHOT_MAX_BYTES + 1;
    const pace = pacer();
    // a pinned size over the shot cap is never asked of the mirror; the same size is fine for an archive-sized cap
    const m = await fromMirror({ sha256: SHOT_D, size: over }, 'http://127.0.0.1:9/v1/', `shots/${SHOT_D}.png`, I.SHOT_MAX_BYTES, pace);
    assert.deepEqual(m, { ok: false, why: 'the entry pins no size the app reads' });
    // a mirror that answers more than the pinned size is refused by the capped read
    const body = Buffer.alloc(over, 1);
    const srv = http.createServer((q, res) => { res.writeHead(200, { 'Content-Length': body.length }); res.end(body); });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${srv.address().port}/v1/`;
      const wide = await fromMirror({ sha256: sha(body), size: over }, url, `archives/${sha(body)}.zip`, I.MAX_ARCHIVE_BYTES, pace);
      assert.equal(wide.ok, true, 'the archive cap lets a 1 MiB + 1 file through');
      const small = await fromMirror({ sha256: sha(body), size: 100 }, url, `shots/${sha(body)}.png`, I.SHOT_MAX_BYTES, pace);
      assert.equal(small.ok, false, 'a reply over the pinned size is refused');
      const got = await obtainFile({ url: 'https://127.0.0.1/x.png', sha256: sha(body), size: over, ext: 'png', mirrorName: `shots/${sha(body)}.png` },
        { cache: T, maxBytes: I.SHOT_MAX_BYTES, mirror: url, pace, download: async () => ({ ok: false, error: 'http_404', why: 'HTTP 404' }) });
      assert.equal(got.ok, false);
      assert.match(got.why, /the mirror: the entry pins no size the app reads/);
    } finally { srv.close(); }
  });

  test('SH-build-cache-cap: a cached shot over the shot cap is refused', async () => {
    const T = tempDir('shots-cachecap');
    fs.writeFileSync(path.join(T, `${SHOT_D}.png`), Buffer.alloc(I.SHOT_MAX_BYTES + 1));
    const got = await obtainFile({ url: 'https://127.0.0.1/x.png', sha256: SHOT_D, size: 9, ext: 'png', mirrorName: `shots/${SHOT_D}.png` }, { cache: T, maxBytes: I.SHOT_MAX_BYTES });
    assert.equal(got.ok, false);
    assert.match(got.why, /at most 1048576 bytes/);
  });
});
