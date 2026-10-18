#!/usr/bin/env bash
# Capture a herdr pane as .ansi, .txt, .html and .png evidence.
# Usage: tools/evidence/snap.sh <herdr-pane-id> <out-dir> <name>
set -euo pipefail

if (( $# < 3 )); then
  echo "Cannot capture a frame. Supply a Herdr pane ID, output directory and frame name." >&2
  echo "Usage: tools/evidence/snap.sh <herdr-pane-id> <out-dir> <name>" >&2
  exit 1
fi

pane="$1"
out_dir="$2"
name="$3"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$out_dir"

herdr pane read "$pane" --source visible --format ansi >"$out_dir/$name.ansi"
herdr pane read "$pane" --source visible --format text >"$out_dir/$name.txt"
bun "$here/ansi-to-html.ts" "$out_dir/$name.ansi" "$out_dir/$name.html" "$name" >/dev/null

chromium --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=2400,1600 --screenshot="$out_dir/$name.raw.png" "file://$out_dir/$name.html" 2>/dev/null
magick "$out_dir/$name.raw.png" -trim +repage "$out_dir/$name.png"
rm -f "$out_dir/$name.raw.png"
echo "$out_dir/$name.png"
