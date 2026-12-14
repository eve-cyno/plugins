// Test OH-*: the vendored host (the "old host", an app that predates marketplace screenshots) ignores a `screenshots` field on a catalog
// version: every listing is kept, nothing is dropped, the parsed versions carry no `screenshots`, and listingProblem finds nothing.
// The listings are built here from this repository's own entry mapping (toListing), so the catalog is the shape the index builder writes.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { toListing, MARKET_URL_PREFIX } from '../lib/entries.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const I = createRequire(import.meta.url)(path.join(ROOT, 'vendor', 'eve-cyno-host', 'host', 'dist', 'market', 'indexformat.js'));

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHOT_1 = '1'.repeat(64);
const SHOT_2 = '2'.repeat(64);
const SHOT_3 = '3'.repeat(64);
const version = (v, sha) => ({
  version: v, released: '2026-12-01', changes: 'Faster.',
  url: `https://github.com/example/intel/releases/download/v${v}/intel-${v}.zip`, sha256: sha, size: 1234,
  engines: '^1.20.0', permissions: { characters: 'selected', network: ['https://api.example.com'] },
});
const plugin = {
  schema: 1, id: 'dev.example.intel', type: 'plugin', name: 'Intel Board', author: 'Example Author', summary: 'Intel reports on a map',
  description: 'Reads chat logs.\nShows reports.', categories: ['intel'], source: 'https://github.com/example/intel',
  maintainers: ['example-login'], provenance: { repo: 'example/intel', workflow: '.github/workflows/release.yml' },
  versions: [version('1.1.0', SHA_B), version('1.0.0', SHA_A)],
};
const theme = {
  schema: 1, id: 'dev.example.darkish', type: 'theme', name: 'Darkish', author: 'Example Author', summary: 'A dark theme',
  description: '', categories: ['themes'], source: 'https://github.com/example/darkish',
  versions: [{ version: '1.0.0', released: '2026-12-01', changes: '', url: 'https://github.com/example/darkish/releases/download/v1.0.0/d.zip', sha256: SHA_A, size: 99 }],
};

/** One screenshot item of the catalog shape: url under shots/, named by its own sha256. */
const shot = (sha, ext, caption) => ({ url: `${MARKET_URL_PREFIX}shots/${sha}.${ext}`, sha256: sha, size: 20_480, width: 1280, height: 720, caption });
const withShots = (listing, shots) => ({ ...listing, versions: listing.versions.map((v, i) => (i === 0 ? { ...v, screenshots: shots } : v)) });

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** A catalog and the verified head that names it, the way listingProblems in tools/lib/entries.mjs makes them. */
function catalogOf(plugins) {
  const generated = stamp(Date.now());
  const bytes = Buffer.from(JSON.stringify({ schema: 1, generated, plugins, revoked: [] }), 'utf8');
  const sha = sha256(bytes);
  const headBytes = Buffer.from(JSON.stringify({
    schema: 1, generated, expires: stamp(Date.now() + 86_400_000),
    catalog: { url: `${MARKET_URL_PREFIX}catalog/${sha}.json`, sha256: sha, size: bytes.length },
  }), 'utf8');
  return { bytes, head: I.parseIndexHead(headBytes, MARKET_URL_PREFIX) };
}

describe('OH old host and screenshots', () => {
  test('OH-keeps: listings with screenshots on a version are all kept, without the field, nothing dropped', () => {
    const listings = [
      withShots(toListing(plugin), [shot(SHOT_1, 'webp', 'The board'), shot(SHOT_2, 'png', '')]),
      withShots(toListing(theme), [shot(SHOT_3, 'webp', 'Dark')]),
    ];
    // The test input really carries the field, so the assertions below prove it was ignored, not absent.
    assert.ok(listings.every(l => l.versions[0].screenshots.length > 0));
    for (const l of listings) assert.equal(I.listingProblem(l, MARKET_URL_PREFIX), null, l.id);

    const { bytes, head } = catalogOf(listings);
    const parsed = I.parseCatalog(bytes, head, { prefix: MARKET_URL_PREFIX });
    assert.equal(parsed.dropped, 0);
    assert.deepEqual(parsed.plugins.map(p => p.id), listings.map(l => l.id));
    for (const p of parsed.plugins) {
      for (const v of p.versions) assert.equal('screenshots' in v, false, `${p.id} ${v.version}`);
    }
    assert.equal(parsed.plugins[0].versions.length, 2);
  });
});
