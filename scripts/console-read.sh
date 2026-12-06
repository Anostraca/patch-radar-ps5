#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Print a console text file to stdout (read-only), through the PS5Upload engine.
# Usage: PS5_ADDR=<console address> console-read.sh <console-path>      (at most the first 256 KiB)
# PS5UPLOAD_ENGINE defaults to http://127.0.0.1:19113.
set -euo pipefail

ENGINE=${PS5UPLOAD_ENGINE:-http://127.0.0.1:19113}
ADDR=${PS5_ADDR:-}

[ $# -eq 1 ] || { echo "usage: PS5_ADDR=<console address> $(basename "$0") <console-path>" >&2; exit 2; }
[ -n "$ADDR" ] || { echo "console-read: PS5_ADDR is not set; set it to the console's address" >&2; exit 2; }

BODY=$(node -e 'process.stdout.write(JSON.stringify({addr: process.argv[1], path: process.argv[2], max_bytes: 262144}))' "$ADDR" "$1")

RESPONSE=$(curl -sS --max-time 60 -X POST -H 'Content-Type: application/json' \
  --data-binary "$BODY" "$ENGINE/api/ps5/fs/read-preview") \
  || { echo "console-read: engine not reachable at $ENGINE" >&2; exit 1; }

# The engine returns {base64, size}; a failure is {error, code}.
printf '%s' "$RESPONSE" | node -e '
let text = "";
process.stdin.on("data", chunk => { text += chunk; });
process.stdin.on("end", () => {
  let reply;
  try { reply = JSON.parse(text); } catch { reply = null; }
  const encoded = reply && (typeof reply.base64 === "string" ? reply.base64 : reply.data);
  if (typeof encoded !== "string") {
    console.error("console-read: " + (reply && reply.error ? reply.error : "unexpected reply: " + text.slice(0, 200)));
    process.exit(1);
  }
  process.stdout.write(Buffer.from(encoded, "base64"));
});'
