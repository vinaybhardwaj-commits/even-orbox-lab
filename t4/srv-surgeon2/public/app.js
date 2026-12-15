"use strict";
(async () => {
const BASE = location.pathname.endsWith("/") ? location.pathname : location.pathname + "/";
const $ = (id) => document.getElementById(id);
const el = (t, a = {}, ...k) => { const e = document.createElement(t); for (const [n, v] of Object.entries(a)) { if (n === "text") e.textContent = v; else e.setAttribute(n, v); } k.forEach((x) => e.append(x)); return e; };
let C, CFG;
try { [C, CFG] = await Promise.all([fetch(BASE + "copy.json").then((r) => r.json()), fetch(BASE + "api/config").then((r) => r.json())]); } catch { $("err").textContent = "The page could not load. Reload the page to try again."; return; }
const f = (s, o) => s.replace(/\{(\w+)\}/g, (_, k) => o[k]);
const mmss = (t) => { t = Math.max(0, Math.round(t)); return String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0"); };
const NONE = C.none_step, CANNOT = C.cannot_tell;
$("title").textContent = C.title; document.title = C.title; $("ins-title").textContent = C.instructions_title;
C.instructions.forEach((t) => $("ins-list").append(el("li", { text: t })));
$("question").textContent = C.question; $("comment-label").textContent = C.comment_label; $("best-label").textContent = C.best_time_label;
$("b-best").textContent = C.best_time_button; $("b-bestclear").textContent = C.best_time_clear; $("b-prev").textContent = C.prev; $("b-next").textContent = C.next;
$("jump-title").textContent = C.jump_title; $("held-title").textContent = C.held_title; $("keys").textContent = C.keys; $("zoom-help").textContent = C.zoom_help; $("speed-label").textContent = C.speed;
for (const [id, k] of [["b-play", "play"], ["b-fback", "frame_back"], ["b-fforw", "frame_forward"], ["b-sback", "sec_back"], ["b-sforw", "sec_forward"], ["b-hold", "hold"], ["b-zoom", "zoom_in"], ["b-zreset", "zoom_reset"], ["b-full", "fullscreen"]]) $(id).textContent = C[k];
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
let reviewer = "", cur = 1, answers = {}, fps = 25;
const vid = $("vid"), clipInfo = () => CFG.clips[cur - 1];

// ---- name box
function renderWho() {
  const w = $("who"); w.textContent = "";
  if (reviewer) { w.append(el("p", { text: C.name_label + ": " + reviewer }), el("button", { id: "b-name", text: C.name_change })); $("b-name").onclick = () => { reviewer = ""; store.set("s2name", ""); $("work").hidden = true; renderWho(); }; return; }
  const inp = el("input", { type: "text", id: "name", maxlength: "60", autocomplete: "name", "aria-label": C.name_label }); inp.value = store.get("s2name") || "";
  const go = el("button", { id: "b-start-name", text: C.name_start });
  w.append(el("label", { for: "name" }, el("b", { text: C.name_label })), el("div", { class: "row" }, inp, go), el("p", { id: "name-msg", text: "" }));
  const start = () => { const v = inp.value.replace(/\s+/g, " ").trim(); if (!v) { $("name-msg").textContent = C.name_missing; return; } reviewer = v; store.set("s2name", v); startWork(); };
  go.onclick = start; inp.onkeydown = (e) => { if (e.key === "Enter") start(); };
}
async function startWork() {
  renderWho(); $("err").textContent = "";
  try { const p = await fetch(BASE + "progress?reviewer=" + encodeURIComponent(reviewer)).then((r) => r.json()); answers = {}; for (const [n, a] of Object.entries(p.answers || {})) answers[n] = a; }
  catch { $("err").textContent = C.load_failed; return; }
  $("work").hidden = false; $("instructions").open = false; buildJump();
  let first = CFG.clips.find((c) => !isDone(c.no)); show(first ? first.no : CFG.total);
}

// ---- jump list and progress
const isDone = (n) => !!(answers[n] && answers[n].step_choice);
function buildJump() { const j = $("jump"); j.textContent = ""; CFG.clips.forEach((c) => { const b = el("button", { type: "button", "data-n": c.no, text: String(c.no) }); b.onclick = () => show(c.no); j.append(b); }); refreshJump(); }
function refreshJump() {
  const n = CFG.clips.filter((c) => isDone(c.no)).length; $("progress-line").textContent = f(C.answered_line, { a: n, total: CFG.total });
  for (const b of $("jump").children) { const k = Number(b.dataset.n), d = isDone(k); b.className = (d ? "done " : "") + (k === cur ? "cur" : ""); b.setAttribute("aria-label", `${k}, ${d ? C.jump_answered : C.jump_open}`); b.textContent = d ? k + " ✓" : String(k); if (k === cur) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current"); }
}

// ---- save
let saveTimer = 0, saving = Promise.resolve();
function msg(t, bad) { const m = $("save-msg"); m.textContent = t; m.className = bad ? "bad" : ""; }
function currentAnswer() { return answers[cur] || null; }
function save(no) {
  const a = answers[no]; if (!a || !a.step_choice) return Promise.resolve();
  const body = JSON.stringify({ reviewer, clip_no: no, step_choice: a.step_choice, comment: a.comment || "", best_time_s: a.best_time_s ?? null, ts: new Date().toISOString() });
  msg(C.saving);
  saving = saving.then(() => fetch(BASE + "answer", { method: "POST", headers: { "content-type": "application/json" }, body }).then((r) => { if (!r.ok) throw 0; msg(C.saved); }).catch(() => msg(C.save_failed, true)));
  return saving;
}
function chosen(v) { const a = answers[cur] || (answers[cur] = {}); a.step_choice = v; a.comment = $("comment").value; refreshSteps(); refreshJump(); save(cur); }
function onComment() { const a = answers[cur] || (answers[cur] = {}); a.comment = $("comment").value; clearTimeout(saveTimer); if (!a.step_choice) { msg(C.comment_wait, true); return; } const no = cur; saveTimer = setTimeout(() => { saveTimer = 0; save(no); }, 500); }
function flush() { if (!saveTimer) return; clearTimeout(saveTimer); saveTimer = 0; const a = answers[cur]; if (a && a.step_choice) save(cur); }
$("comment").oninput = onComment; $("comment").onblur = flush;

function refreshSteps() { const a = currentAnswer(); for (const l of $("steps").children) { const on = a && a.step_choice === l.dataset.v; l.classList.toggle("sel", !!on); l.querySelector("input").checked = !!on; } }
function buildSteps(op) {
  const s = $("steps"); s.textContent = ""; const o = CFG.ops[op];
  [...o.steps.map((t, i) => [t, `${i + 1}. ${t}`]), [NONE, NONE], [CANNOT, CANNOT]].forEach(([v, label]) => {
    const inp = el("input", { type: "radio", name: "step" }); const l = el("label", { "data-v": v }, inp, el("span", { text: label })); inp.onchange = () => chosen(v); s.append(l);
  });
}
function refreshBest() { const a = currentAnswer(); const t = a && a.best_time_s; $("best-text").textContent = t == null ? C.best_time_none : f(C.best_time_value, { t: mmss(t) }); }
$("b-best").onclick = () => { const a = answers[cur] || (answers[cur] = {}); a.best_time_s = Math.round(vid.currentTime * 10) / 10; refreshBest(); if (a.step_choice) save(cur); else msg(C.comment_wait, true); };
$("b-bestclear").onclick = () => { const a = answers[cur]; if (a) { a.best_time_s = null; refreshBest(); if (a.step_choice) save(cur); } };

// ---- zoom (view only)
function zoomable(box, target, canZoom, onTap) {
  const st = { s: 1, x: 0, y: 0 }, ptrs = new Map(); let moved = false, pinch0 = null;
  const apply = () => { const w = box.clientWidth, h = box.clientHeight; st.x = Math.min(0, Math.max(w * (1 - st.s), st.x)); st.y = Math.min(0, Math.max(h * (1 - st.s), st.y)); target.style.transform = `translate(${st.x}px,${st.y}px) scale(${st.s})`; };
  const zoomAt = (px, py, s2) => { s2 = Math.min(4, Math.max(1, s2)); st.x = px - (px - st.x) * (s2 / st.s); st.y = py - (py - st.y) * (s2 / st.s); st.s = s2; if (s2 === 1) { st.x = 0; st.y = 0; } apply(); };
  const rel = (e) => { const r = box.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  box.addEventListener("pointerdown", (e) => { box.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, rel(e)); moved = false; if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: st.s }; } });
  box.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId)) return; const p = rel(e), old = ptrs.get(e.pointerId); ptrs.set(e.pointerId, p);
    if (ptrs.size === 2 && pinch0) { const [a, b] = [...ptrs.values()]; if (canZoom()) { zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, pinch0.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch0.d); } moved = true; return; }
    if (ptrs.size === 1 && st.s > 1) { const dx = p[0] - old[0], dy = p[1] - old[1]; if (Math.abs(dx) + Math.abs(dy) > 0) { moved = moved || Math.abs(dx) + Math.abs(dy) > 2; st.x += dx; st.y += dy; apply(); } }
  });
  const up = (e) => { if (!ptrs.has(e.pointerId)) return; const wasOne = ptrs.size === 1; const p = ptrs.get(e.pointerId); ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch0 = null;
    if (wasOne && !moved && e.type === "pointerup") { if (canZoom()) zoomAt(p[0], p[1], st.s < 2 ? 2 : st.s < 4 ? 4 : 1); else if (onTap) onTap(); } };
  box.addEventListener("pointerup", up); box.addEventListener("pointercancel", up);
  return { reset() { st.s = 1; st.x = 0; st.y = 0; apply(); }, step() { zoomAt(box.clientWidth / 2, box.clientHeight / 2, st.s < 2 ? 2 : st.s < 4 ? 4 : 4); }, scale: () => st.s };
}
const stageZoom = zoomable($("stage"), vid, () => vid.paused, () => vid.pause());
$("b-zoom").onclick = () => { if (!vid.paused) vid.pause(); stageZoom.step(); }; $("b-zreset").onclick = () => stageZoom.reset();

// ---- player
const dur = () => (isFinite(vid.duration) && vid.duration > 0 ? vid.duration : clipInfo().duration);
function paint() {
  const d = dur(), t = vid.currentTime, ci = clipInfo();
  $("fill").style.width = (100 * t / d) + "%"; $("knob").style.left = (100 * t / d) + "%";
  $("time-text").textContent = f(C.time_of, { t: mmss(t), d: mmss(d) });
  $("b-play").textContent = vid.paused ? C.play : C.pause; $("bar").setAttribute("aria-valuenow", String(Math.round(t))); $("bar").setAttribute("aria-valuemax", String(Math.round(d)));
}
function layoutBand() {
  const ci = clipInfo(), d = dur(), a = ci.lead_in, b = ci.lead_in + ci.target;
  $("band").style.left = (100 * a / d) + "%"; $("band").style.width = (100 * (b - a) / d) + "%";
  const bl = $("bandlabel"); bl.textContent = ""; const sp = el("span", { text: C.band_label }); sp.style.left = (100 * a / d) + "%"; bl.append(sp);
  $("marked-text").textContent = f(C.marked_from_to, { a: mmss(a), b: mmss(b) });
}
const seek = (t) => { vid.currentTime = Math.min(Math.max(0, t), Math.max(0, dur() - 0.01)); paint(); };
const stepFrame = (n) => { vid.pause(); fps = clipInfo().fps || 25; seek((Math.floor(vid.currentTime * fps + 1e-6) + n + 0.5) / fps); };
const toggle = () => { if (vid.paused) vid.play(); else vid.pause(); };
vid.addEventListener("timeupdate", paint); vid.addEventListener("play", paint); vid.addEventListener("pause", paint); vid.addEventListener("seeked", paint);
vid.addEventListener("loadedmetadata", () => { layoutBand(); seek(clipInfo().lead_in + 0.5 / (clipInfo().fps || 25)); });
let dragging = false; const bar = $("bar");
const fromX = (e) => { const r = bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * dur(); };
bar.addEventListener("pointerdown", (e) => { dragging = true; bar.setPointerCapture(e.pointerId); seek(fromX(e)); });
bar.addEventListener("pointermove", (e) => { if (dragging) seek(fromX(e)); });
bar.addEventListener("pointerup", () => { dragging = false; }); bar.addEventListener("pointercancel", () => { dragging = false; });
$("b-play").onclick = toggle; $("b-start").onclick = () => { seek(0); vid.play(); };
$("b-fback").onclick = () => stepFrame(-1); $("b-fforw").onclick = () => stepFrame(1); $("b-sback").onclick = () => seek(vid.currentTime - 5); $("b-sforw").onclick = () => seek(vid.currentTime + 5);
const speeds = [0.25, 0.5, 1, 2], sp = $("speeds");
speeds.forEach((s) => { const b = el("button", { type: "button", text: s + "x", "data-s": s }); b.onclick = () => setSpeed(s); sp.append(b); });
function setSpeed(s) { vid.playbackRate = s; for (const b of sp.querySelectorAll("button")) b.setAttribute("aria-pressed", String(Number(b.dataset.s) === s)); }
setSpeed(1);
const pl = $("player"); $("b-full").onclick = () => { const fs = document.fullscreenElement || document.webkitFullscreenElement; if (fs) (document.exitFullscreen || document.webkitExitFullscreen).call(document); else if (pl.requestFullscreen) pl.requestFullscreen(); else if (pl.webkitRequestFullscreen) pl.webkitRequestFullscreen(); else if (vid.webkitEnterFullscreen) vid.webkitEnterFullscreen(); };
document.addEventListener("keyup", (e) => { if (e.key === " " && !$("work").hidden && !(e.target.tagName === "INPUT" && e.target.type === "text")) e.preventDefault(); });
document.addEventListener("keydown", (e) => {
  if ($("work").hidden || e.ctrlKey || e.metaKey || e.altKey) return; const t = e.target.tagName; if (t === "INPUT" && e.target.type === "text" || t === "TEXTAREA") return;
  if (e.key === " ") { e.preventDefault(); toggle(); } else if (e.key === ",") stepFrame(-1); else if (e.key === ".") stepFrame(1);
  else if (e.key === "ArrowLeft") { e.preventDefault(); seek(vid.currentTime - 5); } else if (e.key === "ArrowRight") { e.preventDefault(); seek(vid.currentTime + 5); }
  else if (e.key === "f" || e.key === "F") $("b-full").click();
});

// ---- held frames (view only, never saved)
const held = [];
function renderHeld() {
  const h = $("held"); h.textContent = ""; $("held-none").textContent = held.length ? "" : C.held_none;
  held.forEach((x, i) => { const box = el("div", { class: "hb" }); box.append(x.canvas); const z = zoomable(box, x.canvas, () => true); x.z = z;
    const rm = el("button", { type: "button", text: C.remove }); rm.onclick = () => { held.splice(i, 1); renderHeld(); };
    h.append(el("div", { class: "hf" }, box, el("div", { class: "cap" }, el("span", { text: mmss(x.t) }), el("button", { type: "button", text: C.zoom_reset, "data-r": i }), rm))); });
  h.querySelectorAll("button[data-r]").forEach((b) => { b.onclick = () => held[Number(b.dataset.r)].z.reset(); });
  $("b-hold").disabled = held.length >= 4; $("b-hold").title = held.length >= 4 ? C.hold_full : "";
}
$("b-hold").onclick = () => { if (held.length >= 4 || !vid.videoWidth) return; vid.pause(); const c = el("canvas"); c.width = vid.videoWidth; c.height = vid.videoHeight; c.getContext("2d").drawImage(vid, 0, 0); held.push({ canvas: c, t: vid.currentTime }); renderHeld(); };

// ---- show a clip
function show(n) {
  flush(); cur = n; const ci = clipInfo(), op = CFG.ops[ci.op]; held.length = 0; renderHeld(); stageZoom.reset(); msg("");
  $("op-title").textContent = op.title; $("clip-line").textContent = f(C.clip_of, { n, total: CFG.total });
  buildSteps(ci.op); refreshSteps(); const a = currentAnswer(); $("comment").value = (a && a.comment) || ""; refreshBest();
  $("b-start").textContent = f(C.play_from_start, { n: Math.round(ci.lead_in) }); $("b-start").hidden = ci.lead_in < 1;
  $("b-prev").disabled = n <= 1; $("b-next").disabled = n >= CFG.total;
  vid.pause(); vid.src = `${BASE}clip/${n}.mp4`; vid.load(); layoutBand(); paint(); refreshJump(); $("op-title").scrollIntoView();
}
$("b-prev").onclick = () => show(cur - 1); $("b-next").onclick = () => show(cur + 1);
self.addEventListener("beforeunload", flush);
reviewer = (store.get("s2name") || "").trim();
renderWho(); renderHeld(); if (reviewer) startWork();
})();
