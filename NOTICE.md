# Notices

Patch Radar
Copyright (C) 2026 Patch Radar contributors
Licensed under the GNU General Public License, version 3 or (at your option) any later version.
See [LICENSE](LICENSE).

## PS5 React

Patch Radar is built on PS5 React, pinned to commit `7ebb91f44707f7d5e5728bdc7e5bb0f177021e3b`.
Its framework-owned code is GPL-3.0-or-later with an additional attribution term (GPLv3 section
7(b); a copy is in [LICENSE-ATTRIBUTION](LICENSE-ATTRIBUTION)), which requires this credit to be
kept:

    PS5 React — created by half144 and PS5 React contributors.
    https://github.com/half144/ps5-react

The app shows the same credit on its Sources screen.

## Third-party material in this repository

| Material | Licence | Notes |
|---|---|---|
| `app/assets/Inter-Regular.ttf` (Inter font) | SIL Open Font License 1.1, Copyright The Inter Project Authors | Licence text: `app/assets/Inter-LICENSE.txt` (copyright line checked against the font's own name table). |
| `app/assets/ChakraPetch-Medium.ttf`, `app/assets/ChakraPetch-SemiBold.ttf` (Chakra Petch font) | SIL Open Font License 1.1, Copyright 2018 The Chakra Petch Project Authors | Licence text: `app/assets/ChakraPetch-LICENSE.txt`. |
| `app/assets/sounds/*.wav` (interface sounds) | CC BY 4.0, derived from Google's Material Design sound resources, (c) Google | `app/assets/sounds/NOTICE.txt`; sources and changes in the framework's `licenses/material-sounds-NOTICE.txt`. |

The menu music (`app/assets/music/*.loop.wav`, three tracks) is original to Patch Radar: `scripts/make-music.py` generates it, and it is under the project's licence (GPL-3.0-or-later); see `app/assets/music/NOTICE.txt`.

## Third-party components in a build

A build of Patch Radar contains the framework and the components it links or ships. Each keeps
its own licence and notices. The build writes their full licence texts and notices to the
`notices/` folder inside the title folder (`PPSA99562/notices/`); keep that folder with every copy
you distribute. At the pinned commit it covers, among others:

| Component | Licence |
|---|---|
| PS5 React | GPL-3.0-or-later with attribution term |
| Embedded React (engine, QuickJS bridge, reconciler) | Apache-2.0 |
| ps5-homebrew-ui | GPL-3.0-or-later |
| ps5-opengl SDK | GPL and per-component (Mesa) licences |
| ProsperoStore filesystem-access client | GPL-3.0-or-later |
| Lapy helper | MIT (protocol LGPL-2.1-or-later, ps5log GPL-3.0-or-later) |
| React, React reconciler, QuickJS-ng | MIT |
| HarfBuzz | Old MIT licence |
| SheenBidi | Apache-2.0 |
| stb_image | public domain or MIT |
| curl, OpenSSL, zlib, zstd, libpsl (networking ports) | their own licences, in `notices/networking/` |
| libarchive, liblzma, bzip2 (archive ports) | BSD, public domain, bzip2 licence |
| Mozilla CA certificates (`certs/cacert.pem`) | MPL-2.0 |
| UnRAR (only in the separate `rar-extract.elf`) | UnRAR licence |
| LZMA SDK (only in `rar-extract.elf`) | public domain |
| Browser-capture helper, adapted from Orbit Store 1.0.1 | GPL-3.0-or-later |
| Inter font | SIL Open Font License 1.1 |
| Chakra Petch font (from this repository) | SIL Open Font License 1.1 |
| Material Design interface sounds | CC BY 4.0 |

The authoritative list is the framework's `NOTICE`, `docs/DEPENDENCIES.md`,
`dependencies.lock.json` and `licenses/` at the pinned commit, and the generated `notices/` folder.

The framework's build also places its helper programs in every title folder
(`pkg-installer.elf`, `rar-extract.elf`, `relauncher.elf`, `browser-capture.elf`, `lapy.elf`).
The framework sends `lapy.elf` at start-up for file-system access. The other four are opened only
by framework features Patch Radar's code does not use (package install, archive extraction, browser
capture, exit with relaunch); `scripts/make-release.sh --strip-unused-helpers` leaves them out of
the zip (off by default until a console run without them has been checked).

## Complete corresponding source

The complete corresponding source of a Patch Radar build is:

1. this repository, at the tag of the release;
2. PS5 React at commit `7ebb91f44707f7d5e5728bdc7e5bb0f177021e3b`, with the dependencies and
   revisions pinned in its `dependencies.lock.json` (`scripts/setup-toolchain.sh` names the
   mirror used for the two that are no longer at their original address);
3. the six local framework patches that `scripts/setup-toolchain.sh` applies:
   - data root: the framework's cache and log go to `/data/patch-radar`;
   - firmware detection: the console's own firmware version is reported;
   - request pool: four request services instead of one;
   - request pool stats: a short summary of what the pool did, in the log;
   - sound loop: looping playback of one clip, used for the menu music;
   - utc offset (v2): the console's local time offset from UTC, for the header clock, read
     through a direct import of `sceKernelConvertUtcToLocaltime` with the C library's local
     time as a second witness.

Running `scripts/setup-toolchain.sh` and `scripts/build.sh` reproduces the build from these.
