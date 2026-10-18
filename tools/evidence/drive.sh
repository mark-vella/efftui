#!/usr/bin/env bash
# Run a command in a herdr pane, replay key steps and capture a numbered frame after each step.
# Usage: tools/evidence/drive.sh <pane> <out-dir> <name> <command> [step ...]
#   step: "keys:<k1>,<k2>"  send keys (herdr names: tab, shift+tab, esc, ctrl+x, j, ...), then capture
#         "text:<string>"   send literal text, then capture
#         "wait:<text>"     wait until <text> is visible, then capture
#         "sleep:<secs>"    sleep without capturing
set -euo pipefail

if (( $# < 4 )); then
  echo "Cannot capture evidence. Supply a pane, output directory, frame name and command." >&2
  echo "Usage: tools/evidence/drive.sh <pane> <out-dir> <name> <command> [keys:<k1>,<k2> | text:<text> | wait:<text> | sleep:<seconds> ...]" >&2
  exit 1
fi

pane="$1"
out_dir="$2"
name="$3"
command="$4"
shift 4
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
frame=0

capture() {
  sleep 0.4
  "$here/snap.sh" "$pane" "$out_dir" "$(printf '%s-%03d' "$name" "$frame")" >/dev/null
  frame=$((frame + 1))
}

herdr pane run "$pane" "clear; $command"
sleep 1.5
capture

for step in "$@"; do
  kind="${step%%:*}"
  value="${step#*:}"
  case "$kind" in
    keys) IFS=',' read -ra keys <<<"$value"; herdr pane send-keys "$pane" "${keys[@]}"; capture ;;
    text) herdr pane send-text "$pane" "$value"; capture ;;
    wait) herdr pane wait-output "$pane" --match "$value" --source visible --timeout 15000 >/dev/null; capture ;;
    sleep) sleep "$value" ;;
    *) echo "Cannot continue evidence capture. Unknown step: $step. Use keys:<k1>,<k2>, text:<text>, wait:<text> or sleep:<seconds>." >&2; exit 2 ;;
  esac
done

echo "$frame frames in $out_dir/$name-*.png"
