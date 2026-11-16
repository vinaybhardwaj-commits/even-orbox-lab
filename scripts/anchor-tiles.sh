#!/usr/bin/env bash
# One contact sheet per anchor spot, every second of the range at 1 frame per second, each tile labelled with its clip second.
# Usage: scripts/anchor-tiles.sh <laparoscope media dir> <out dir>
set -eu
MD=$1; OUT=$2; mkdir -p "$OUT"
FONT=/usr/share/fonts/truetype/lato/Lato-Medium.ttf
tile() { # name clip start length cols
  local name=$1 clip=$2 start=$3 len=$4 cols=$5
  local rows=$(( (len + cols - 1) / cols ))
  ffmpeg -v error -y -ss "$start" -t "$len" -i "$MD/$clip" \
    -vf "fps=1,scale=320:-2,drawtext=fontfile=$FONT:text='%{eif\:trunc(t)+$start\:d} s':x=6:y=h-th-6:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4,tile=${cols}x${rows}:padding=4:margin=4" \
    -frames:v 1 -q:v 3 "$OUT/$name.jpg"
  echo "$OUT/$name.jpg"
}
tile A1-clip00-120-149s 00-early-field.mp4 120 30 6
tile A2-clip03-356-438s 03-empty-bed-out.mp4 356 83 8
tile A3-clip00-11-20s   00-early-field.mp4 11 10 5
