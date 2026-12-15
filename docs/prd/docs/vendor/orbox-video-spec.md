# Even OR Box — video export template
For: OT integration / lap-tower vendor / whoever owns the roof camera
From: Even Hospital (OR Box demo)
Date: 31 Aug 2026

Two pictures, one clock. Same case as the physio CSV.

| feed | where it comes from | pack name |
|---|---|---|
| Room | the single roof camera | `room` |
| Field | laparoscopic tower (the scope picture, not a second room camera) | `field` |

Audio is optional. If the roof camera has a mic, put audio only on `room`. Do not invent a soundtrack for the lap feed.

---

## 1. What to hand us (source)

**Yes, almost any container is fine as a dump:** MP4, MOV, MKV, MPEG-TS, AVI, the tower’s USB recorder format. We transcode. Do not spend a week converting.

**Do not send:** raw/uncompressed, ProRes/DNxHR masters into the app, a folder of untimed screenshots, a phone pan of the monitor.

Preferred if they can choose, because every recorder on earth already does it:

- Container: **MP4**
- Video: **H.264 (AVC)**, yuv420p, **constant frame rate**
- Audio (room only, if present): AAC, 48 kHz, mono or stereo
- One file per feed, not one file per 10-minute chapter. If the recorder splits, keep the segments and a start time for each. We will concat.

### Resolution / frame rate / bitrate (source)

| feed | resolution | fps | video bitrate (guide) |
|---|---|---|---|
| `room` (roof) | 1280×720 is enough. 1920×1080 max. | 15–30. 25 fps is fine. | ~2–4 Mbps |
| `field` (lap) | native tower output, usually 1920×1080. Do not upscale. | 30 (or 59.94 if that is all the tower does — tell us) | ~8–12 Mbps |

A 4-hour case then lands around **4–8 GB room + 15–20 GB field**. That is an **archive**, not what the web player loads. We will make a 720p proxy and the 4–6 clips ourselves. You still send the continuous files so the clock is intact.

### Clock (this matters more than codec)

Both files must be time-aligned with `orbox-physio.csv`.

Pick one and state it in `orbox-video-header.csv`:

1. **Best:** shared NTP wall clock (IST +05:30) and an exact timestamp_start for each file. The recorder start does not need to equal case t=0; ORBoX cuts the case window and declares t0 in the manifest (PRD D11).
2. **Acceptable:** files start at a known `timestamp_utc` (ISO-8601 with offset). We compute `t_rel_s` against the CSV.
3. **If the two recorders cannot share NTP:** clap / flash / say “mark” once in both pictures at the start, and put that mark’s `timestamp_utc` in the header. We align on the mark.

Do not trim dead time differently on room vs field. Gaps are OK; silent mismatch is not.

No burned-in hospital overlay that contains a name or MRN. Timecode overlay is OK.

---

## 2. Header file (`orbox-video-header.csv`)

One row per file:

```
file,feed,timestamp_start,duration_s,width,height,fps,codec,has_audio,notes
room.mp4,room,2026-06-15T09:04:00+05:30,14520,1280,720,25,h264,true,roof camera OT-1
field.mp4,field,2026-06-15T09:04:00+05:30,14520,1920,1080,30,h264,false,lap tower USB recording
```

`timestamp_start` is the instant of the first frame, same clock as the physio CSV.

---

## 3. What the OR Box actually plays (so nobody is surprised)

The demo player does **not** stream 20 GB.

| artefact | what it is |
|---|---|
| Proxy | 1280×720, H.264 or WebM, ~2 Mbps, for scrubbing the case |
| Clips | the 4–6 spans on the encounter card (hypotension, bleed, etc.), cut from the field feed |
| Master | your original files, kept off the web app |

If a feed is missing, the player shows a hatched “not in this pack” — same as a physio-only Mindray case. A roof-only dump is still useful. A lap-only dump is still useful. Send what you have.

---

## 4. Must not appear

Patient name, MRN, UHID, initials, staff faces if you can avoid it (roof camera will have faces; that file is **clinical-rail only**, not for the investor deck unless blurred). Shift the calendar date to match the physio CSV.

---

## 5. Send back

1. `room` file (roof), if you have it
2. `field` file (lap tower), if you have it
3. `orbox-video-header.csv`
4. How each file's timestamp_start was set (NTP wall clock, or a clap/mark). ORBoX declares case t0 itself (PRD D11).

If the tower only records when the surgeon presses “record”, say so. A discontinuous field feed is still usable; we hatch the gaps.
