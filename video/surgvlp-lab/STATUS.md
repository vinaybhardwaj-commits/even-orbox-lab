# SurgVLP / PeskaVLP service — 2026-09-11

- **Local:** `http://127.0.0.1:8087`
- **Public (pending sudo):** `https://surgvlp.llmvinayminihome.uk`
- **launchd:** `com.vinaybhardwaj.surgvlp` KeepAlive
- **Model:** PeskaVLP (NeurIPS 2024), MPS, weights `weights/PeskaVLP.pth`
- **License:** CC BY-NC-SA 4.0 — research / non-commercial only
- **API:**
  - `GET /healthz`
  - `POST /inference` multipart `file` (image) + optional `prompts` (JSON list) or `prompts_text` (newline)
  - Default: 7 Cholec-style phase prompts from smoke.py
- **Smoke:** SurgVLP.png → preparation ~0.98, inference ~10s first / faster warm
