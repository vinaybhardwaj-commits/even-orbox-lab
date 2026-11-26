#!/bin/bash
# Rebuilds knob/ui_icons28.c and knob/ui_icons64.c: the nine Home section glyphs of Tabler Icons (MIT) as LVGL fonts.
# Needs npm (fetches only lv_font_conv and @tabler/icons-webfont) in a scratch dir.
set -e
W=${1:-$HOME/crowpanel/fontbuild}; mkdir -p "$W"; cd "$W"
[ -d node_modules/lv_font_conv ] || { npm init -y >/dev/null; npm i --no-audit --no-fund lv_font_conv @tabler/icons-webfont; }
T=node_modules/@tabler/icons-webfont/dist/fonts/tabler-icons.ttf
# pill EC44, clipboard-list EA6D, droplet EA97, alert-triangle EA06, bed EB5C, bottle EF0B, flask EBD2, ripple ED82, flag EAA6
R=0xEC44,0xEA6D,0xEA97,0xEA06,0xEB5C,0xEF0B,0xEBD2,0xED82,0xEAA6
npx lv_font_conv --bpp 4 --size 28 --font $T -r $R --format lvgl --lv-include lvgl.h --no-compress --lv-fallback lv_font_montserrat_16 --lv-font-name ui_icons28 -o ui_icons28.c
npx lv_font_conv --bpp 4 --size 64 --font $T -r $R --format lvgl --lv-include lvgl.h --no-compress --lv-font-name ui_icons64 -o ui_icons64.c
cp ui_icons28.c ui_icons64.c "$HOME/crowpanel/knob-fw/knob/"
