# Even OR Box — physio export template
For: Mindray applications / biomed
From: Even Hospital (OR Box demo)
Date: 31 Aug 2026

We need **one completed operation** exported as CSV. Not a screenshot. Not a live HL7 stream (unless CSV is impossible).

## File to produce

`orbox-physio.csv` — one row per sample, whole case, first durable capture through close.

Also fill `orbox-case-header.csv` (one row). **No patient name, no MRN, no initials, no staff names.** Shift the calendar date.

## Required columns (`orbox-physio.csv`)

| column | meaning | units | missing |
|---|---|---|---|
| `timestamp_utc` | Sample time, ISO-8601 with offset | e.g. `2026-06-15T09:04:00+05:30` | never empty |
| `t_rel_s` | Seconds from first row (t=0) | integer or 0.0 | never empty |
| `hr` | Heart rate | beats/min | empty cell |
| `abp_sys` | Invasive arterial systolic, if present | mmHg | empty cell |
| `abp_dia` | Invasive arterial diastolic | mmHg | empty cell |
| `abp_map` | Invasive arterial MAP | mmHg | empty cell |
| `nibp_sys` | NIBP systolic (intermittent is fine) | mmHg | empty between cuffs |
| `nibp_dia` | NIBP diastolic | mmHg | empty between cuffs |
| `nibp_map` | NIBP MAP | mmHg | empty between cuffs |
| `spo2` | Pulse oximetry | % | empty cell |
| `etco2` | End-tidal CO2 | mmHg | empty cell |
| `temp` | Core temperature | °C | empty cell |

If the case has **only NIBP** (no arterial line), leave `abp_*` empty for the whole file. Do not invent numbers. Do not write `0`, `null`, `NA`, or `-999` for missing. Empty cell means missing.

## Optional columns (include if the machine has them)

`rr` (breaths/min), `fio2` (%), `et_aa` (end-tidal volatile, %), `bis`, `source` (`monitor` or `anesthesia_machine`)

## Sampling

- Target **1 Hz** (one row per second) for waveforms that the machine already stores at 1 Hz (HR, SpO2, etCO2, ABP, temp).
- NIBP will be sparse. That is expected. Leave those cells empty between measurements.
- If the device only exports 0.2 Hz or 0.5 Hz, send that. Do not interpolate.

## Clock

- `timestamp_utc` must be monotonic and in one timezone (IST `+05:30` is correct for Even).
- `t_rel_s` = 0 on the first row, then +1 per second at 1 Hz.
- Do not reset the clock at incision. One clock for the whole file.

## What a full file looks like

Duration should match the case (typically 1–5 hours). The attached `orbox-physio.template.csv` is a **30-second sample** of the shape, including an empty NIBP column and a short MAP dip. Replace it with the real case. Do not send the sample back.

## Mapping from Mindray (typical)

BeneVision / BeneView / WATO parameter names vary by software. Map as close as you can:

- HR / PR → `hr`
- ART SYS/DIA/MEAN → `abp_sys` / `abp_dia` / `abp_map`
- NIBP SYS/DIA/MEAN → `nibp_*`
- SpO2 → `spo2`
- EtCO2 → `etco2` (if the device stores kPa, convert to mmHg or tell us)
- T1 / Tcore / Naso → `temp`

If you cannot rename columns, send the native CSV **plus** a one-line map (`your_column_name → our_column_name`). We can adapt. Native vendor dump or eGateway HL7 is a last resort if CSV export does not exist.

## Must not appear anywhere in the files

Patient name, MRN, UHID, initials, phone, staff names, surgeon name, bed label that identifies a person. Shift the date (keep time-of-day and duration). OT number is OK. Procedure name is OK.

## Send back

1. `orbox-case-header.csv` (filled)
2. `orbox-physio.csv` (full case)
3. Device model strings (anaesthesia machine + monitor), as printed on the plate
