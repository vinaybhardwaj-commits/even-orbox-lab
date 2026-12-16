#!/bin/bash
# Same as provision.sh, run on the Air: every secret is streamed over ssh from its source into shell variables, then through a pipe into knob-serial.py stdin. No echo, no file, no log.
set -eu
cd "$(dirname "$0")"
ehrc=$(ssh -o BatchMode=yes vinay@100.104.146.62 'sudo -n nmcli -s -g 802-11-wireless-security.psk connection show EHRC') || { echo "sudo -n nmcli failed on orb2: stopping"; exit 4; }
obi=$(ssh -o BatchMode=yes vinay@100.65.203.79 'sudo -n nmcli -s -g 802-11-wireless-security.psk connection show Obimacht') || { echo "sudo -n nmcli failed on asus: stopping"; exit 4; }
tok=$(ssh -o BatchMode=yes vinay@100.109.129.118 'tr -d "\n\r " < ~/.config/knob-gateway/tokens/knob1') || { echo "token read failed: stopping"; exit 4; }
[ -n "$ehrc" ] && [ -n "$obi" ] && [ -n "$tok" ] || { echo "a credential came back empty: stopping"; exit 4; }
{
  printf 'wifi_ssid_1=EHRC\nwifi_psk_1=%s\n' "$ehrc"
  printf 'wifi_ssid_2=Obimacht\nwifi_psk_2=%s\n' "$obi"
  printf 'device=knob1\ntoken=%s\n' "$tok"
  printf 'gw_url_1=wss://10.10.8.248:43150/\ngw_mode_1=own\ngw_net_1=EHRC\n'
  printf 'gw_url_2=wss://192.168.1.23:43152/\ngw_mode_2=own\ngw_net_2=Obimacht\n'
} | venv/bin/python knob-serial.py config --ca-file ca.crt
unset ehrc obi tok
venv/bin/python knob-serial.py cmd "net wifi" 3
