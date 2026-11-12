// FIXTURE: a synthetic contract-1.5 waveform track for the viewer checks. Not patient data, never in a case selector.
// makeWavePack(dir, { minutes, ecgRate }) copies scripts/fixtures/role-pack to dir and writes tracks/waves under it.
//   ecg_v has no file for minute 1, co2 none for minute 2, abp is missing from 20 s to 25 s of minute 0 (a gap in the line).
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const MISSING = -32768;
const gauss = (x, mu, sd) => Math.exp(-((x - mu) ** 2) / (2 * sd * sd));

export function waveShapes() {
  const beat = (t, k) => {
    const ph = ((t * 1.2) % 1);
    return k.r * gauss(ph, 0.2, 0.012) - k.q * gauss(ph, 0.17, 0.01) - k.s * gauss(ph, 0.23, 0.01) + k.t * gauss(ph, 0.45, 0.05) + k.p * gauss(ph, 0.05, 0.02);
  };
  const lead = (k) => (t) => beat(t, k);
  return {
    ecg_ii: lead({ r: 1.2, q: 0.1, s: 0.2, t: 0.3, p: 0.12 }),
    ecg_i: lead({ r: 0.7, q: 0.05, s: 0.1, t: 0.2, p: 0.08 }),
    ecg_iii: lead({ r: 0.5, q: 0.05, s: 0.1, t: 0.15, p: 0.05 }),
    ecg_avr: (t) => -beat(t, { r: 0.9, q: 0.1, s: 0.15, t: 0.25, p: 0.1 }),
    ecg_avl: lead({ r: 0.4, q: 0.05, s: 0.1, t: 0.1, p: 0.04 }),
    ecg_avf: lead({ r: 0.8, q: 0.05, s: 0.1, t: 0.2, p: 0.08 }),
    ecg_v: lead({ r: 1.0, q: 0.05, s: 0.4, t: 0.4, p: 0.1 }),
    pleth: (t) => 1500 + 900 * gauss((t * 1.2) % 1, 0.3, 0.1) + 300 * gauss((t * 1.2) % 1, 0.55, 0.06),
    abp: (t) => 80 + 40 * gauss((t * 1.2) % 1, 0.28, 0.07) + 10 * gauss((t * 1.2) % 1, 0.5, 0.05),
    co2: (t) => { const ph = (t * 0.25) % 1; return ph < 0.55 ? 38 * (1 - Math.exp(-ph * 60)) * (ph < 0.5 ? 1 : (0.55 - ph) * 20) : 0; },
    resp: (t) => Math.sin((2 * Math.PI * t) / 4),
  };
}

export function makeWavePack(dir, { minutes = 3, ecgRate = 250 } = {}) {
  cpSync(join(here, "role-pack"), dir, { recursive: true });
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.case_id = "wave-fixture";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const shapes = waveShapes();
  const ecg = (id, label) => ({ id, label, group: "ecg", unit: "mV", rate_hz: ecgRate, scale: 0.001, offset: 0, display_min: null, display_max: null });
  const channels = [
    ecg("ecg_i", "I"), ecg("ecg_ii", "II"), ecg("ecg_iii", "III"), ecg("ecg_avr", "aVR"), ecg("ecg_avl", "aVL"), ecg("ecg_avf", "aVF"), ecg("ecg_v", "V"),
    { id: "pleth", label: "Pleth", group: "pleth", unit: "", rate_hz: 125, scale: 1, offset: 0, display_min: null, display_max: null },
    { id: "abp", label: "ABP", group: "abp", unit: "mmHg", rate_hz: 125, scale: 0.1, offset: 0, display_min: 0, display_max: 200 },
    { id: "co2", label: "CO₂", group: "co2", unit: "mmHg", rate_hz: 50, scale: 0.1, offset: 0, display_min: null, display_max: null },
    { id: "resp", label: "Resp", group: "resp", unit: "", rate_hz: 25, scale: 1, offset: 0, display_min: null, display_max: null },
  ].map((c) => ({ ...c, t0_rel_ms: 0, t1_rel_ms: minutes * 60000 }));
  const root = join(dir, "tracks", "waves");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "index.json"), JSON.stringify({ contract: "1.5", chunk_s: 60, missing: MISSING, dtype: "int16le", channels }));
  for (const c of channels) {
    mkdirSync(join(root, c.id), { recursive: true });
    const per = c.rate_hz * 60;
    for (let m = 0; m < minutes; m += 1) {
      if ((c.id === "ecg_v" && m === 1) || (c.id === "co2" && m === 2)) continue;
      const buf = new Int16Array(per);
      for (let i = 0; i < per; i += 1) {
        const t = m * 60 + i / c.rate_hz;
        let raw = Math.max(-32767, Math.min(32767, Math.round(shapes[c.id](t) / c.scale)));
        if (c.id === "abp" && m === 0 && t >= 20 && t < 25) raw = MISSING;
        buf[i] = raw;
      }
      writeFileSync(join(root, c.id, `${String(m).padStart(5, "0")}.bin`), Buffer.from(buf.buffer));
    }
  }
  return channels;
}
