# Patch Radar

Know when newer versions of your installed games exist.

[![Get it on RecompStore](https://recompstore.com/assets/press/badge-dark.svg)](https://recompstore.com/game/PPSA99562)
<a href="https://prosperostore.net/app/PPSA99562/"><img src="https://prosperostore.net/press/badge-dark.png" alt="Get it on ProsperoStore" height="56"></a>

[![Support me on Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/anostraca87533)

Patch Radar is a homebrew app for a PS5 that already runs homebrew. It reads which games are
installed and at which version, asks a set of sources for version metadata, and shows per game
whether a newer version exists and which sources name it. It is a version checker: it never
downloads, installs or links to any game content.

![Main screen](docs/img/main.png) ![Sources screen](docs/img/sources.png)

## What it shows

- The installed version of every installed PS5 and PS4 game (read from local files only), on the
  internal drive, an M.2 SSD or USB extended storage. Games on a USB drive leave the list while it
  is not connected.
- The newest version named by community version lists, with the format, region and, where a
  list gives it, size.
- The newest official version, with its date, size and required firmware, and a "needs newer
  firmware" warning when it needs a newer firmware than the console has.
- For PS4 games, the short official change-log preview the patch-history site gives.
- Optionally, an unofficial patch-notes preview (PS5 games, and PS4 games with the optional
  `notes-mp1st` source; at most 200 characters, links removed), shown only when it matches a
  newer official version.
- Both are shown in one `CHANGELOG` block per game: for each newer official version that has
  notes, newest first, a small line with the version, its date, the source and `official` or
  `unofficial`, then the text cut into short lines (nothing is reworded, only cut and split).
  When not every version fits, the block ends with a count of the older ones.
- Filters (All, Updates, Needs FW, Up to date, Unknown, Hidden), hide/show per game, and a
  Sources screen with each source's state, last success and last error, where sources and the
  menu music are switched on or off (the list scrolls when it has more than ten sources).
- A format filter, a row of choices under the status tabs: `ANY`, or only games that a
  community list names in that format, at any version (PKG, EXFAT, FFPFSC, ..., and `OTHER`
  for entries without a format). Under the Updates tab it means a newer version in that
  format. A row shows the newest newer version in the chosen format, or else what it shows
  under `ANY`. `superpsx` states no format, so its versions count only under `ANY` and `OTHER`.
- Controller button pictures in the hints, a progress bar while a refresh runs, the console's
  firmware with the local date and time under it (time zone read at start and again whenever
  the installed games are read again), and a question before the app exits.

## What it does not do

- No downloading, installing, queueing or handing off of game content to another app.
- No download links are stored, shown, logged or followed: links in a source's answer are
  discarded in memory, and the tests check that none survive. The only address kept is the
  listing-page path of the optional `superpsx` source (see [Sources](#sources)).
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
- Tested on a PS5 Pro with firmware 13.60; version 01.000.007 also by a user on 14.42. The other
  versions from 14.00 on are supported too, but not tested on a console. Versions after 14.42 are not
  supported yet.

## Install

1. Download `PPSA99562.zip` from the GitHub releases of this repository.
2. Unzip it and copy the `PPSA99562` folder to `/data/homebrew/PPSA99562` on the console
   (FTP or any file manager).
3. ShadowMountPlus registers the tile; start Patch Radar from the home screen.

A release may also carry images of the same folder for ShadowMountPlus, which mounts images
placed where it scans for homebrew (for example `/mnt/usb0/homebrew/` or `/data/homebrew/`):
`PatchRadar-PPSA99562.ffpkg` (UFS2, the format ShadowMountPlus recommends) and
`PatchRadar-PPSA99562.exfat`. ShadowMountPlus's own README warns that mounting images from the
internal drive can cause shutdown problems; the folder install above avoids that. Use one of
them or the folder, not several: ShadowMountPlus warns about a duplicate title ID. Check the
files against `SHA256SUMS` from the same release.

To update, replace the folder. Settings and cache in `/data/patch-radar` are kept.
ShadowMountPlus copies the tile art only when it first registers a title. To uninstall, delete
`/data/homebrew/PPSA99562` and `/data/patch-radar`.

## Controls

| Button | Action |
|---|---|
| Up / Down | Move through the game list |
| L1 / R1 | Previous / next status filter (the tabs) |
| D-pad Left / Right | Format filter (the row under the tabs): `ANY`, or only games listed in that format (PKG, EXFAT, FFPFSC, ...; under Updates: with a newer version in it); stops at the first and the last choice; combines with the status tab, not kept between starts |
| Triangle | Refresh all games now: the installed games and their versions are read again first, then the sources are asked |
| Square | Refresh the selected game now: its installed version is read again first |
| Triangle or Square during a refresh | The new refresh waits (`QUEUED` in the header) and starts when the one in progress is through |
| L2 | Hide or show the selected game |
| R2 (or OPTIONS) | Open or close the Sources screen |
| Cross on a source row (Sources screen) | Source on or off, from the next refresh; kept in `sources.json` |
| Cross on the MUSIC row (Sources screen) | Menu music on or off; the choice is kept in `config.json` |
| Circle | Close the Sources screen; on the main screen, ask before exiting the app (STAY / EXIT) |

## Sources

| id | kind | what is kept | default |
|---|---|---|---|
| `official-prospero` | official versions, from a third-party patch-history site (PS5) | per title ID: every official version with date, size and required firmware | on |
| `official-orbis` | official versions, from a third-party patch-history site (PS4) | per title ID: the same, plus a short change-log preview | on |
| `blackbox` | community version list (one public JSON file) | version, format, region | on |
| `overdrive` | community version list (one public JSON file per title ID) | version, format, region, short note | on |
| `padrino` | community version list (one public JSON file per title ID, the same layout) | version, format, region, short note | on |
| `dlpsgame` | community version list (a site's public search API, by title ID) | version, format, region, short note | on |
| `superpsx` | community version list (walks the site's public PS5 and PS4 listing pages) | version, region, size; the path of the game's listing page | on |
| `notes-updatecrazy` | unofficial patch notes (news site search, by game name; PS5) | version, date, short text preview | on |
| `notes-mp1st` | unofficial patch notes (a news site's "Title Updates and Patches" posts, searched by game name; PS5 and PS4) | version, date, short text preview | on |

There is also a generic `fpkgi-json` adapter for a common list format; it has no default source.
Patch Radar is not affiliated with or endorsed by any of these sources.

What is fetched: Patch Radar requests each source's public listing or search answer, either
one catalogue file or one answer per installed title. These answers are whole listing entries
or posts and often contain much more than versions, including links. The app keeps only the
fields it shows (version, format, region, required firmware, date, size and short notes) and
discards everything else in memory. No download links are stored, shown, logged or followed.
The only address the app keeps is, for the optional `superpsx` source, the path of each
matched game's listing page on that site (no host, no query), so the next check can read that
page again without walking the site. It is not a download link, it is never shown, logged or
exported, and it is removed when the game is uninstalled. For the listing crawl it also keeps
a small tally of the last run's game pages that stated no version: counts, which known field
names they had, and the shape of an unread "Update" value (letters as `a`, digits as `9`), never a
title, a path or the value itself. For all other sources nothing but the listed fields is kept.

`superpsx` is on by default; switch it off with Cross on the Sources screen. It has no lookup
by title ID, so it walks the site's public PS5 and PS4 listing pages (only paths the site's
robots.txt allows, never its search or API), one request at a time and at least a second
apart. A listing entry whose name matches an installed game is only a proposal: it is accepted
when that game's page states the installed title ID. It is checked once a day. The first run
reads roughly 180 listing pages (about 4 to 6 minutes, in the background); later runs take
about 1.5 to 2 minutes.

`notes-mp1st` is on by default. It sends game names to one more site; switch it off with
Cross on the Sources screen if you do not want that. It asks that site's public WordPress search, limited to its
"Title Updates and Patches" posts, once per installed game that has a newer official version.
Patch notes from both notes sources are unofficial: a note may be missing, or attached to a
version imperfectly. A post is used only when a version number in its title equals one of the
game's official versions and, when both dates are known, the post date lies from a week before
to 45 days after that version's date. When both sources have a text for one version, the
longer one is shown.

The two patch-history sources read a title's public patch-history page the way a browser does,
including the short-lived page key the site embeds for its own patch-list request, and then
send that one request. The key is used once, in memory, and is never stored or logged. There
are no accounts, logins, user credentials or cookies, no bot-protection or challenge
circumvention, and no browser impersonation: requests carry the app's own name,
`PatchRadar/<version>` (for example `PatchRadar/01.000.001`).

Every source can be switched off with Cross on the Sources screen, or by setting
`"enabled": false` in `/data/patch-radar/sources.json` (created with the defaults on first run)
and restarting. A default source you delete from that file is not added back; one that a newer
version adds is appended to an existing file once, in its default state.

## Refresh and cache

- The screen is always drawn from the local cache (`/data/patch-radar/cache/state.json`);
  it never waits for the network.
- On start, and while the app is open (looked at once a minute), each source is checked for
  every installed game whose result is older than the source's interval (60 minutes; one day
  for the notes sources and `superpsx`). Triangle and Square force a check.
- Every refresh except the first one after start reads the installed games again before asking
  the sources (Square: only that game), so games installed, updated or removed while the app is
  open are picked up. A background refresh does so only when something is due.
- Sources are checked side by side: up to eight requests at once, with a limit per host (the
  host of the `overdrive` and `padrino` lists up to six together, the two patch-history sites
  three, every other site two), each given up after 15 to 30 s depending on the source. A host that asks to slow down gets one
  request at a time. A source whose host does not answer, or that keeps failing, is given up
  until its interval has passed; its older results stay and are marked stale.
- The notes sources are asked last, and only for games that already show a newer official
  version. `superpsx`, when switched on, gets one request at a time, at least a second apart.

## Privacy

What leaves the console: the title IDs of installed games, sent to the sources that look up
per title, and, for the notes sources only, the names of games that have a newer official
version: `notes-updatecrazy` (on by default, PS5 games) sends them to updatecrazy.com,
`notes-mp1st` (on by default, PS5 and PS4 games) to mp1st.com. Whole-catalogue sources are downloaded
as one file, without any title ID. `superpsx` sends no title IDs or names,
but it requests the page of each matched game, so those requests show the site which of its
pages match your games. As with any web request, each source also sees the network
address the request comes from. Nothing else is sent. There is no telemetry and no account.

## Building from source

The build runs on a Mac (the image scripts are macOS only). It needs git, Node.js and npm,
Python 3.12, curl, ar and zstd, plus the host tools the framework's README lists (CMake,
LLVM 18 and others). The `.ffpkg` image also needs the PS5Upload desktop app: macOS cannot
write UFS2, so `make-ffpkg.sh` runs that app's engine as a one-off command, with network access
denied (`PS5UPLOAD_ENGINE_BIN` if the engine binary is not where the app installs it).

```sh
scripts/setup-toolchain.sh   # once: framework checkout, dependencies, local patches
scripts/build.sh             # builds app/ into the framework's dist/PPSA99562 and dist/PPSA99562.zip
scripts/make-exfat.sh        # optional: exFAT image of the built folder
scripts/make-ffpkg.sh        # optional: UFS2 .ffpkg image of the built folder
scripts/make-release.sh      # build, then release/PPSA99562.zip, release/SHA256SUMS, release/param.json
                             #   --all: both images (--with-exfat --with-ffpkg)
                             #   --with-exfat: also release/PatchRadar-PPSA99562.exfat
                             #   --with-ffpkg: also release/PatchRadar-PPSA99562.ffpkg
                             #   --strip-unused-helpers: leave unused framework helpers out of the zip
python3 scripts/make-music.py   # regenerates the original menu music (app/assets/music/)
"$PATCH_RADAR_TOOLCHAIN/ps5-react/.venv/bin/python" scripts/make-art.py   # regenerates tile (PNG and DDS), backgrounds, app art
```

The toolchain lives outside the project, in `$PATCH_RADAR_TOOLCHAIN` (default
`$HOME/.cache/patch-radar`). `setup-toolchain.sh` checks out
[PS5 React](https://github.com/devhalf2/ps5-react) at commit
`0aa4a6b70b9e2e9e377c2585e7c93d979d3f55bc` (an older checkout is moved to it), fetches two framework
dependencies from their author's new account
([ps5-homebrew-ui](https://github.com/BlackBearRevived/ps5-homebrew-ui) and
[ps5-opengl](https://github.com/BlackBearRevived/ps5-opengl)), builds libnghttp2 1.72.0 and libcurl
8.24.0 with HTTP/2 for the console from their release tarballs (pinned by sha256, built in
`$PATCH_RADAR_TOOLCHAIN/http2`), and applies nine local patches to the framework:

1. **Data root**: the framework's cache and log go to `/data/patch-radar`.
2. **Firmware detection**: the console's own firmware version is reported.
3. **Request pool size**: eight request services instead of the framework's six, set by one constant
   (`request_workers`).
4. **Request pool stats**: a short summary of what the pool did, in the log.
5. **Sound loop**: looping playback of a clip, used for the menu music (three tracks played in
   rotation, a few minutes each).
6. **UTC offset** (v2): the console's local time offset from UTC, for the header clock, read
   through a direct import of `sceKernelConvertUtcToLocaltime` with the C library's local time
   as a second witness (the framework's optional-symbol lookup found nothing on firmware 13.60).
7. **Client name**: every request names the app, `PatchRadar/<version>` (the version in
   `app/app.json`), instead of the framework's default name.
8. **HTTP/2** (v3): requests use HTTP/2 when the server offers it (ALPN over TLS), else HTTP/1.1,
   and HTTP/1.1 outright with a libcurl that has no HTTP/2; the console build links the libcurl
   and libnghttp2 built above instead of the framework's libcurl, which has no HTTP/2. The
   framework's image loading and ranged fetches share the same transport setup, so they negotiate
   HTTP/2 too; downloads to disk stay on HTTP/1.1. libcurl is also told not to wait for unfinished
   name lookups when the app closes.
9. **Dependency pins**: ps5-homebrew-ui at commit `c47ef8ec011123c0e44a86d844a4f0a5f3073d5a` (UI
   1.8.0) and the ps5-opengl SDK 1.0.5, instead of the older ones the framework pins at addresses
   that are gone.

Firmware 14.00 to 14.42 needs no patch any more: the payload SDK the framework pins knows it.

`build.sh` refuses to build when any patch is missing. The setup script is safe to run again.
Patches 2 to 9 are recognised by marker comments that keep the project's earlier name
(`updates-helper: ...`), so checkouts patched before the rename are not patched twice.

The development helpers `scripts/deploy.sh` and `scripts/console-read.sh` talk to the console
through a PS5Upload engine: set `PS5_ADDR` to the console's address (required) and, if the engine
is not at `http://127.0.0.1:19113`, `PS5UPLOAD_ENGINE`.

All files of a release come from one local run of `scripts/make-release.sh --all`, with their
`SHA256SUMS`: the framework's build is not byte-for-byte reproducible (`eboot.bin` differs
between two builds of the same source), so files from two builds differ.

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
app/sce_sys/            home-screen tile (icon0.png; icon0.dds as retail titles ship it for system UI) and
                        backgrounds (generated by scripts/make-art.py)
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
