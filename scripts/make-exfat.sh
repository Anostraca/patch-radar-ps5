#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Pack the built title folder into the exFAT image ShadowMount+ installs. macOS only, no sudo.
# Reads $PATCH_RADAR_TOOLCHAIN/ps5-react/dist/PPSA99562 (scripts/build.sh writes it) and writes
# $PATCH_RADAR_TOOLCHAIN/out/PatchRadar-PPSA99562.exfat. The image gets that name only after its checks:
# fsck, then a read-only mount whose file count and eboot.bin checksum match the folder.
# Usage: make-exfat.sh [title folder]   (another folder to pack, e.g. the one make-release.sh stages)
# Never touches the console.
set -euo pipefail

T=${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}
R=$T/ps5-react
TITLE_ID=PPSA99562
SRC=${1:-$R/dist/$TITLE_ID}
LABEL=PATCHRADAR
CLUSTER=8192     # bytes (8K)
SLACK_MB=32      # room beyond the files, for the filesystem's own tables

die() { echo "make-exfat: $*" >&2; exit 1; }
sha256_of() { shasum -a 256 "$1" | cut -d' ' -f1; }
count_files() { find "$1" -type f | wc -l | tr -d ' '; }

[ -f "$SRC/eboot.bin" ] || die "$SRC/eboot.bin is missing; run scripts/build.sh first"
for tool in hdiutil newfs_exfat fsck_exfat truncate shasum; do
  command -v "$tool" >/dev/null 2>&1 || die "missing host tool: $tool (this script is macOS only)"
done

mkdir -p "$T/out"
OUT=$(cd "$T/out" && pwd -P)/PatchRadar-$TITLE_ID.exfat   # resolved, as "hdiutil info" prints it
WORK=$OUT.tmp
ERR=$(mktemp "${TMPDIR:-/tmp}/make-exfat.XXXXXX")

# hdi <hdiutil arguments>: hdiutil without the "is deprecated" warning newer macOS prints on every
# call; its other messages still reach stderr.
hdi() {
  local status=0
  hdiutil "$@" 2>"$ERR" || status=$?
  grep -v 'is deprecated' "$ERR" >&2 || true
  return "$status"
}

# image_field <image file> <1|3>: device node (1) or mount point (3) the image is attached as, empty
# when it is not attached. Read from "hdiutil info" by image path: the output of "hdiutil attach" can
# list other disks' volumes too, and a device taken from there could be somebody else's. Every
# image has its own block after a line of "=": the path is forgotten there, so an image without a
# device line never answers with the device of the next one.
image_field() {
  hdi info | IMAGE=$1 awk -F'\t' -v field="$2" '
    /^=+$/ { path = "" }
    /^image-path/ { path = $0; sub(/^image-path *: /, "", path) }
    /^\/dev\/disk/ && path == ENVIRON["IMAGE"] && !seen++ { print $field }'
}
image_dev() { image_field "$1" 1; }
image_mount() { image_field "$1" 3; }

attach() { hdi attach -imagekey diskimage-class=CRawDiskImage "$@" "$WORK" >/dev/null; }

# Detach the work image, whatever state it is in. Unmounting also flushes the volume.
detach() {
  local dev
  dev=$(image_dev "$WORK")
  [ -n "$dev" ] || return 0
  hdi detach "$dev" >/dev/null || hdi detach -force "$dev" >/dev/null
}

# The work image is removed only once it is detached: deleting the file under an attached device
# would leave a disk nobody can find again by its path.
cleanup() {
  local status=$?
  if detach 2>/dev/null; then
    rm -f "$WORK"
  else
    echo "make-exfat: could not detach the work image; it is left at $WORK (see 'hdiutil info')" >&2
    [ "$status" -ne 0 ] || status=1
  fi
  rm -f "$ERR"
  exit "$status"
}
trap cleanup EXIT

[ -z "$(image_dev "$OUT")" ] || die "$OUT is attached as $(image_dev "$OUT"); detach it first"
detach   # a work image left attached by a killed run

SRC_COUNT=$(count_files "$SRC")
SRC_SUM=$(sha256_of "$SRC/eboot.bin")

# Size the image from what exFAT consumes: every file and every directory takes whole clusters.
clusters=$(find "$SRC" -type f -exec stat -f%z {} + |
  awk -v c="$CLUSTER" '{ n += int(($1 + c - 1) / c) } END { print n + 0 }')
dirs=$(find "$SRC" -type d | wc -l | tr -d ' ')
size=$(( ((clusters + dirs) * CLUSTER + SLACK_MB * 1048576 + 1048575) / 1048576 * 1048576 ))
echo "exFAT: $((size / 1048576)) MiB, $SRC_COUNT files, label $LABEL, cluster $CLUSTER"

rm -f "$WORK"
truncate -s "$size" "$WORK"

# Format.
attach -nomount
dev=$(image_dev "$WORK")
[ -n "$dev" ] || die "hdiutil did not attach $WORK"
newfs_exfat -R -v "$LABEL" -b "$CLUSTER" "$dev" >/dev/null
detach

# Fill. cp -X leaves extended attributes behind; what macOS still writes as "._name" files is removed.
attach -nobrowse
mnt=$(image_mount "$WORK")
{ [ -n "$mnt" ] && [ -d "$mnt" ]; } || die "$WORK did not mount"
cp -RX "$SRC/." "$mnt/"
find "$mnt" -name '._*' -type f -delete
rm -rf "$mnt/.Spotlight-V100" "$mnt/.fseventsd" "$mnt/.Trashes"
# No "sync" here: it waits for every mounted volume (a network backup in progress blocks it for
# minutes), and the unmount flushes this one.
detach

# Check the finished image: the filesystem first, then its content through a read-only mount.
attach -nomount
dev=$(image_dev "$WORK")
[ -n "$dev" ] || die "hdiutil did not reattach $WORK"
fsck_exfat -n "$dev" >/dev/null || die "fsck_exfat reports problems in the image"
detach

attach -readonly -nobrowse
mnt=$(image_mount "$WORK")
{ [ -n "$mnt" ] && [ -d "$mnt" ]; } || die "$WORK did not mount read-only"
IMG_COUNT=$(count_files "$mnt")
IMG_SUM=$(sha256_of "$mnt/eboot.bin")
detach
[ "$IMG_COUNT" = "$SRC_COUNT" ] || die "the image holds $IMG_COUNT files, $SRC has $SRC_COUNT"
[ "$IMG_SUM" = "$SRC_SUM" ] || die "eboot.bin in the image differs from $SRC/eboot.bin"
echo "checked: fsck clean, $IMG_COUNT files, eboot.bin sha256 $IMG_SUM"

mv -f "$WORK" "$OUT"
bytes=$(stat -f%z "$OUT")
echo "image: $OUT ($bytes bytes, $((bytes / 1048576)) MiB)"
