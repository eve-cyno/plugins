# Contributing

## Add or update a plugin

1. Publish a release archive (`.zip`) at an `https:` URL you control. Note its SHA-256 and size in bytes. The checks download it
   from that URL until the version is published; after that they read the mirror's copy of a listed version (checked against the
   same SHA-256 and size), so a link that breaks later does not hold up other pull requests.
2. Add or edit `entries/<id>.json`, where `<id>` is the plugin id. Add a new version at the top of `versions`; never change a
   version that is already merged (its `url`, `sha256`, `size`, `engines`, `permissions`, `released` or `changes`).
3. Never remove a merged version, and never remove a merged entry. To take a version out of the Marketplace, add `"unlisted": true`
   to it, the one change a merged version takes: it leaves the catalog but stays in the entry as it was merged, so its version
   number can never come back with other bytes. An unlisted version stays unlisted; publish a new version instead. A version is
   listed when it is added.
   An entry lists at most 50 versions and holds at most 200 in all.
4. Declare `engines` and `permissions` exactly as in the archive's `plugin.json`.
5. Open a pull request and fill in the template.
6. The automatic checks run on the pull request. A maintainer reviews it; there is no fixed review time.

### Add screenshots to a version

A version may carry screenshots. The Marketplace shows them on the plugin's page. They are optional.

1. Host each picture at an `https:` URL in the same folder as the archive, or in a `shots/` folder inside it. For an archive at
   `https://example.org/p/1.2.0/plugin.zip`, a picture is at `https://example.org/p/1.2.0/01-overview.webp` or
   `https://example.org/p/1.2.0/shots/01-overview.webp`. The checks download it from there until the version is published; after that
   they read the mirror's copy.
2. Add a `screenshots` list to the new version, one item per picture, in the order you want them shown. Each item has exactly six fields:

   ```json
   {
     "path": "shots/01-overview.webp",
     "caption": "The overlay lists every NPC in the room with its count.",
     "width": 1280,
     "height": 800,
     "size": 61234,
     "sha256": "<64 lower-case hex characters>"
   }
   ```

   - `path` is relative to the archive's URL: a file name, optionally behind `shots/`. It is lower case, starts with a letter or a
     digit, holds only letters, digits and `-` (at most 61 characters before the extension), and ends in `.png` or `.webp`. No other
     folder, no `..`, no query and no full URL. Two items of one version may not share a path or a `sha256`.
   - `sha256`, `size`: `sha256sum <file>` and `stat -c %s <file>` (bytes).
   - `width`, `height`: in pixels, from the file itself, for example `identify -format '%w %h' <file>`. The checks read the picture's
     header and refuse a pair that does not match.
3. The limits:
   - at most 5 pictures per version;
   - PNG or WebP only, and the file's real type must match its extension; animated PNG and animated WebP are refused;
   - each side 320 to 2560 pixels, and width times height at most 4,194,304 pixels;
   - at most 300 KiB (307,200 bytes) per file. This is this repository's rule (check C19), set below what the app can take;
   - a caption of 1 to 120 characters, plain text on one line, with no space at its start or end.
4. Write the caption in plain English and say what the picture shows ("The overlay lists every NPC in the room with its count."),
   not what the plugin is good for. A caption describes; it never advertises. Policy: [POLICY.md](POLICY.md), "Human review".
5. Screenshots belong to the version. Like `url` and `sha256`, they never change after the pull request is merged (check C8). To
   change a picture, publish a new version. The same file may appear in several versions.
6. Send all the screenshots of one batch in one pull request: one pull request per batch, and one entry file per pull request.

## Rules

- One entry file per pull request (a pull request that changes more is held for a maintainer's review: `multi-entry`).
- No accounts, install counts or ratings.
- Plugins that automate gameplay, touch the game client or break Fenris Creations' terms are not listed.
- By submitting an entry you allow EVE-Cyno to copy each listed archive and each listed screenshot, unchanged, to its mirror and serve
  them to users of the app.

## Run the checks locally

```sh
npm ci
npm test
```

## Contact

Discord <https://discord.gg/XZzkH38dt9>, or in game `eve:Bythlak`.
