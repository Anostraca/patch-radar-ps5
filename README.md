# Patch Radar

Know when newer versions of your installed games exist.

Patch Radar is a homebrew app for a PS5 that already runs homebrew. It reads which games are
installed and at which version, asks a set of sources for version metadata, and shows per game
whether a newer version exists and which sources name it. It is a version checker: it never
downloads, installs or links to any game content.

![Main screen](docs/img/main.png) ![Sources screen](docs/img/sources.png)

## What it shows

- The installed version of every installed PS5 and PS4 game (read from local files only).
- The newest version named by community version lists, with the format and region they give.
- The newest official version, with its date, size and required firmware, and a "needs newer
  firmware" warning when it needs a newer firmware than the console has.
- For PS4 games, the short official change-log preview the patch-history site gives.
- Optionally, an unofficial patch-notes preview (PS5 games, at most 200 characters, links
  removed), shown only when it matches a newer official version.
- Filters (All, Updates, Needs FW, Up to date, Unknown, Hidden), hide/show per game, and a
  Sources screen with each source's state, last success and last error, where sources and the
  menu music are switched on or off.

## What it does not do

- No downloading, installing, queueing or handing off of game content to another app.
- No download links: a link in a source's answer is discarded in memory and never stored,
  logged, shown or followed. The tests check that no link survives.
- No browsing of games that are not installed on the console.
- No accounts, no logins, no user credentials or cookies, no paid-link services, and no
  bot-protection or challenge circumvention: a source that refuses the app is shown as
  unavailable.
- No writes outside its own data folder, and no changes to system or DNS settings.

See [DISCLAIMER.md](DISCLAIMER.md) for the full position.

## Requirements

- A PS5 that already runs homebrew, with ShadowMountPlus (or a similar tool) to register
  homebrew titles from `/data/homebrew`. Patch Radar provides no jailbreak, exploit or other
  circumvention tool.
- A network connection on the console.
- Tested on a PS5 Pro with firmware 13.60.

## Install

1. Download `PPSA99562.zip` from the GitHub releases of this repository.
2. Unzip it and copy the `PPSA99562` folder to `/data/homebrew/PPSA99562` on the console
   (FTP or any file manager).
3. ShadowMountPlus registers the tile; start Patch Radar from the home screen.

A release may also carry `PatchRadar-PPSA99562.exfat`, an image of the same folder for setups
that mount images.

To update, replace the folder. Settings and cache in `/data/patch-radar` are kept.
ShadowMountPlus copies the tile art only when it first registers a title. To uninstall, delete
`/data/homebrew/PPSA99562` and `/data/patch-radar`.

## Controls

| Button | Action |
|---|---|
| Up / Down | Move through the game list |
| L1 / R1 | Previous / next filter |
| Triangle | Refresh all games now |
| Square | Refresh the selected game now |
| L2 | Hide or show the selected game |
| R2 (or OPTIONS) | Open or close the Sources screen |
| Cross on a source row (Sources screen) | Source on or off, from the next refresh; kept in `sources.json` |
| Cross on the MUSIC row (Sources screen) | Menu music on or off; the choice is kept in `config.json` |
| Circle | Close the Sources screen, or exit the app |

## Sources

| id | kind | what is kept | default |
|---|---|---|---|
| `official-prospero` | official versions, from a third-party patch-history site (PS5) | per title ID: every official version with date, size and required firmware | on |
| `official-orbis` | official versions, from a third-party patch-history site (PS4) | per title ID: the same, plus a short change-log preview | on |
| `official-sony` | official version file named in the game's own metadata | newest version and required firmware | off |
| `blackbox` | community version list (one public JSON file) | version, format, region | on |
| `overdrive` | community version list (one public JSON file per title ID) | version, format, region, short note | on |
| `dlpsgame` | community version list (a site's public search API, by title ID) | version, format, region, short note | on |
| `notes-updatecrazy` | unofficial patch notes (news site search, by game name) | version, date, short text preview | on |

There is also a generic `fpkgi-json` adapter for a common list format; it has no default source.
Patch Radar is not affiliated with or endorsed by any of these sources.

What is fetched: Patch Radar requests each source's public listing or search answer, either
one catalogue file or one answer per installed title. These answers are whole listing entries
or posts and often contain much more than versions, including links. The app keeps only the
fields it shows (version, format, region, required firmware, date, size and short notes) and
discards everything else in memory: a link in an answer is never stored, logged, shown or
followed.

The two patch-history sources read a title's public patch-history page the way a browser does,
including the short-lived page key the site embeds for its own patch-list request, and then
send that one request. The key is used once, in memory, and is never stored or logged. There
are no accounts, logins, user credentials or cookies, no bot-protection or challenge
circumvention, and no browser impersonation: requests identify as the framework's own HTTP
client.

Every source can be switched off with Cross on the Sources screen, or by setting
`"enabled": false` in `/data/patch-radar/sources.json` (created with the defaults on first run)
and restarting. A default source you delete from that file is not added back.

## Refresh and cache

- The screen is always drawn from the local cache (`/data/patch-radar/cache/state.json`);
  it never waits for the network.
- On start, and every hour while the app is open, each source is checked for every installed
  game whose result is older than the source's interval (60 minutes; one day for the notes
  source). Triangle and Square force a check.
- Sources are checked side by side: up to four requests at once, at most two per host, each
  given up after 15 to 30 s depending on the source. A host that asks to slow down gets one
  request at a time. A source whose host does not answer, or that keeps failing, is given up
  until its interval has passed; its older results stay and are marked stale.
- The notes source is asked last, and only for games that already show a newer official
  version.

## Privacy

What leaves the console: the title IDs of installed games, sent to the sources that look up
per title, and, for the notes source only, game names. Whole-catalogue sources are downloaded
as one file, without any title ID. As with any web request, each source also sees the network
address the request comes from. Nothing else is sent. There is no telemetry and no account.

## Building from source

The build runs on a Mac (the exFAT script is macOS only). It needs git, Node.js and npm,
Python 3.12, curl, ar and zstd, plus the host tools the framework's README lists (CMake,
LLVM 18 and others).

```sh
scripts/setup-toolchain.sh   # once: framework checkout, dependencies, local patches
scripts/build.sh             # builds app/ into the framework's dist/PPSA99562 and dist/PPSA99562.zip
scripts/make-exfat.sh        # optional: exFAT image of the built folder
scripts/make-release.sh      # build, then release/PPSA99562.zip, release/SHA256SUMS, release/param.json
                             #   --with-exfat: also release/PatchRadar-PPSA99562.exfat
                             #   --strip-unused-helpers: leave unused framework helpers out of the zip
python3 scripts/make-music.py   # regenerates the original menu music (app/assets/music/)
"$PATCH_RADAR_TOOLCHAIN/ps5-react/.venv/bin/python" scripts/make-art.py   # regenerates tile, backgrounds, app art
```

The toolchain lives outside the project, in `$PATCH_RADAR_TOOLCHAIN` (default
`$HOME/.cache/patch-radar`). `setup-toolchain.sh` checks out
[PS5 React](https://github.com/half144/ps5-react) at commit
`7ebb91f44707f7d5e5728bdc7e5bb0f177021e3b`, fetches two framework dependencies whose original
URLs are gone from a mirror, and applies five local patches to the framework:

1. **Data root**: the framework's cache and log go to `/data/patch-radar`.
2. **Firmware detection**: the console's own firmware version is reported.
3. **Request pool**: four request services instead of one.
4. **Request pool stats**: a short summary of what the pool did, in the log.
5. **Sound loop**: looping playback of one clip, used for the menu music.

`build.sh` refuses to build when any patch is missing. The setup script is safe to run again.
Patches 2 to 5 are recognised by marker comments that keep the project's earlier name
(`updates-helper: ...`), so checkouts patched before the rename are not patched twice.

The development helpers `scripts/deploy.sh` and `scripts/console-read.sh` talk to the console
through a PS5Upload engine: set `PS5_ADDR` to the console's address (required) and, if the engine
is not at `http://127.0.0.1:19113`, `PS5UPLOAD_ENGINE`.

## Tests

`npm test` (runs `node --test tests/`) covers parsing of every source (sample answers with
invented data), version comparison, status, cache, refresh and the HTTP queue. No console
needed.

## Project layout

```
app/app.json            title ID, name, version, permissions
app/index.jsx           entry point
app/src/core/           installed scan, versions, status, cache, refresh, HTTP queue, cleaning
app/src/core/sources/   one adapter per source type
app/src/ui/             screens
app/assets/             fonts and their licences, art, interface sounds, menu music
app/sce_sys/            home-screen tile and backgrounds (generated by scripts/make-art.py)
scripts/                toolchain setup, build, release, art, music, development helpers
tests/                  Node tests and fixtures
```

## Licence and credits

Patch Radar is free software: GPL-3.0-or-later (see [LICENSE](LICENSE)). It comes with no
warranty; see [DISCLAIMER.md](DISCLAIMER.md) and sections 15 to 17 of the licence.
Copyright (C) 2026 Patch Radar contributors.

PS5 React — created by half144 and PS5 React contributors. https://github.com/half144/ps5-react
(attribution term: [LICENSE-ATTRIBUTION](LICENSE-ATTRIBUTION)).

The Inter font (`app/assets/Inter-LICENSE.txt`) and the Chakra Petch font, Copyright 2018 The
Chakra Petch Project Authors (`app/assets/ChakraPetch-LICENSE.txt`), are under the SIL Open
Font License 1.1; the interface sounds are derived from Google's Material Design sound
resources under CC BY 4.0. All third-party components and notices: [NOTICE.md](NOTICE.md).

"PlayStation", "PS5" and "PS4" are trademarks of their owner. Patch Radar is not affiliated
with Sony Interactive Entertainment. Game names belong to their publishers.

More: [CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md) · [store submission notes](docs/store-submission.md)
