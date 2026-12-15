# PRD — Qwen propose + Peska verify (film anti-hallucination rail)

**Status:** Draft for build · locked intent 2026-09-15 (Vinay) · **Phase 0 smoke done**  
**Owner:** OR Box Designer  
**Depends on:** `docs/prd-gemini-cc-draft-note-timeline.md` (film rails) — **film narrator default = Qwen 3.8 Flash** after 2026-09-15 quality bake-off; Gemini remains a peer. Default film prompt = **A2-product** (booking stub + video-first), with atypical-technique-within-procedure allowed (e.g. stump suture ≠ wrong surgery). **A3-structured** preferred for claim extract into Peska.  
**Evidence pack:**  
- Bake-off: `surgvlp-lab/out/bakeoff-gemini-vs-qwen-20260915/`  
- Prompt iterate: `surgvlp-lab/out/qwen-prompt-iterate-20260915/`  
- Wider: `surgvlp-lab/out/qwen-wider-20260915/` (open maxillo blocked by Alibaba content filter)  
- **Phase 0 smoke:** `surgvlp-lab/out/qwen-peska-verify-smoke-20260915/`  
**Ground truth:** **Surgeons** (not Peska). Peska is a domain prior / triage signal only. Licensing parked.

---

## One sentence

**Qwen 3.8 Flash** reads the surgical film and proposes timed visual claims; **PeskaVLP** (Mini GPU) scores those claims against the **same** film window as a surgical-domain similarity check; scores **boost** film-supported lines and **veto invent FOVs** — they do **not** yet hard-drop ordinary Qwen lines before surgeon review.

---

## Why

- General VLMs invent wrong cavities and organs under a bare generic prompt (bake-off: Gemini → thorax / spleen on lap-chole clips; Qwen won visual honesty).
- PeskaVLP is contrastive surgical VLP (lecture video ↔ text), already on Mini (`POST /inference`, softmax over short prompts). It does **not** narrate; it **ranks claims vs film**.
- Surgeons remain the authority for clinical truth. This rail is an **engineering guard** to reduce internet-prior hallucinations before humans see the artefact.

---

## Product rails (where the guard sits)

| Rail | Proposer | Peska role (post–Phase 0) |
|------|----------|---------------------------|
| Timed CC (all views) | Qwen (A2-product) | Badge / boost `support`; invent-FOV-style `reject` as red flag; do not auto-omit ordinary lines on reject yet |
| Surgeon Draft OT note | Qwen full-tape / window | “Film-supported” section from `support` claims; rest stays unverified film draft |
| Segmentation / timeline | Qwen (+ STT blend) | Optional second scorer on candidate event labels |
| Note Agent concordance | Oral vs film draft | Prefer Peska-supported claims on the film side of the diff |

Peska never auto-signs and never overrides a surgeon ratification.

---

## Architecture

```
Film window (t_rel)
        │
        ├──────────────────┐
        ▼                  ▼
┌───────────────┐   ┌──────────────┐
│ Qwen 3.8 Flash│   │ PeskaVLP     │
│ propose claims│   │ embed window │
└───────┬───────┘   └──────┬───────┘
        │ claims           │
        ▼                  │
┌───────────────┐          │
│ Claim extract │──────────┤ score each claim vs window
│ (A3 / chop)   │◄─────────┘
└───────┬───────┘
        ▼
┌────────────────────────────────────┐
│ Gate v0: boost support · flag      │
│ invent-FOV reject · keep rest      │
│ → CC · draft · timeline            │
└────────────────────────────────────┘
```

| Layer | Where | Does |
|-------|--------|------|
| Qwen batch | OpenRouter (today); Bedrock **N/A** for 3.8 Flash | Narration / captions / draft |
| Claim extract | Mini or `or-box-demo` | Prose → short claims (prefer A3-shaped) |
| Peska score | Mini GPU SurgVLP (`:8087`) | Softmax vs window frames (+ NEG_BANK triage) |
| Artefacts | Case pack / Neon / Blob | Claims + scores beside CC / draft |
| UI | `or-box-demo` | Film-supported vs uncertain; no silent drop |

---

## Claim contract (machine)

```json
{
  "claim_id": "c_…",
  "t_rel_start_s": 0.0,
  "t_rel_end_s": 8.0,
  "text": "Grasper retracts omentum from liver edge",
  "source": "qwen_caption" | "qwen_draft" | "compiled_vocab",
  "peska": {
    "score_mean": 0.0,
    "score_max": 0.0,
    "verdict": "support" | "uncertain" | "reject"
  }
}
```

**Phase 0 thresholds (lab knobs — not locked for product):**  
- `support`: mean ≥ 0.05 OR max ≥ 0.4  
- `reject`: mean < 0.005 AND max < 0.05  
- else `uncertain`  

Also score **fixed procedure vocabulary** (lap-chole compiled beats, etc.) in parallel.

---

## Demo build (`or-box-demo`) — phased

### Phase 0 — Smoke (lab) — **DONE 2026-09-15**

**What it is:** Lab-only verification that propose→verify is useful *before* any demo UI. No `or-box-demo` ship in this phase.

**Ran:** bake-off Qwen claims (+ 2 FOV decoys/clip) × 4×370124 demo clips × 10 frames → Peska `:8087` → `qwen-peska-verify-smoke-20260915/`.

| | Support | Uncertain | Reject |
|---|---|---|---|
| Qwen-derived | 6 | 5 | 21 |
| Decoys (wrong FOV) | 1 | 0 | **7** (88%) |

**Wins:** invent FOVs mostly die (thorax / spleen / bronch / cysto / robotic); real suture / needle / suction actions light up hard (stump-suture max ≈ 1.0).  
**Losses:** one false support (`open thoracotomy` decoy on early-field); many true anatomy/instrument lines over-rejected — **reject is not a safe hard-drop**.  
**Phase 0 product read:** ship as **support boost + invent-FOV veto**, not sole censor. Next: longer caption-style claims, surgical hard negatives, surgeon pass on thresholds → then Phase 1.

### Phase 1 — Demo visible
- Precompute Qwen captions + Peska verdicts for demo case pack.
- CC: badge / dim `uncertain`; boost `support`; invent-FOV `reject` as warning (not silent omit of ordinary claims).
- Surgeon draft: “Film-supported” vs “Unverified by domain scorer”.

### Phase 2 — Live Mini path
- Offline job: Qwen windows → claims → Peska → artefact JSON → case pack / Blob.
- `or-box-demo` plays artefacts only (no Peska on Vercel).

### Phase 3 — Product
- Production cases; thresholds per procedure family; STT blend unchanged for timeline.

---

## Non-goals

- Peska as primary narrator or sole clock.
- Peska as clinical ground truth (surgeons decide).
- Streaming Peska inside serverless Vercel.
- Blocking Note Agent on Peska latency.
- Hard-dropping all `reject` Qwen lines after Phase 0 (unsafe until retune).
- Licensing / commercial redistribution of Peska weights (parked).

---

## Success criteria

1. ~~Smoke: invent FOVs reject more often than real surgical actions~~ — **partially met** (88% decoy reject; action support strong; true-claim over-reject remains).  
2. Demo: surgeon can see film-supported vs uncertain.  
3. No auto-sign; Note Agent concordance still required.  
4. Qwen default proposer; Gemini swappable behind the same claim contract.

---

## Open follow-ups

- [x] Phase 0 Peska verify smoke on 370124 Qwen claims  
- [ ] Retune: longer caption-style claims + in-domain FOV hard negatives; kill thoracotomy false support  
- [ ] Lock T_hi / T_lo after one surgeon pass  
- [ ] Claim-extract recipe (A3 vs rules)  
- [ ] Per-family vocab (chole v0 → spine endoscopy → open)  
- [ ] Open surgery via non-Alibaba OpenRouter route (content filter)  
- [ ] Wire Phase 1 badges into mobile-first CC / Surgeon draft  
- [ ] License path for production Peska (deferred)

---

## References

- Phase 0: `~/dev/surgvlp-lab/out/qwen-peska-verify-smoke-20260915/`  
- Bake-off / prompt-iterate / wider: under `surgvlp-lab/out/`  
- Peska service: `surgvlp-lab/STATUS.md` · `POST /inference`  
- Prior Peska beat scores: `370124-compiled-beats.json`  
- Film-path lock: `docs/prd-gemini-cc-draft-note-timeline.md`
