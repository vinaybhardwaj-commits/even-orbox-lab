# ot-monitor-ocr — read numbers off an OT patient monitor from camera frames

Numbers only (HR, SpO2, NIBP sys/dia/MAP, EtCO2, RR, Temp, alarm colour). Frames live in memory; the output is
JSONL event rows. The header strip (patient name) is blacked out right after the warp and ROIs that touch it are
refused (`tests/test_header_masked.py`, includes a mutant).

    ocr.py        frames -> rows       python ocr.py --glob 'frames/*.jpg' --layout 1 --out rows.jsonl
    calibrate.py  one still -> layout  python calibrate.py still.jpg --draw overlay.png   (a PROPOSAL, "needs_confirm")
    evaluate.py   rows vs truth        python evaluate.py rows.jsonl --offset auto        (simulator only)
    bench.py      CPU ms/frame
    sim/          index.html (simulated monitor, ?layout=1|2&t=<ms>&font=), truth.py (exact mirror), capture.py
                  (headless render), degrade.py (synthetic camera), series.py, export_layouts.py
    layouts/      layout_1.json layout_2.json (generated from the sim), templates.npz (digit templates)

## Pipeline
1. `locate_screen`: bright, ~16:9 quadrilateral (the bezel) found at several thresholds; the candidate whose four
   edges have the strongest gradient wins (a glare halo makes a weak edge). Homography to 1280x720. If none is found
   the last good quad is reused, else the whole frame is resized (`screen_ok=false` in the row).
   The real monitor needs a visible bezel/edge; a dark-on-dark screen with no frame will not localise.
2. `mask_header` zeroes the layout `header` rect; `process_canonical` raises if any field ROI intersects it.
3. Digit reading, per field ROI: x3 cubic upscale, Otsu, threshold moved 35% toward the stroke core (blur otherwise
   fills the counters of 8/6/0 and small digits read wrong), connected components, merge split pieces (a '4'),
   split fused digits, 1-NN against font-rendered templates (6 fonts x stroke/blur/low-res variants).
   Confidence = 1 - d_best / d_best_other_class.
4. Plausibility ranges, NIBP consistency (dia < MAP < sys), low-confidence readings replaced by the median of the
   last 3 valid readings within 5 s. Temp is read as digits, last digit = tenths.
   Each row also has `low_conf` (fields read below the template-score threshold, held or not) and `map_implausible` (MAP read outside
   dia <= MAP <= sys; the MAP is then dropped, never recomputed from sys/dia). MAP is a small glyph on the v layouts: trust `low_conf`.
5. Alarm: saturated red/yellow in a thin band just inside each parameter box edge (fill flashes, the border does not).

## Live mode and row schema
`ffmpeg -i <camera> -r 1 -f mjpeg pipe:1 | python ocr.py --stdin-mjpeg --layout 1 --out rows.jsonl` decodes each frame in
memory, stamps it on arrival and appends one row; no frame is written to disk (also true for `--reader tesseract`, which pipes
the ROI PNG on stdin). `held` lists fields whose value was re-emitted from the last 5 s by smoothing (their conf is <= 0.1):
downstream must treat conf < 0.12 / listed-in-`held` as stale, it can be wrong at alarm onset. When no screen is found
(and the last good quad is older than 3 frames) the row is all-null with `screen_ok: false`; nothing is read. Values outside
the spec ranges (HR 20-250, SpO2 50-100, NIBP sys 40-260 dia 20-160, EtCO2 0-100, RR 0-60, temp 30-43) are dropped.
The header rect (7 % of H) is an assumption from the sim: measure the real monitor header height before a camera trial.

## Reader trade-offs
- glyph classifier (default): no binary, ~ms/field, tolerant of blur; only knows fonts it has templates for. An unseen
  serif font drops to 16% on degraded EtCO2 (thin yellow strokes), so **rebuild templates from real monitor photos**
  (crop digits, label, add to `build_templates`) before trusting a real monitor screen.
- Tesseract `--psm 7` whitelist digits (`--reader tesseract`): font-agnostic in principle, but needs the binary
  (not installed on t4; one process spawn per field), no per-digit confidence in this wrapper, and small
  blurred digits / the decimal point are the usual weak spots. Wrapper written but NOT run (binary absent).
- 7-segment: not implemented; if the real display is segmented, add a segment-probe reader.

## Running the tests
`pip install -r requirements.txt; pytest`. Needs Chromium for the render tests (they skip, with the reason, if it `test_accuracy.py` is marked `load_sensitive` (thresholds flake under CPU load): a failure there counts only if it repeats alone at low load (`pytest -m load_sensitive -n 0`).
cannot launch). Playwright's bundled Chromium needs libnspr4/libnss3/libatk...; on a box without them extract the
debs into a dir and set `CHROMIUM_LIBS=<dir>/usr/lib/x86_64-linux-gnu`. `CHROMIUM_PATH` overrides the binary.
The JS/Python truth agreement test needs only node.

## iPad test at home
Open `sim/index.html?layout=1` (or 2) full-screen landscape, keep the grey frame fully visible, camera square to it.
iPad fonts differ from the template fonts: expect lower accuracy until templates include the iPad's font.
Clock: row `ts` is the Pi clock, the page uses the iPad's `Date.now()`; run `evaluate.py --offset auto`.

## Training on real cameras (OT3 vitals train)
Simulated screens only. `sim/index.html` now has `font=<key>` (13 stacks incl. `seg7`, SVG segment digits), `theme=<key>`
(classic, navy, contrast, dim, amber), `layout=1..10` (3 = wide right column, 4 = numerics bottom strip, 5..10 = family v, below) and
`cycle=N`: variant slot i = floor(sec/N) mod 650, cell = i*97 mod 650 (a bijection over font x theme x layout; the old 260 cells are still in it), shown as a small
code (`F07 T2 L3 #141 K650`, K = the grid size) in the header corner; `&grid=650` makes the page flag a mismatch (`GRID?`, `SIM.gridOk`). Derived from `Date.now()`, so a screen can run unattended; `sim/truth.py`
`variant_at()` mirrors it (tests/test_train.py compares JS and Python on >= 600 timestamps for each of N = 1, 7, 30, 120).

    capture_train.py   Pi, plain python3: camera by USB port -> labelled per-field crops + index.jsonl (never full frames)
    train_templates.py crops -> templates_pooled.npz (+ per family) and a before/after report; ocr.py --templates FILE uses it
    sim/synth_crops.py same pipeline fed by headless-Chromium frames (tests, dev data set)
    sim/faces.py       which of the 13 font stacks render the same face on THIS box -> faces.json (see "faces.json describes THIS box"; for real crops use ?faces=1 on the display)

Safety gates (capture_train): `--grid K` is required and must equal this code's K (load the page as `?cycle=N&grid=K`; a Pi and a page
from different checkouts disagree on 80% of the slots and would file crops under wrong variants); the session header records `grid`.
`--min-baseline-agree P` (default 50) stops the run, after writing a `session_end` with `aborted`, when the baseline reader agrees with
the labels on fewer than P% of fields over the last 200 frames (frames where the screen was not found count as 0%; `--no-roll-no-screen` counts saved frames only). `--offset auto` refuses unless best score minus the best score at
offsets >= 0.6 s outside the best plateau is >= `--min-margin` (default 0.03) of the maximum score.
train_templates: `--min-agree N` drops training frames with fewer than N agreeing fields. The held-out set is whole contiguous time
blocks: a visit (frames of one variant with no gap > 30 s) is one block, a visit longer than 240 s is cut into contiguous pieces of
>= 120 s, and visits are never merged (a short visit is a short block; `split.blocks_shorter_than_block_s`). Blocks are held out, latest
first, until ~20% of the frames are held out (the actual share is `split.held_out_frame_share` / `held_out_sample_share` in report.json); a
variant with several blocks always keeps one in train, a single-block variant is held out whole. A 30 s same-(variant, field, value) leak
guard drops training samples next to a held-out one.

### faces.json describes THIS box's fonts, not the display
The unseen-face number is only as good as `--faces faces.json`. `sim/faces.py` renders the 13 font stacks in the headless Chromium of the
machine it runs on, so it describes that machine's installed fonts. Several stacks fall back to one face there, but on the iPad (the real
display) they may fall back differently. For REAL crops do not pass the mapping made on the training box; build it from the display:

1. On the display device open `sim/index.html?faces=1` full screen (a white sheet: one row per font key, each drawing `0123456789.-/`
   in that stack at 700 weight). No `cycle`/`t` needed; the sim underneath is untouched.
2. Take one screenshot (iPad) or one photo of it.
3. Rows whose digits are pixel-identical (or visibly the same glyph shapes) are one face. Write `{font_key: face_key}` by hand, naming the
   face after the first font of the group (`{"sans": "helv", "system": "helv", ...}`; `seg7` is its own SVG face).
4. `train_templates.py --crops ... --faces that.json`. Without `--faces` every font is its own face and the report says so; the unseen-face
   number is then optimistic for any fonts that really share a face.

## Screen styles, family v (OT3 vitals styles)
Six GENERIC layouts (5..10) modelled on the structure of a multi-parameter bedside monitor; no vendor name, logo, product
name, icon or UI text (header stays `TEST PATIENT 000`). Colours and number formats are unverified guesses, so they are random.
`?family=v&style=n43|n54|n1610|big|mini|multi` (or `style=1..6`, or `layout=5..10`), also inside `cycle=N`:

    5 normal-4:3   6 normal-5:4 (map beside)   7 normal-16:10   8 big-numerics   9 minitrends   10 multi-lead-half

Content is letterboxed (black bars, inside the bezel) to the style's aspect, so the 16:9 bezel/homography/ROI maths is unchanged.
Regions: header (fake name, bed, clock, variant code) + alarm bar (symbol, technical and physiological message areas);
waveform area left, parameter tiles right (HR first; label upper-left, small limit text, one big number; NIBP sys/dia with
`(map)` beside or below and a small measurement time; Temp with a T2 line); prompt line; row of soft keys. Per (font, theme,
layout) cell, `vStyle()`/`truth.v_style()` pick a palette colour per parameter (green cyan red yellow white purple orange blue),
grid on/off, colour or mono waves, tile border style, soft-key shape. Alarm: tile border thickens and fill flashes red/yellow
(unchanged mechanism, so `alarm_boxes` work as before). `layouts/layout_5..10.json` come from `sim/export_layouts.py` and carry
`family`, `style`, `aspect`, `content`; their `header` is the whole top band (taller than layouts 1-4).
`capture_train` records `variant.family` and reports `by_family` agreement; `train_templates` adds a `style_family` table;
`synth_crops.py --family v` restricts the cells.
