# Even OR Box — audio input (demo vs live)

Rewritten 31 Aug 2026 after Even Scribe Designer's live contract
(Cardiology session `bs_z3gpbh6e` / room-day `rd_y4qzdpw5`, 24 Aug).
Supersedes the same-day morning note.

## The rule

Two capture paths. Demo **frame** is Even Scribe. Demo **bytes** are Plaud.

| | Demo (until an OR Mini exists) | Live OR Box |
|---|---|---|
| Device in the room | PLAUD | Even Scribe (Mini in the OT) |
| Why | Scribe needs a Mini in the OR. Not installed yet. | Product. |
| What you hand OR Box | Folder below. Native Plaud wav + mapped turns. | Scribe room session (`bs_…` + `rd_…`), not a visit/encounter. |
| What PACU/Night UI says | Even Scribe | Even Scribe |
| What the files say | `source: "plaud"` on every object | `source` from Scribe (`primary`, engine whisper, etc.) |

Provenance is not optional. Khosla demo is honest by construction. The product name on the glass is Scribe; the pack still says Plaud.

## Scribe is a room session, not an encounter

Capture unit = room tape `bs_…` + room-day `rd_…`. Visit `vis_…` and PWA `enc_…` are other surfaces. For 22 Sep: one Plaud take = one synthetic `bs_…` + one `rd_…`. Do not mint a visit or Pulse encounter and call it Scribe.

Scribe's own archive is **not one wav**. It is verified ~5 min `audio/webm; codecs=opus` pieces on R2. Plaud's wav is not a Scribe archive object. Do not rename `audio.wav` to `chunk_00000.webm`.

Scribe transcription is operator-asked, paid, not an automatic drain. Language is one tag for a window, not per phrase. Clock on turns is Unix epoch ms UTC. Relative time = `start_ms - session.started_at`. There is no encounter-zero on the archive.

## Speaker identity — do not demo what does not exist

Live Scribe today: turn `speaker` is `"-"`. Clusters empty. Room centroids shipped dark. Naming someone `doctor` is forbidden without identity evidence. Plaud "Speaker 1 / Speaker 2" are local ear labels, the same grade as a hyphen — not a role, not a named person.

**Demo must not show:** surgeon / anaesthetist / patient names from audio, role chips from diarization, "Scribe identified who was speaking." Map Plaud speakers to `S1` / `S2` or `"-"`. OR Box roles on the transcript (if any) come from a human later, not from this ingest.

## Demo drop (one folder per Plaud take)

```
plaud-take-<id>/
  session.json
  audio.wav                 # keep Plaud's file; do not transcode to webm chunks
  turns.json                # array of stt_turn payloads
  window.json               # one stt_window, complete: true
  orbox-audio-header.csv    # optional convenience for humans
```

No `clusters.json`. No `visits.json`. No patient name. No PHI into Scribe.

### session.json

```json
{
  "id": "bs_demo_plaud_001",
  "room_id": "room_ot1",
  "room_slug": "ehrc-ot-1",
  "started_at": "2026-06-15T03:34:00.000Z",
  "ended_at": "2026-06-15T07:36:00.000Z",
  "status": "ended",
  "source": "plaud",
  "mic_label": "plaud"
}
```

`started_at` / `ended_at` are wall ISO **UTC**. Same instant as Mindray CSV t=0 / end, just in UTC not IST.

### turns.json (one object per Plaud utterance)

```json
{
  "text": "MAP fifty-eight.",
  "engine": "plaud",
  "start_ms": 1750000000000,
  "end_ms": 1750000007000,
  "window": { "start_ms": 1750000000000, "end_ms": 1750010000000 },
  "speaker": "S1",
  "language": "english",
  "session_id": "bs_demo_plaud_001",
  "source_used": "plaud",
  "source": "plaud"
}
```

Map Plaud t_rel → `start_ms` / `end_ms` / cue `at` via recording wall start (UTC). `speaker` = `"S1"` / `"S2"` if Plaud labels are stable, else `"-"`. `language` is one window tag or null. Do not invent roles.

### window.json

```json
{
  "session_id": "bs_demo_plaud_001",
  "engine": "plaud",
  "language": "english",
  "start_ms": 1750000000000,
  "end_ms": 1750014520000,
  "complete": true,
  "source_used": "plaud",
  "source": "plaud",
  "segment_count": 412
}
```

`segment_count` = length of `turns.json`. Incomplete window ⇒ zero turns.

## How OR Box consumes this

Ingest adapter writes into the case pack:

- `tracks/audio.wav` — the Plaud file, unchanged
- `tracks/transcript.jsonl` — derived from `turns.json`; `t_rel_ms = start_ms - Date.parse(session.started_at)`; `speaker` copied as `S1`/`S2`/`-`; **no role field unless a human added it**
- `derived/scribe_session.json` — copy of `session.json` + `window.json`
- metadata: `capture: plaud`, `presented_as: even-scribe`

Player: waveform from the wav, “now speaking” from turns, label **Even Scribe**. Inspector / pack (DEMO only) still shows `source: plaud`.

Live: swap adapter. Read Scribe `bs_…` pieces + brain cues. Same player. Still no fake identity.

## What Vinay sends

The Plaud wav, Plaud’s native transcript export, and the wall-clock start (IST is fine; we convert). We build `session.json` / `turns.json` / `window.json`. Do not upload that wav into Scribe.

## Forbidden pretence (from Scribe, binding)

- Named person or clinical role from audio
- `vis_…` or Pulse encounter bind
- Per-segment language on code-mixed speech
- Room voice identity / centroids
- That transcription was automatic
- That a single wav is the Scribe archive
- Dual-mic spare unless a second device existed


## Identity — two paths (reconciled 31 Aug, after V)

**Live (PWA encounter, not the room tape).** Pangram enrollment writes `voice_sample` ×6 + `voice_print` with a 192-d ECAPA centroid. `/process` POSTs the encounter webm to Mini `/diarize` with `clinician_centroids`. Proven `enc_hy24855a22`: `diarize_status: complete`, `speaker_count: 2`. Matched clinician gets `type: "clinician"`, `source: "auto"`, name; others `"Speaker N"` / `type: "other"`. Threshold 0.78 against an enrolled print. Prints in production: Darshan `doc_yq8fxxfe`, Vinay `doc_gkldkeu8`.

**Not live on room tape.** `SPEAKER_CLUSTERS_ENABLED` unset globally. Cardiology `rd_y4qzdpw5`: speaker `"-"`, clusters [], warehouse cues 0. Centroids + OT/OPD notes is designed, not observed on a room-day.

**22 Sep demo (V, 31 Aug):** actually call Mini `/diarize` on the Plaud wav with an enrolled surgeon centroid. Store `DiarizeSpeaker` objects with `source: "diarize"`. Do not stamp names from Plaud S1/S2. If that call has not been made, names stay null.
