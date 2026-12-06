#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Push the built title folder to the console through the PS5Upload engine and wait for its tile.
# Writes only to /data/homebrew/PPSA99562. Never launches or stops anything on the console.
# Needs PS5_ADDR (the console's address); PS5UPLOAD_ENGINE defaults to http://127.0.0.1:19113.
set -euo pipefail

ENGINE=${PS5UPLOAD_ENGINE:-http://127.0.0.1:19113}
ADDR=${PS5_ADDR:-}
T=${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}
R=$T/ps5-react
TITLE_ID=PPSA99562
SRC=$R/dist/$TITLE_ID
DEST=/data/homebrew/$TITLE_ID
JOB_TIMEOUT=300   # seconds to wait for the upload job
TILE_TIMEOUT=60   # seconds to wait for /user/app/<title id>

die() { echo "deploy: $*" >&2; exit 1; }

# json_field <key>: value of a top-level key of the JSON on stdin; empty when absent or not JSON.
json_field() {
  node -e '
let text = "";
process.stdin.on("data", chunk => { text += chunk; });
process.stdin.on("end", () => {
  try {
    const value = JSON.parse(text)[process.argv[1]];
    if (value !== undefined && value !== null) process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
  } catch {}
});' "$1"
}

[ -n "$ADDR" ] || die "PS5_ADDR is not set; set it to the console's address (PS5_ADDR=<ip> $0)"
[ -f "$SRC/eboot.bin" ] || die "$SRC/eboot.bin is missing; run scripts/build.sh first"

BODY=$(node -e 'process.stdout.write(JSON.stringify({addr: process.argv[1], src_dir: process.argv[2], dest_root: process.argv[3]}))' "$ADDR" "$SRC" "$DEST")

REPLY=$(curl -sS --max-time 60 -X POST -H 'Content-Type: application/json' \
  --data-binary "$BODY" "$ENGINE/api/transfer/dir") || die "engine not reachable at $ENGINE"

# The engine answers 202 {job_id}; the job's status is read from /api/jobs/<id> until it settles.
STATUS=$(printf '%s' "$REPLY" | json_field status)
JOB=$(printf '%s' "$REPLY" | json_field job_id)
if [ "$STATUS" != "done" ]; then
  [ -n "$JOB" ] || die "upload refused: $REPLY"
  waited=0
  while :; do
    REPLY=$(curl -sS --max-time 30 "$ENGINE/api/jobs/$JOB") || die "engine not reachable at $ENGINE"
    STATUS=$(printf '%s' "$REPLY" | json_field status)
    [ "$STATUS" = "running" ] || break
    [ "$waited" -lt "$JOB_TIMEOUT" ] || die "upload job $JOB still running after ${JOB_TIMEOUT}s"
    sleep 2
    waited=$((waited + 2))
  done
fi
[ "$STATUS" = "done" ] || die "upload failed (status: ${STATUS:-none}): $REPLY"
echo "uploaded: $SRC -> $ADDR:$DEST"

waited=0
while :; do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 -G \
    --data-urlencode "addr=$ADDR" --data-urlencode "path=/user/app/$TITLE_ID" \
    "$ENGINE/api/ps5/list-dir") || CODE=000
  if [ "$CODE" = "200" ]; then
    echo "tile registered"
    exit 0
  fi
  [ "$waited" -lt "$TILE_TIMEOUT" ] || die "no /user/app/$TITLE_ID after ${TILE_TIMEOUT}s (last HTTP $CODE)"
  sleep 5
  waited=$((waited + 5))
done
