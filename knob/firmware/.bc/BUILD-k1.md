# K1 cursor build (model: claude-sonnet-5-5)
Command (same as tools/build.sh, other build path, PATH has ~/crowpanel/bin):
  cd ~/crowpanel/knob-fw; FL="-DWEBSOCKETS_MAX_DATA_SIZE=32768 -DLV_CONF_INCLUDE_SIMPLE -I$HOME/crowpanel/knob-fw/knob"
  arduino-cli compile --profile knob --build-path ~/crowpanel/build-k1-cursor --build-property "compiler.cpp.extra_flags=$FL" --build-property "compiler.c.extra_flags=$FL" knob
Output: ~/crowpanel/build-k1-cursor/knob.ino.{bin,merged.bin,bootloader.bin,partitions.bin}
Baseline ff256e3 (git archive to ~/crowpanel/k1-base, build ~/crowpanel/build-base-ff256e3): flash 1723311, RAM 54184
K1: flash 1731367 (+8056), RAM 54352 (+168)
Host tests: tools/host/run.sh -> golden 11/11, 13/13, 32/32 + fuzz, wsq all pass, cursor 32/32.

## Fix round (Opus NO GO): R1 saved/notice section, R2 menu ids only, R3 no_case caseId null, R4 exact doses (Node::exact from JSON text), R5 seq = unix ms (monotonic across reboots), R7 contract test (tools/host/contract-test.cpp + menu_preview.json)
Build same command/path. flash 1732043 (+8732 vs ff256e3).
