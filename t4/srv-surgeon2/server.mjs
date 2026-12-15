// Surgeon step-check service. Serves the page and the clips, saves answers. No outside network calls. Port 43131.
import http from "node:http";
import { readFileSync, appendFileSync, existsSync, createReadStream, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { createThrottle } from "./throttle.mjs";
import { createHash, createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
const HERE = dirname(fileURLToPath(import.meta.url));
const S2 = process.env.S2_DIR ?? join(homedir(), "eta-data/orbox-staging/film/note-pilot/surgeon2");
const PORT = Number(process.env.PORT ?? 43131), HOST = process.env.HOST ?? "100.86.4.104";
const PUBLIC_PORT = Number(process.env.PUBLIC_PORT ?? 43132), PUBLIC_HOST = process.env.PUBLIC_HOST ?? "127.0.0.1";
const GATE_FILE = process.env.GATE_FILE ?? join(homedir(), ".secrets/surgeon2-gate.env");
const data = JSON.parse(readFileSync(join(S2, "data.json"), "utf8"));
const NONE = "Not a step on this list", CANNOT = "Cannot tell from this clip";
const PUBLIC = { "/app.js": ["app.js", "text/javascript; charset=utf-8"], "/style.css": ["style.css", "text/css; charset=utf-8"], "/copy.json": ["copy.json", "application/json"] };
// The page is one file with its CSS and JS inline, so it loads the same at /x and /x/ behind a path prefix.
const page = () => readFileSync(join(HERE, "public", "index.html"), "utf8")
  .replace('<link rel="stylesheet" href="/style.css">', () => "<style>" + readFileSync(join(HERE, "public", "style.css"), "utf8") + "</style>")
  .replace('<script src="/app.js"></script>', () => "<script>" + readFileSync(join(HERE, "public", "app.js"), "utf8") + "</script>");
const COPY = () => JSON.parse(readFileSync(join(HERE, "copy.json"), "utf8"));
const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const html = (res, code, body) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" }); res.end(body); };
const shell = (inner, script = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(COPY().title)}</title>
<style>body{font:22px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#000}input,button{font:inherit;min-height:52px;border:3px solid #000;border-radius:10px;padding:6px 14px}input{width:100%;margin:8px 0}button{background:#fff;font-weight:700;cursor:pointer}#err{color:#a00000;font-weight:700}</style></head><body>${inner}${script ? `<script>${script}</script>` : ""}</body></html>`;
const notOpen = () => shell(`<h1>${esc(COPY().title)}</h1><p>${esc(COPY().not_open)}</p>`);
const loginPage = () => { const c = COPY(); return shell(`<h1>${esc(c.title)}</h1><p>${esc(c.login_line)}</p><form id="f"><label for="pw"><b>${esc(c.login_field)}</b></label><input id="pw" type="password" autocomplete="current-password" required><button type="submit">${esc(c.login_button)}</button></form><p id="err" role="alert"></p>`,
  `const base = location.pathname.endsWith("/") ? location.pathname : location.pathname + "/";
document.getElementById("f").onsubmit = async (e) => { e.preventDefault(); const r = await fetch(base + "login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: document.getElementById("pw").value }) }).catch(() => null);
  if (r && r.ok) { location.reload(); return; } let m = ${JSON.stringify(c.login_error)}; try { m = (await r.json()).error || m; } catch {} document.getElementById("err").textContent = m; document.getElementById("pw").select(); };`); };
// ---- password gate (public listener only). The decision is by listener, never by a header.
const readGate = () => { try { const t = readFileSync(GATE_FILE, "utf8"), g = {}; for (const l of t.split("\n")) { const m = /^(GATE_SALT|GATE_HASH)=(\S+)$/.exec(l.trim()); if (m) g[m[1]] = m[2]; } return g.GATE_SALT && /^[0-9a-f]{64}$/.test(g.GATE_HASH ?? "") ? g : null; } catch { return null; } };
const cookieKey = (g) => createHash("sha256").update("s2gate-cookie:" + g.GATE_HASH).digest();
const sign = (g, exp) => createHmac("sha256", cookieKey(g)).update(String(exp)).digest("base64url");
const cookieOk = (g, header) => { const m = /(?:^|;\s*)s2gate=([0-9]{10,13})\.([A-Za-z0-9_-]{43})(?:;|$)/.exec(header ?? ""); if (!m || Number(m[1]) < Date.now()) return false; const a = Buffer.from(sign(g, m[1])), b = Buffer.from(m[2]); return a.length === b.length && timingSafeEqual(a, b); };
const passOk = (g, pw) => { const d = scryptSync(String(pw).normalize("NFC"), Buffer.from(g.GATE_SALT, "hex"), 32); return timingSafeEqual(d, Buffer.from(g.GATE_HASH, "hex")); };
const throttle = createThrottle({ file: join(S2, "throttle.json") });
const clientOf = (req) => (req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "?";
function gate(req, res, p) { // returns true when the request may go on
  const g = readGate();
  if (!g) { html(res, 503, notOpen()); return false; }
  if (req.method === "POST" && p === "/login") {
    let body = ""; req.on("data", (d) => { body += d; if (body.length > 2000) req.destroy(); });
    req.on("end", () => { const c = clientOf(req), C = COPY();
      if (throttle.locked(c)) return send(res, 429, { error: C.login_error + " " + C.login_wait });
      let pw; try { pw = JSON.parse(body).password; } catch { pw = null; }
      if (typeof pw !== "string" || pw.length > 200 || !passOk(g, pw)) { throttle.failed(c); return send(res, 401, { error: C.login_error }); }
      throttle.ok(c); const exp = Date.now() + 30 * 86400000;
      res.writeHead(200, { "content-type": "application/json", "cache-control": "private, no-store", "set-cookie": `s2gate=${exp}.${sign(g, exp)}; Max-Age=${30 * 86400}; Path=/; HttpOnly; Secure; SameSite=Lax` }); res.end('{"ok":true}'); });
    return false;
  }
  if (cookieOk(g, req.headers.cookie)) return true;
  if (req.method === "GET" && p === "/") html(res, 401, loginPage()); else send(res, 401, { error: "login needed" });
  return false;
}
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
const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "content-type": type, "cache-control": "private, no-store" }); res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
function clip(req, res, no) {
  const c = data.clips[no - 1]; const f = c && join(S2, "clips", `${c.id}.mp4`);
  if (!f || !existsSync(f)) return send(res, 404, { error: "no clip" });
  const size = statSync(f).size, h = { "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": "private, no-store" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (!m) { res.writeHead(200, { ...h, "content-length": size }); return createReadStream(f).pipe(res); }
  let a = m[1] === "" ? size - Number(m[2]) : Number(m[1]), b = m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (!(a >= 0 && a <= b)) { res.writeHead(416, { "content-range": `bytes */${size}`, "cache-control": "private, no-store" }); return res.end(); }
  res.writeHead(206, { ...h, "content-range": `bytes ${a}-${b}/${size}`, "content-length": b - a + 1 }); createReadStream(f, { start: a, end: b }).pipe(res);
}
const inner = (gated, req, res, u) => {
  const p = u.pathname;
  if (gated && !gate(req, res, p)) return;
  if (req.method === "GET" && p === "/") return html(res, 200, page());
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
};
// Any error in a request ends that request only: 400 for a bad target, 500 for anything else, never any request data in the reply or the log.
const handle = (gated) => (req, res) => {
  try {
    let u; try { u = new URL(req.url, "http://x"); } catch { return send(res, 400, { error: "bad request" }); }
    inner(gated, req, res, u);
  } catch { try { if (!res.headersSent) send(res, 500, { error: "error" }); else res.end(); } catch { /* socket gone */ } }
};
process.on("uncaughtException", () => console.error("surgeon2: an error was caught and ignored"));
process.on("unhandledRejection", () => console.error("surgeon2: a rejected promise was caught and ignored"));
const mk = (gated) => { const sv = http.createServer(handle(gated)); sv.on("clientError", (e, sock) => { if (sock.writable) sock.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\ncache-control: private, no-store\r\n\r\n"); else sock.destroy(); }); return sv; };
mk(false).listen(PORT, HOST, () => console.log(`surgeon2 on ${HOST}:${PORT} (tailnet, no password)`));
mk(true).listen(PUBLIC_PORT, PUBLIC_HOST, () => console.log(`surgeon2 on ${PUBLIC_HOST}:${PUBLIC_PORT} (password gate)`));
