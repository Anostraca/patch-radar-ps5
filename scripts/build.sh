#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build app/ into $PATCH_RADAR_TOOLCHAIN/ps5-react/dist/PPSA99562 (output stays outside the project folder).
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(dirname "$HERE")
T=${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}
case $T in /*) ;; *) T=$PWD/$T ;; esac
R=$T/ps5-react
TITLE_ID=PPSA99562

# The framework source that setup-toolchain.sh patches to keep its files under /data/patch-radar.
# A checkout patched for the old data folder (/data/updates-helper) counts as unpatched and is
# upgraded by the setup.
PATCHED=$R/native/ps5/filesystem_access.cpp
unpatched() {
  [ ! -f "$PATCHED" ] || ! grep -q '/data/patch-radar' "$PATCHED" \
    || grep -q -e '/data/ps5-react' -e '/data/updates-helper' "$PATCHED"
}
# The patches below are recognised by marker comments in the framework sources. The markers keep
# the text "updates-helper:" (the project's earlier name) so that checkouts patched before the
# rename stay recognised and are never patched twice.
# The framework sources that setup-toolchain.sh patches to report the console's own firmware
# (13.60.00.07, not the 13.590.001 of the call the framework makes). "v2": a checkout that carries
# the first version of the patch counts as unpatched and is upgraded by the setup.
FIRMWARE_PATCHED=$R/native/ps5/host_platform.cpp
FIRMWARE_HEADER_PATCHED=$R/native/shared/host_api.hpp
firmware_unpatched() {
  ! grep -qF 'updates-helper: numeric firmware v2' "$FIRMWARE_PATCHED" 2>/dev/null \
    || ! grep -qF 'updates-helper: numeric firmware v2' "$FIRMWARE_HEADER_PATCHED" 2>/dev/null
}
# The framework source that setup-toolchain.sh patches so that several web requests run at once:
# REQUEST_POOL_SIZE of them (read from setup-toolchain.sh). A checkout patched for another size counts
# as unpatched and is patched again by the setup.
POOL_PATCHED=$R/native/shared/network.cpp
REQUEST_POOL_SIZE=$(sed -n 's/^REQUEST_POOL_SIZE=\([0-9][0-9]*\)$/\1/p' "$HERE/setup-toolchain.sh")
pool_unpatched() {
  [ -z "$REQUEST_POOL_SIZE" ] \
    || ! grep -qxF "constexpr unsigned request_workers = $REQUEST_POOL_SIZE, max_requests = 16; // updates-helper: request pool size." "$POOL_PATCHED" 2>/dev/null
}
# The same source, patched once more so the pool says in the log what it did.
stats_unpatched() { ! grep -qF 'updates-helper: request pool stats' "$POOL_PATCHED" 2>/dev/null; }
# The framework sources that setup-toolchain.sh patches for Sound.loop/Sound.stopLoop (menu music). "v2":
# a checkout that carries the first version of the patch counts as unpatched and is upgraded by the setup.
LOOP_PATCHED=("$R/native/shared/sound_api.cpp" "$R/runtime/js/native.js" "$R/tools/bundle.mjs")
loop_unpatched() {
  local f
  for f in "${LOOP_PATCHED[@]}"; do grep -qF 'updates-helper: sound loop v2' "$f" 2>/dev/null || return 0; done
  return 1
}
# The framework sources that setup-toolchain.sh patches for DeviceInfo.utcOffsetMinutes (the header clock). "v2":
# a checkout that carries the first version of the patch counts as unpatched and is upgraded by the setup.
UTC_PATCHED=("$R/native/shared/host_api.hpp" "$R/native/shared/host_api.cpp" "$R/native/ps5/host_platform.cpp" "$R/native/desktop/host_platform.cpp")
utc_unpatched() {
  local f
  for f in "${UTC_PATCHED[@]}"; do grep -qF 'updates-helper: utc offset v2' "$f" 2>/dev/null || return 0; done
  return 1
}
# The framework source that setup-toolchain.sh patches so that every request names the app,
# PatchRadar/<version of app/app.json>. A checkout patched for another version counts as unpatched
# and is patched again by the setup.
CLIENT_PATCHED=$R/native/shared/network.cpp
APP_VERSION=$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version))' "$ROOT/app/app.json" 2>/dev/null || true)
client_unpatched() {
  ! grep -qF "set(CURLOPT_USERAGENT, \"PatchRadar/$APP_VERSION\"); // updates-helper: client name." "$CLIENT_PATCHED" 2>/dev/null
}
# The framework sources that setup-toolchain.sh patches so that the title speaks HTTP/2 (v3: HTTP/1.1
# where libcurl has no HTTP/2, no wait for name lookups at exit) and links the libcurl.a and libnghttp2.a it builds under $T/http2/out.
# Also unpatched: libraries whose stamp does not name the recipe revision and tarball hashes pinned in
# setup-toolchain.sh (read from there; an empty read counts as unpatched), or that no longer hash to
# the values the stamp recorded.
HTTP2_PATCHED=("$R/tools/build_ps5.py" "$R/native/shared/network.cpp")
HTTP2_STAMP=$T/http2/out/.complete
pinned() { sed -n "s/^$1=\\([0-9a-f][0-9a-f]*\\)\$/\\1/p" "$HERE/setup-toolchain.sh"; }
H2_RECIPE=$(pinned H2_RECIPE)
NGHTTP2_SHA256=$(pinned NGHTTP2_SHA256)
CURL_SHA256=$(pinned CURL_SHA256)
http2_unpatched() {
  local lib
  grep -qF 'updates-helper: http2' "${HTTP2_PATCHED[0]}" 2>/dev/null || return 0
  grep -qF 'updates-helper: http2 v3' "${HTTP2_PATCHED[1]}" 2>/dev/null || return 0
  [ -n "$H2_RECIPE" ] && [ -n "$NGHTTP2_SHA256" ] && [ -n "$CURL_SHA256" ] || return 0
  grep -qx "recipe $H2_RECIPE" "$HTTP2_STAMP" 2>/dev/null || return 0
  grep -qxE "nghttp2 [^ ]+ $NGHTTP2_SHA256" "$HTTP2_STAMP" || return 0
  grep -qxE "curl [^ ]+ $CURL_SHA256" "$HTTP2_STAMP" || return 0
  for lib in libcurl.a libnghttp2.a; do
    [ -f "$T/http2/out/lib/$lib" ] || return 0
    grep -qxF "$lib $(shasum -a 256 "$T/http2/out/lib/$lib" | cut -d' ' -f1)" "$HTTP2_STAMP" || return 0
  done
  return 1
}

# The framework commit pinned in setup-toolchain.sh; a checkout at another one is moved by the setup.
FRAMEWORK_REV=$(pinned FRAMEWORK_REV)
framework_outdated() { [ -z "$FRAMEWORK_REV" ] || [ "$(git -C "$R" rev-parse HEAD 2>/dev/null)" != "$FRAMEWORK_REV" ]; }

# The ps5-homebrew-ui and ps5-opengl pins of setup-toolchain.sh, in the framework's lock, build
# script and the dependency list that the title ships.
pins_unpatched() {
  local pin
  for pin in PLATFORM_REV OPENGL_SHA256 OPENGL_MANIFEST_SHA256; do
    [ -n "$(pinned $pin)" ] && grep -qF "\"$(pinned $pin)\"" "$R/dependencies.lock.json" 2>/dev/null || return 0
  done
  grep -qF "revision \`$(pinned PLATFORM_REV)\`" "$R/docs/DEPENDENCIES.md" 2>/dev/null || return 0
  ! grep -qF 'updates-helper: dependency pins' "$R/tools/build_ps5.py" 2>/dev/null
}

# Setup check: a missing checkout or venv, or a checkout without one of the patches, is prepared first.
if [ ! -d "$R" ] || [ ! -x "$R/.venv/bin/python3" ] || unpatched || firmware_unpatched || pool_unpatched || stats_unpatched || loop_unpatched || utc_unpatched || client_unpatched || http2_unpatched || framework_outdated || pins_unpatched; then
  "$HERE/setup-toolchain.sh"
fi
if unpatched; then
  echo "build: $PATCHED is missing or does not name only /data/patch-radar after setup-toolchain.sh;" >&2
  echo "build: the title would write outside /data/patch-radar, so nothing was built" >&2
  exit 1
fi
if firmware_unpatched; then
  echo "build: $FIRMWARE_PATCHED or $FIRMWARE_HEADER_PATCHED is missing or lacks the numeric-firmware" >&2
  echo "build: patch (v2) after setup-toolchain.sh; the title would report a wrong firmware, so nothing was built" >&2
  exit 1
fi
if pool_unpatched; then
  echo "build: $POOL_PATCHED is missing or lacks the request-pool patch for ${REQUEST_POOL_SIZE:-?} members after" >&2
  echo "build: setup-toolchain.sh; the title's web requests would not run as many at once, so nothing was built" >&2
  exit 1
fi
if stats_unpatched; then
  echo "build: $POOL_PATCHED lacks the request-pool stats patch after setup-toolchain.sh;" >&2
  echo "build: the log would not say what the request pool did, so nothing was built" >&2
  exit 1
fi
if loop_unpatched; then
  echo "build: ${LOOP_PATCHED[*]} lack the sound-loop patch (v2) after setup-toolchain.sh;" >&2
  echo "build: the menu music could not loop (and its clip exceeds the 10 s cap), so nothing was built" >&2
  exit 1
fi
if utc_unpatched; then
  echo "build: ${UTC_PATCHED[*]} lack the utc-offset patch (v2) after setup-toolchain.sh;" >&2
  echo "build: the header clock would never show, so nothing was built" >&2
  exit 1
fi
if client_unpatched; then
  echo "build: $CLIENT_PATCHED lacks the client-name patch for PatchRadar/$APP_VERSION after setup-toolchain.sh;" >&2
  echo "build: the title would not say its own name to the sites, so nothing was built" >&2
  exit 1
fi
if http2_unpatched; then
  echo "build: ${HTTP2_PATCHED[*]} lack the http2 patch (v3), or $T/http2/out does not hold the libcurl.a and" >&2
  echo "build: libnghttp2.a pinned in setup-toolchain.sh, after setup-toolchain.sh; the title would not speak" >&2
  echo "build: HTTP/2 as pinned, so nothing was built" >&2
  exit 1
fi
if framework_outdated; then
  echo "build: $R is not at the framework commit pinned in setup-toolchain.sh (${FRAMEWORK_REV:-?})," >&2
  echo "build: so nothing was built" >&2
  exit 1
fi
if pins_unpatched; then
  echo "build: $R does not hold the ps5-homebrew-ui and ps5-opengl pins of setup-toolchain.sh, so nothing was built" >&2
  exit 1
fi
# The JS client (app/src/core/http.js, MAX_IN_FLIGHT) and the native request pool must be as wide as
# each other: a narrower pool makes requests wait for a member, a wider one runs idle threads.
HTTP_JS=$ROOT/app/src/core/http.js
JS_WIDTH=$(sed -n 's/^export const MAX_IN_FLIGHT = \([0-9][0-9]*\);$/\1/p' "$HTTP_JS" 2>/dev/null || true)
if [ -z "$JS_WIDTH" ] || [ "$JS_WIDTH" != "$REQUEST_POOL_SIZE" ]; then
  echo "build: $HTTP_JS must contain exactly one line 'export const MAX_IN_FLIGHT = $REQUEST_POOL_SIZE;'" >&2
  echo "build: (found: '$(printf '%s' "${JS_WIDTH:-none}" | tr '\n' ' ')'), the native request pool's size (REQUEST_POOL_SIZE in setup-toolchain.sh);" >&2
  echo "build: the JS client and the pool would disagree, so nothing was built" >&2
  exit 1
fi

# The C libraries' assert() texts name their source files: without this the title would carry this
# Mac's home folder. An option for every clang run (the compiler driver reads this variable).
T_REAL=$(cd "$T" && pwd -P)
export CCC_OVERRIDE_OPTIONS="# +-ffile-prefix-map=$T_REAL=toolchain +-ffile-prefix-map=$T=toolchain"
# The bundle names every module by its path as seen from the framework's folder, and those names are
# in eboot.bin: built from a copy next to the framework, they do not say where this project lies.
APP_COPY=$T_REAL/project/app
rm -rf "$APP_COPY"
mkdir -p "$T_REAL/project"
cp -R "$ROOT/app" "$APP_COPY"
cd "$R"
PATH="$R/.venv/bin:$PATH" python3 tools/cli.py build --app-dir "$APP_COPY"

[ -f "$R/dist/$TITLE_ID/eboot.bin" ] || { echo "build: $R/dist/$TITLE_ID/eboot.bin is missing" >&2; exit 1; }
# Absolute paths, and this project's folder as a path relative to the framework's.
ROOT_REAL=$(cd "$ROOT" && pwd -P)
ROOT_REL=${ROOT_REAL#"$(cd "$HOME" && pwd -P)"/}
if LC_ALL=C grep -rqaF -e "$HOME/" -e "$T_REAL/" -e "$ROOT_REAL/" -e "../${ROOT_REL#/}/" "$R/dist/$TITLE_ID"; then
  echo "build: a file in $R/dist/$TITLE_ID names a folder of this Mac; do not publish it" >&2
  exit 1
fi
# Retail titles ship the tile as icon0.dds too (system UI such as the control center's bar is expected to read it); the framework's check (PASS line above)
# covers icon0.png and the backgrounds only. Same layout as a retail title: 512x512 BC7_UNORM, DX10
# header, one mip level.
ICON_DDS=$R/dist/$TITLE_ID/sce_sys/icon0.dds
cmp -s "$ROOT/app/sce_sys/icon0.dds" "$ICON_DDS" \
  || { echo "build: $ICON_DDS is missing or differs from app/sce_sys/icon0.dds" >&2; exit 1; }
"$R/.venv/bin/python3" -I - "$ICON_DDS" <<'PY' || { echo "build: $ICON_DDS is not a 512x512 BC7 DDS" >&2; exit 1; }
import struct, sys
data = open(sys.argv[1], "rb").read()
height, width = struct.unpack_from("<II", data, 12)
dxgi, dimension, _, count, _ = struct.unpack_from("<5I", data, 128)
ok = (len(data) == 262292 and data[:4] == b"DDS " and data[84:88] == b"DX10" and (width, height) == (512, 512)
      and struct.unpack_from("<I", data, 28)[0] == 1 and (dxgi, dimension, count) == (98, 3, 1))
sys.exit(0 if ok else 1)
PY
echo "icon0.dds: 512x512 BC7_UNORM, $(stat -f%z "$ICON_DDS") bytes"
echo "dist: $R/dist/$TITLE_ID"
