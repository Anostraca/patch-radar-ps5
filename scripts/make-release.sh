#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build the title and pack the release files into release/ (in the project folder, not tracked):
#   release/PPSA99562.zip   one top folder, PPSA99562/ (eboot.bin, sce_sys/, notices/, ...); its
#                           notices/ also hold ChakraPetch-OFL.txt and PatchRadar-NOTICE.txt (NOTICE.md)
#   release/param.json      the sce_sys/param.json the build generated (titleId, contentVersion)
#   release/SHA256SUMS      sha256 of the zip and of each image made in this run
#   release/PatchRadar-PPSA99562.exfat   only with --with-exfat (scripts/make-exfat.sh, macOS)
#   release/PatchRadar-PPSA99562.ffpkg   only with --with-ffpkg (scripts/make-ffpkg.sh, macOS and
#                           the PS5Upload desktop app's engine)
# The zip is reproducible: sorted entries, fixed dates and modes, no macOS metadata files, so the
# same built folder always gives the same sha256. At the end the release files are listed with
# their size and sha256.
#
# Usage: make-release.sh [--all] [--with-exfat] [--with-ffpkg] [--strip-unused-helpers]
#   --all                   both images, the same as --with-exfat --with-ffpkg
#   --strip-unused-helpers  leave out the framework helpers this app never opens: pkg-installer.elf,
#                           rar-extract.elf, browser-capture.elf, relauncher.elf (lapy.elf stays:
#                           the framework sends it at start-up for file-system access). Off by
#                           default until a console run without them has been checked.
# Never touches the console.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(dirname "$HERE")
T=${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}
R=$T/ps5-react
TITLE_ID=PPSA99562
SRC=$R/dist/$TITLE_ID
OUT=$ROOT/release
ZIP=$OUT/$TITLE_ID.zip
EXFAT_NAME=PatchRadar-$TITLE_ID.exfat
FFPKG_NAME=PatchRadar-$TITLE_ID.ffpkg
UNUSED_HELPERS=(pkg-installer.elf rar-extract.elf browser-capture.elf relauncher.elf)

die() { echo "make-release: $*" >&2; exit 1; }
sha256_of() { shasum -a 256 "$1" | cut -d' ' -f1; }

with_exfat=0
with_ffpkg=0
strip_helpers=0
for arg in "$@"; do
  case $arg in
    --all) with_exfat=1; with_ffpkg=1 ;;
    --with-exfat) with_exfat=1 ;;
    --with-ffpkg) with_ffpkg=1 ;;
    --strip-unused-helpers) strip_helpers=1 ;;
    -h|--help) sed -n '3,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $arg (see --help)" ;;
  esac
done

"$HERE/build.sh"
[ -f "$SRC/eboot.bin" ] || die "$SRC/eboot.bin is missing after the build"
[ -f "$SRC/sce_sys/param.json" ] || die "$SRC/sce_sys/param.json is missing after the build"
PY=$R/.venv/bin/python3
[ -x "$PY" ] || die "$PY is missing; run scripts/setup-toolchain.sh"

# The folder that is packed: a copy of the built one without extended attributes, macOS metadata
# files and (with --strip-unused-helpers) the unused helpers.
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/make-release.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
cp -RX "$SRC" "$STAGE/$TITLE_ID"
find "$STAGE" \( -name '._*' -o -name '.DS_Store' \) -exec rm -rf {} +
if [ "$strip_helpers" = 1 ]; then
  for name in "${UNUSED_HELPERS[@]}"; do
    rm -f "$STAGE/$TITLE_ID/$name"
    echo "left out: $name"
  done
fi
[ -f "$STAGE/$TITLE_ID/lapy.elf" ] || die "lapy.elf is missing from the built folder; the app needs it at start-up"
# The project's own notices beside the framework's: the framework build writes only Inter's font
# licence. Only the staged copy changes; the hashes the framework checks (its receipt, verify.py)
# cover the built folder and its own zip, and nothing on the console reads a list of files.
for pair in "app/assets/ChakraPetch-LICENSE.txt:ChakraPetch-OFL.txt" "NOTICE.md:PatchRadar-NOTICE.txt"; do
  [ -f "$ROOT/${pair%%:*}" ] || die "${pair%%:*} is missing"
  [ ! -e "$STAGE/$TITLE_ID/notices/${pair#*:}" ] || die "notices/${pair#*:} already exists in the built folder"
  cp "$ROOT/${pair%%:*}" "$STAGE/$TITLE_ID/notices/${pair#*:}"
done

mkdir -p "$OUT"
# Sorted entries (directories too), a fixed date, 0644 files and 0755 directories, deflate level 9.
"$PY" -I - "$STAGE" "$TITLE_ID" "$ZIP.tmp" <<'PY'
import os, sys, zipfile
stage, top, out = sys.argv[1:4]
DATE = (2026, 1, 1, 0, 0, 0)
entries = []
for directory, folders, files in os.walk(os.path.join(stage, top)):
    folders.sort()
    rel = os.path.relpath(directory, stage).replace(os.sep, "/")
    entries.append((rel + "/", None))
    entries += [(rel + "/" + name, os.path.join(directory, name)) for name in files]
with zipfile.ZipFile(out, "w") as package:
    for name, path in sorted(entries):
        info = zipfile.ZipInfo(name, DATE)
        info.create_system = 3
        if path is None:
            info.external_attr = (0o40755 << 16) | 0x10
            package.writestr(info, b"")
        else:
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            with open(path, "rb") as source:
                package.writestr(info, source.read(), compresslevel=9)
PY
mv -f "$ZIP.tmp" "$ZIP"

# Checks on the finished zip: one top folder, no macOS metadata, the same files as the stage.
names=$(unzip -Z1 "$ZIP")
! printf '%s\n' "$names" | grep -v "^$TITLE_ID/" >/dev/null || die "$ZIP has entries outside $TITLE_ID/"
! printf '%s\n' "$names" | grep -E '(^|/)(\._|\.DS_Store$)' >/dev/null || die "$ZIP holds macOS metadata files"
unzip -tq "$ZIP" >/dev/null || die "$ZIP does not test clean"
zip_files=$(printf '%s\n' "$names" | grep -vc '/$' || true)
stage_files=$(find "$STAGE/$TITLE_ID" -type f | wc -l | tr -d ' ')
[ "$zip_files" = "$stage_files" ] || die "$ZIP holds $zip_files files, the staged folder $stage_files"

cp "$STAGE/$TITLE_ID/sce_sys/param.json" "$OUT/param.json"

sums="$(sha256_of "$ZIP")  $TITLE_ID.zip"
if [ "$with_exfat" = 1 ]; then
  "$HERE/make-exfat.sh" "$STAGE/$TITLE_ID"
  cp "$T/out/$EXFAT_NAME" "$OUT/$EXFAT_NAME"
  sums="$sums
$(sha256_of "$OUT/$EXFAT_NAME")  $EXFAT_NAME"
elif [ -f "$OUT/$EXFAT_NAME" ]; then
  echo "note: $OUT/$EXFAT_NAME is from an earlier run and is not in SHA256SUMS"
fi
if [ "$with_ffpkg" = 1 ]; then
  "$HERE/make-ffpkg.sh" "$STAGE/$TITLE_ID"
  cp "$T/out/$FFPKG_NAME" "$OUT/$FFPKG_NAME"
  sums="$sums
$(sha256_of "$OUT/$FFPKG_NAME")  $FFPKG_NAME"
elif [ -f "$OUT/$FFPKG_NAME" ]; then
  echo "note: $OUT/$FFPKG_NAME is from an earlier run and is not in SHA256SUMS"
fi
printf '%s\n' "$sums" > "$OUT/SHA256SUMS"

echo "zip top level:"
printf '%s\n' "$names" | awk -F/ 'NF <= 2 || (NF == 3 && $3 == "") { print "  " $0 }'
echo "zip: $ZIP"
echo "sha256: $(sha256_of "$ZIP")"
echo "size: $(stat -f%z "$ZIP") bytes, $zip_files files"
echo "param.json: $OUT/param.json ($(grep -E '"(titleId|contentVersion)"' "$OUT/param.json" | tr -d ' \n' | sed 's/,$//'))"
echo "SHA256SUMS: $OUT/SHA256SUMS"
echo "release files:"
while read -r sum name; do
  printf '  %-34s %11s bytes  %s\n' "$name" "$(stat -f%z "$OUT/$name")" "$sum"
done < "$OUT/SHA256SUMS"
