#!/usr/bin/env bash
# Stitch numbered PNG frames (<name>-000.png, <name>-001.png, ...) into an MP4 and a GIF.
# Usage: tools/evidence/video.sh <out-dir> <name> [seconds-per-frame]
set -euo pipefail

if (( $# < 2 )); then
  echo "Cannot create a video. Supply the directory containing numbered PNG frames and their name prefix." >&2
  echo "Usage: tools/evidence/video.sh <out-dir> <name> [seconds-per-frame]" >&2
  exit 1
fi

out_dir="$1"
name="$2"
spf="${3:-1.5}"
list="$out_dir/$name.frames.txt"

: >"$list"
for frame in "$out_dir/$name"-[0-9][0-9][0-9].png; do
  printf "file '%s'\nduration %s\n" "$frame" "$spf" >>"$list"
done
last="$(ls "$out_dir/$name"-[0-9][0-9][0-9].png | tail -1)"
printf "file '%s'\n" "$last" >>"$list"

ffmpeg -y -loglevel error -f concat -safe 0 -i "$list" \
  -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p" -r 30 "$out_dir/$name.mp4"
ffmpeg -y -loglevel error -i "$out_dir/$name.mp4" \
  -vf "fps=10,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" "$out_dir/$name.gif"
echo "$out_dir/$name.mp4"
echo "$out_dir/$name.gif"
