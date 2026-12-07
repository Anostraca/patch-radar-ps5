#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Pack the built title folder into the .ffpkg image ShadowMount+ installs: a UFS2 file system with
# the title's files at its root (64 KiB blocks and fragments, the profile of ShadowMount+'s own
# mkufs2.sh). macOS has no UFS2 tools, so the image is written by the PS5Upload engine already
# installed on this Mac, run as a one-off command ("ps5upload-engine convert", no running engine
# needed) inside a sandbox that denies it any network access.
# Reads $PATCH_RADAR_TOOLCHAIN/ps5-react/dist/PPSA99562 (scripts/build.sh writes it) and writes
# $PATCH_RADAR_TOOLCHAIN/out/PatchRadar-PPSA99562.ffpkg. The image gets that name only after its
# checks: the engine reads every byte back, the superblock is UFS2 with 64 KiB blocks, and the
# image unpacked again holds the same files with the same sha256 (eboot.bin included).
# Usage: make-ffpkg.sh [title folder]   (another folder to pack, e.g. the one make-release.sh stages)
# PS5UPLOAD_ENGINE_BIN: the engine binary, when it is not where the PS5Upload app installs it.
# Never touches the console.
set -euo pipefail

T=${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}
R=$T/ps5-react
TITLE_ID=PPSA99562
SRC=${1:-$R/dist/$TITLE_ID}
NAME=PatchRadar-$TITLE_ID
ENGINE=${PS5UPLOAD_ENGINE_BIN:-$HOME/Library/Application Support/com.phantomptr.ps5upload/engine/ps5upload-engine}
PY=$R/.venv/bin/python3
BLOCK=65536      # UFS2 block and fragment size ShadowMount+ recommends

die() { echo "make-ffpkg: $*" >&2; exit 1; }
sha256_of() { shasum -a 256 "$1" | cut -d' ' -f1; }
count_files() { find "$1" -type f | wc -l | tr -d ' '; }
# sha256 and path of every file under a folder, sorted by path.
manifest() { (cd "$1" && find . -type f -print0 | sort -z | xargs -0 shasum -a 256); }

[ -f "$SRC/eboot.bin" ] || die "$SRC/eboot.bin is missing; run scripts/build.sh first"
[ -f "$SRC/sce_sys/param.json" ] || die "$SRC/sce_sys/param.json is missing"
[ -x "$ENGINE" ] || die "PS5Upload engine not found at $ENGINE; install the PS5Upload desktop app or set PS5UPLOAD_ENGINE_BIN (.ffpkg images need it: macOS cannot write UFS2)"
[ -x "$PY" ] || die "$PY is missing; run scripts/setup-toolchain.sh"
for tool in sandbox-exec shasum; do
  command -v "$tool" >/dev/null 2>&1 || die "missing host tool: $tool (this script is macOS only)"
done

# engine <arguments>: the engine's one-off command, without any network access.
engine() { sandbox-exec -p '(version 1)(allow default)(deny network*)' "$ENGINE" "$@"; }

mkdir -p "$T/out"
OUT=$(cd "$T/out" && pwd -P)/$NAME.ffpkg
WORK=$(mktemp -d "$T/out/make-ffpkg.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

SRC_COUNT=$(count_files "$SRC")
SRC_SUM=$(sha256_of "$SRC/eboot.bin")
echo "ffpkg: $SRC_COUNT files, UFS2, written by $(basename "$ENGINE")"

# Write. The engine reads the image back in full and exits non-zero (leaving nothing) when it differs.
engine convert "$SRC" --to ffpkg --out "$WORK/image" --name "$NAME" --full-verify >"$WORK/convert.log" 2>&1 \
  || { cat "$WORK/convert.log" >&2; die "the engine could not write the image"; }
IMG=$WORK/image/$NAME.ffpkg
[ -f "$IMG" ] || { cat "$WORK/convert.log" >&2; die "the engine did not write $IMG"; }

# Check the superblock (at 64 KiB): UFS2 magic, block and fragment size.
"$PY" -I - "$IMG" "$BLOCK" <<'PY' || die "the image is not UFS2 with $BLOCK-byte blocks and fragments"
import struct, sys
with open(sys.argv[1], "rb") as image:
    image.seek(65536)
    sb = image.read(1376)
block = int(sys.argv[2])
magic = struct.unpack_from("<I", sb, 1372)[0]
bsize, fsize = struct.unpack_from("<ii", sb, 48)
sys.exit(0 if (magic, bsize, fsize) == (0x19540119, block, block) else 1)
PY

# Check the content: unpack the image again and compare every file with the folder.
engine convert "$IMG" --to folder --out "$WORK/back" --name "$TITLE_ID" >"$WORK/back.log" 2>&1 \
  || { cat "$WORK/back.log" >&2; die "the engine could not unpack the image again"; }
BACK=$WORK/back/$TITLE_ID
[ -f "$BACK/eboot.bin" ] || die "the image holds no eboot.bin at its root"
IMG_COUNT=$(count_files "$BACK")
IMG_SUM=$(sha256_of "$BACK/eboot.bin")
[ "$IMG_COUNT" = "$SRC_COUNT" ] || die "the image holds $IMG_COUNT files, $SRC has $SRC_COUNT"
[ "$IMG_SUM" = "$SRC_SUM" ] || die "eboot.bin in the image differs from $SRC/eboot.bin"
diff <(manifest "$SRC") <(manifest "$BACK") >&2 || die "the image's files differ from $SRC (see above)"
echo "checked: engine read-back, UFS2 superblock ($BLOCK-byte blocks), $IMG_COUNT files with the same sha256, eboot.bin sha256 $IMG_SUM"

mv -f "$IMG" "$OUT"
bytes=$(stat -f%z "$OUT")
echo "image: $OUT ($bytes bytes, $((bytes / 1048576)) MiB)"
