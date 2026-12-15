#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build app/ into $PATCH_RADAR_TOOLCHAIN/ps5-react/dist/PPSA99562 (output stays outside the project folder).
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(dirname "$HERE")
T=${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}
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
# The framework source that setup-toolchain.sh patches so that four web requests run at once.
POOL_PATCHED=$R/native/shared/network.cpp
pool_unpatched() { ! grep -qF 'updates-helper: request pool' "$POOL_PATCHED" 2>/dev/null; }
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

# Setup check: a missing checkout or venv, or a checkout without one of the patches, is prepared first.
if [ ! -d "$R" ] || [ ! -x "$R/.venv/bin/python3" ] || unpatched || firmware_unpatched || pool_unpatched || stats_unpatched || loop_unpatched || utc_unpatched || client_unpatched; then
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
  echo "build: $POOL_PATCHED is missing or lacks the request-pool patch after setup-toolchain.sh;" >&2
  echo "build: the title's web requests would run one at a time, so nothing was built" >&2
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

cd "$R"
PATH="$R/.venv/bin:$PATH" python3 tools/cli.py build --app-dir "$ROOT/app"

[ -f "$R/dist/$TITLE_ID/eboot.bin" ] || { echo "build: $R/dist/$TITLE_ID/eboot.bin is missing" >&2; exit 1; }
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
