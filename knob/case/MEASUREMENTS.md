# CrowPanel 1.46" rotary (DHR55146D) - measurements for the knob shell (26 Nov 2026)
Source: STEP files in ~/crowpanel/elecrow146/3D file/ loaded with CadQuery (venv ~/crowpanel/case/venv); Eagle .brd/.sch for electrical parts.
STEP frame: Y = stack axis, +Y = screen side. Shell frame (knob_shell.py): X=x, Y=-z, Z=y (+offset). All mm.

## Overall (assembly STEP, 90 solids)
- bbox 60.0 x 29.3 x 60.0: x -30.07..29.93, y -8.70..+20.60, z -29.99..30.01. Module height 29.3 incl. 1.0 of connector bodies behind the plate (a listing says 27.5; STEP wins). Plate-rear to glass front = 28.3.
- Stack from the back (y): back plate -7.7..-5.7 | 4 mm frame/spacer -5.7..-1.7 | PCB-level disc -1.7..-0.7 | housing/ring body above, glass front at y=19.6..20.6.
- Back plate (solid 75): disc R30.0 (60 dia), 2.0 thick, vol 5263 mm3. No screw holes. Only through-slots (see below).
- Housing/ring (solid 0, single merged solid, y -4.6..20.6): R28.8 for y about -1..3.5, neck R23.6 for y about 3.6..9.5, R27.0 for y about 9.8..20.6.

## "Base Plate" STEP (Elecrow stand, not the 60 mm plate)
- 70.0 x 43.3 x 70.0 (y -22.7..20.6). Solid 93 is a 70x70 square tray, y -21.7..+9.3, 4.5 mm side walls, floor level about y -7, open underneath (hollow 61 x 61 x 14), four 10x10x2 corner pads at y -21.7. Module inside is shifted 1.2 mm up vs the assembly file.
- **No screw holes in either STEP.** Only cylinder faces: 4 R2 edge fillets, R1.3 / R1.5 slots (same positions as the plate slots). The module is held by 8 snap tabs (solids 1-8, 2 mm tall, R about 26.5, y -2.5), not screws. => no screws needed, none specified. The shell uses 4 flex-tab snap hooks instead.

## Back plate slots and parts proud of the plate (module frame x,z; y below plate rear -7.7)
| item | position (x, z) | size | proud of plate |
| --- | --- | --- | --- |
| connector block A (solid 88) | 14.2, -13.1 | 5x5x5 | 0.7 |
| connector block B (solid 89) | -16.2, -20.4 | 5x5x5 | 0.7 |
| connector block C (solid 87) | -15.6, +20.7 | 5x5x5 | 0.7 |
| 4-pin connectors (solids 9, 11) | +3.9, +20.9 and -4.1, +21.0 | 4.5x5.5 | 1.0 (y to -8.7) |
Plate slot pairs (R1.2 / R1.5 caps) sit at the same positions as A, B, C and the two 4-pin plugs: connectors poke through the plate.

## USB-C and J8
- USB-C receptacle (solid 78): x -0.4, z -16.7 (z -18.9..-14.4), y -6.05..-1.35, 10.0 wide x 4.7 high. Port opens to the -z edge (6 o'clock) through a notch in the 4 mm frame (R4 notch at x 0, z -21.5, 8 wide) and exits at the disc edge z=-30, centre y about -3.7. Shell frame: port faces +Y at X about 0, Z = plate rear + 4.0. Plug side-entry between plate and PCB.
- The .brd has no USB-C part: it is a daughter/cable board on J37 (1.25 mm 4P: VUSB_IN, D-, D+, GND). Port position is from the STEP only.
- J8 (BAT+, 1.25 mm 2P): .brd origin (-11.80, 14.44); PCB disc centre (-1.11, 34.91) R30 => rel (-10.7, -20.5). Best STEP match: block B at x -16.2, z -20.4 (z agrees to 0.1, x differs 5.5). **UNVERIFIED which block is J8 and whether the plug enters from the back or the side.** Shell leaves a plug bay (no cell, no rib) over x -22..-10, Y 18..28 and notches the ledge under B.
- Charge/power LEDs: PWR (green, rel -11.9, +7.7), PWR1 on VUSB_IN (rel -18.2, -15.8, near TP4059 U3). Both are behind the opaque back plate, 4 mm frame in between. No light path: light-pipe hole in the script is off by default and would only show anything if the plate or frame gets a window. UNVERIFIED which LED means "charging" (BAT_CHG goes to U3 pin 1 and U1 pin 21).

## Which part rotates
- **UNVERIFIED.** The STEP merges the whole housing and ring into one solid (solid 0). Profile steps (R28.8 lower body, R23.6 neck, R27.0 upper band) suggest the rotating ring is the upper R27 band (y about 9.8..20.6) over a fixed lower body, but the file does not prove it. The shell therefore stays below y=+0.3 (module Z 23.7 in shell frame) and keeps >=0.8 mm radial gap to the R28.8 body; the next 9 mm of body to the neck are free of shell. If the lower R28.8 body turns, the 0.8 mm hook gap is the only rub risk - check by hand.
