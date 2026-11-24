// Surgeon step-check service. Serves the page and the clips, saves answers. No outside network calls. Port 43131.
import http from "node:http";
import { readFileSync, appendFileSync, existsSync, createReadStream, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
const HERE = dirname(fileURLToPath(import.meta.url));
const S2 = process.env.S2_DIR ?? join(homedir(), "eta-data/orbox-staging/film/note-pilot/surgeon2");
const PORT = Number(process.env.PORT ?? 43131), HOST = process.env.HOST ?? "100.86.4.104";
const data = JSON.parse(readFileSync(join(S2, "data.json"), "utf8"));
const NONE = "Not a step on this list", CANNOT = "Cannot tell from this clip";
const PUBLIC = { "/": ["index.html", "text/html; charset=utf-8"], "/app.js": ["app.js", "text/javascript; charset=utf-8"], "/style.css": ["style.css", "text/css; charset=utf-8"], "/copy.json": ["copy.json", "application/json"] };
const meta = (c) => { try { return JSON.parse(readFileSync(join(S2, "clips", `${c.id}.meta.json`), "utf8")); } catch { return null; } };
// What the page may know about a clip: number, operation key, offsets. Never the window id.
const config = () => ({ total: data.clips.length, ops: Object.fromEntries(Object.entries(data.ops).map(([k, o]) => [k, { title: o.title, steps: o.steps }])),
  clips: data.clips.map((c) => { const m = meta(c); return { no: c.no, op: c.op, lead_in: m?.lead_in ?? 30, target: m?.target ?? 60, duration: m?.duration ?? 120, fps: m?.fps ?? 25 }; }) });
const ANS = join(S2, "answers.jsonl");
const norm = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
const key = (r) => norm(r).toLowerCase();
const slug = (r) => (key(r).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "reviewer") + "-" + createHash("sha256").update(key(r)).digest("hex").slice(0, 6);
const latest = (reviewer) => { const m = new Map(); if (!existsSync(ANS)) return m;
  for (const l of readFileSync(ANS, "utf8").split("\n")) { if (!l) continue; let a; try { a = JSON.parse(l); } catch { continue; } if (key(a.reviewer) === key(reviewer)) m.set(a.clip_no, a); } return m; };
const tsv = (reviewer) => { const f = (s) => String(s ?? "").replace(/[\t\r\n]+/g, " ");
  const rows = [...latest(reviewer).values()].sort((a, b) => a.clip_no - b.clip_no).map((a) => [a.clip_no, a.window_id, a.step_choice, a.comment, a.best_time_s ?? "", a.server_ts].map(f).join("\t"));
  writeFileSync(join(S2, `answers-${slug(reviewer)}.tsv`), ["clip\twindow\tchoice\tcomment\tbest time (s)\ttime saved", ...rows].join("\n") + "\n"); };
const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
function clip(req, res, no) {
  const c = data.clips[no - 1]; const f = c && join(S2, "clips", `${c.id}.mp4`);
  if (!f || !existsSync(f)) return send(res, 404, { error: "no clip" });
  const size = statSync(f).size, h = { "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": "no-store" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (!m) { res.writeHead(200, { ...h, "content-length": size }); return createReadStream(f).pipe(res); }
  let a = m[1] === "" ? size - Number(m[2]) : Number(m[1]), b = m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (!(a >= 0 && a <= b)) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
  res.writeHead(206, { ...h, "content-range": `bytes ${a}-${b}/${size}`, "content-length": b - a + 1 }); createReadStream(f, { start: a, end: b }).pipe(res);
}
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  if (req.method === "GET" && PUBLIC[p]) return send(res, 200, readFileSync(join(HERE, "public", PUBLIC[p][0] === "copy.json" ? "../copy.json" : PUBLIC[p][0])), PUBLIC[p][1]);
  if (req.method === "GET" && p === "/api/config") return send(res, 200, config());
  const mc = /^\/clip\/(\d{1,2})\.mp4$/.exec(p);
  if (req.method === "GET" && mc) return clip(req, res, Number(mc[1]));
  if (req.method === "GET" && p === "/progress") {
    const r = norm(u.searchParams.get("reviewer") ?? ""); if (!r || r.length > 60) return send(res, 400, { error: "bad name" });
    const out = {}; for (const [n, a] of latest(r)) out[n] = { step_choice: a.step_choice, comment: a.comment, best_time_s: a.best_time_s ?? null };
    return send(res, 200, { answered: Object.keys(out).length, answers: out });
  }
  if (req.method === "POST" && p === "/answer") {
    let body = ""; req.on("data", (d) => { body += d; if (body.length > 8000) req.destroy(); });
    req.on("end", () => {
      let j; try { j = JSON.parse(body); } catch { return send(res, 400, { error: "bad json" }); }
      const reviewer = norm(j.reviewer ?? ""), no = j.clip_no, comment = norm(j.comment ?? "").slice(0, 400);
      if (!reviewer || reviewer.length > 60) return send(res, 400, { error: "bad name" });
      if (!Number.isInteger(no) || no < 1 || no > data.clips.length) return send(res, 400, { error: "bad clip" });
      const c = data.clips[no - 1], allowed = [...data.ops[c.op].steps, NONE, CANNOT];
      if (typeof j.step_choice !== "string" || !allowed.includes(j.step_choice)) return send(res, 400, { error: "bad choice" });
      let bt = j.best_time_s ?? null; if (bt !== null) { if (typeof bt !== "number" || !(bt >= 0 && bt <= 300)) return send(res, 400, { error: "bad time" }); bt = Math.round(bt * 10) / 10; }
      const row = { reviewer, clip_no: no, window_id: c.id, step_choice: j.step_choice, comment, best_time_s: bt, ts: String(j.ts ?? "").slice(0, 40), server_ts: new Date().toISOString() };
      appendFileSync(ANS, JSON.stringify(row) + "\n"); tsv(reviewer); return send(res, 200, { ok: true });
    });
    return;
  }
  send(res, 404, { error: "not found" });
}).listen(PORT, HOST, () => console.log(`surgeon2 on ${HOST}:${PORT}`));
