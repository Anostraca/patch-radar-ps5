# Changelog

## 01.000.008

- Security update of the network libraries: curl 8.24.0 and nghttp2 1.72.0. The curl in earlier
  versions has known vulnerabilities, one of them in the kind of request the app uses to ask for
  official versions.
- Newer framework, controller and graphics libraries (PS5 React, ps5-homebrew-ui 1.8.0, ps5-opengl
  1.0.5). Buttons held while a system menu over the app closes now count only after they are
  released.
- Support for firmware 14.00 to 14.42 now comes with the updated payload SDK instead of a patch of
  this project. This version is tested on 13.60 only: if it cannot read your installed games on
  14.x, please say so in issue #2.

## 01.000.007

- Firmware 14.00 to 14.42 works: the helper that gets the app its file access ended at once on
  these firmwares, so the app said that it cannot read installed games although the jailbreak was
  running (issue #2). Confirmed by a user on 14.42; the other 14.x versions are only checked in an
  emulator.
- That message now also names an unsupported firmware as a possible cause.

## 01.000.006

- New source `padrino`, on by default: a community version list with titles and versions the
  other lists do not have. It can be switched off on the Sources screen like every other source.
- `superpsx`: a game is found when the site also lists another game whose name starts with the
  same words. ELDEN RING was passed over because of Elden Ring Nightreign. The first check after
  the update may read the site's whole listing once more (about 4 to 6 minutes, in the background).
- The `official-sony` source is gone. It was off by default; `official-prospero` and
  `official-orbis` show the official versions. Its entry in an existing `sources.json` is ignored.
- The release files no longer carry folder names of the computer they were built on.
- Firmware 14.x still does not work in this version. Support for it is in beta (issue #2): the test
  build 01.000.005 has it, this version does not.

## 01.000.004

- Triangle and Square work while a refresh is in progress: the refresh they ask for is shown as
  `QUEUED` and starts when the one in progress is through, its notes included. Until now such a
  press was ignored without a word.

## 01.000.003

- Games on an M.2 SSD or on USB extended storage are listed too. Only the internal app folder was
  read before, so a game installed straight to another drive could be missing (issue #1).
- USB extended storage is not tested with a real drive yet. If your USB games are still missing,
  please say so in issue #1.

## 01.000.002

- Requests use HTTP/2 where a site offers it, and HTTP/1.1 otherwise. The console build now
  carries libnghttp2 and a libcurl built with it.
- Correction to 01.000.001: the `dlpsgame` source did not work again on the console. The site
  also refuses HTTP/1.1, which was all the console build spoke.
- Faster refresh: up to eight requests at once instead of four, with a limit per host (the
  `overdrive` list's host up to six, the two patch-history sites three, every other site two).
  `superpsx` keeps its one request a second.
- The progress bar covers games and official versions only. Patch notes keep loading in the
  background, shown as `LOADING NOTES`; a new refresh waits until they are through.
- Menu music reworked: the old track is softer, two new tracks joined it, and the three play
  in rotation, a few minutes each, starting with a random one.
- The app's version is shown in the bottom right corner.

## 01.000.001

- The `dlpsgame` source works again: the app now tells the sites it asks its own name,
  `PatchRadar/<version>` (this release: `PatchRadar/01.000.001`), instead of the framework's
  default name, which that site refuses.
- The `superpsx` source works again: the site moved its PS5 listing to a new address.
- The release zip no longer carries four framework helper files the app never opens.

## 01.000.000

First public release.

- Reads installed PS5 and PS4 games and their versions from local files on the console.
- Shows per game the installed version, the newest version named by community version lists
  (with format, region and, where given, size), and the newest official version with date,
  size and required firmware.
- Warns when a newer official version needs a newer firmware than the console has.
- Short official change-log preview for PS4 games; optional unofficial patch-notes preview for
  PS5 games, shown only when it matches a newer official version.
- Second unofficial patch-notes source, `notes-mp1st`, on by default (it sends game names to
  one more site; switch it off on the Sources screen): PS5 and PS4 games, looked up by name, one request per game with a
  newer official version.
- A note is attached to the version number in its post title that equals an official version,
  and only when the post date is close to that version's date.
- Filters: All, Updates, Needs FW, Up to date, Unknown, Hidden. Hide or show a game with L2.
- Format filter, a row of choices under the status tabs, stepped with the d-pad's Left and
  Right: `ANY`, or only games listed in one format (PKG, EXFAT, FFPFSC, ...); under Updates,
  only games with a newer version in that format. An `overdrive` entry that names no format
  takes a format word from its label when there is one.
- `CHANGELOG` block per game: the notes of the newer official versions as short lines, newest
  version first, each under a small line with its version, date and source.
- Sources screen with each source's state, last success and last error; Cross switches a
  source on or off (also editable in `sources.json`). The list scrolls when it has more than
  ten sources.
- Optional `superpsx` source, on by default: walks the site's public listing pages one request
  at a time, confirms a match by the title ID on the game's page, keeps version, region and
  size, and stores the path of each matched game's listing page; checked once a day. Each run
  keeps a small tally of game pages that stated no version (counts, field names, value shapes).
- Original menu music, switched on or off on the Sources screen.
- Controller button pictures in the hints, a progress bar while refreshing, local date and time
  under the firmware, and a question before the app exits.
- The header clock takes the time zone from the console's own UTC-to-local conversion, with the
  C library's local time as a second witness.
- Console art: home-screen tile (also as `icon0.dds`, the form retail titles ship for system UI such as the control center) and
  backgrounds.
- Screen drawn from a local cache; background refresh on start and whenever a source is due
  while open, or on request for all games or one game. A refresh reads the installed games
  again first, so games installed, updated or removed while the app is open are picked up.
- Several requests at once, per-host limits, time limits, and back-off for sources that fail
  or ask to slow down; failing sources keep their older results, marked stale.
- Versions that community lists write in short form (for example `1.004`) are matched against known
  official versions.
- No downloads, no download links, no installation, no accounts.
- Release files: `PPSA99562.zip` (the title folder), and for ShadowMountPlus the images
  `PatchRadar-PPSA99562.ffpkg` (UFS2, recommended) and `PatchRadar-PPSA99562.exfat`, with
  `SHA256SUMS`.
