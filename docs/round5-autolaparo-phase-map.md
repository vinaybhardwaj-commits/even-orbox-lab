# Round 5: AutoLaparo phase to step map (written before any result)

AutoLaparo has 7 phases for laparoscopic hysterectomy: P1 Preparation, P2 Dividing ligament and peritoneum, P3 Dividing uterine vessels and ligament, P4 Transecting the vagina, P5 Specimen removal, P6 Suturing, P7 Washing.
The phases are coarser than our steps. A step counts as "agree" when the model's phase is the phase listed for that step. Steps with no phase map to `none` (the model has no class for them).

## C121 (laparoscopic hysterectomy, 17 steps)
| Step | Phase |
|---|---|
| S1 Pneumoperitoneum and primary port entry, S2 Accessory port placement, S3 Diagnostic survey | P1 |
| S4 Round ligament, S5 Broad ligament and ureter, S6 Adnexal pedicle, S7 Bladder flap, S8 Posterior leaf | P2 |
| S9 Uterine artery, S10 Cardinal and uterosacral | P3 |
| S11 Colpotomy | P4 |
| S12 Specimen extraction | P5 |
| S13 Vaginal cuff closure | P6 |
| S14 Irrigation and suction | P7 |
| S15 Haemostasis check, S16 Final inspection, S17 Port removal | none |

## C224 (total laparoscopic hysterectomy, 15 steps)
| Step | Phase |
|---|---|
| S1 Pneumoperitoneum and port placement, S2 Diagnostic survey | P1 |
| S3 Round ligament, S4 Ureter and peritoneal window, S5 Infundibulopelvic ligament, S6 Bladder flap | P2 |
| S7 Uterine vessels, S8 Cardinal and uterosacral | P3 |
| S9 Colpotomy | P4 |
| S10 Vaginal specimen extraction | P5 |
| S11 Vaginal cuff closure | P6 |
| S12 Pelvic irrigation and suction | P7 |
| S13 Haemostasis check, S14 Final inspection, S15 Port removal | none |

## Status
No public AutoLaparo phase weights found (checked 24 Nov 2026): LoViT (spatial extractor only, OneDrive link returns 403, code withheld), Surgformer (no weights released), Surgformer++ (code not released), SurgFormer xmed-lab (thoracoscopic mitral data), no Hugging Face model. The model cannot run. This table stays for when weights appear.
