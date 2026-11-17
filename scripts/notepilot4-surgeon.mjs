#!/usr/bin/env node
// Round 4 step 8: static page round4/surgeon-check.html. Per window: contact sheet, "Which step is this?" with the case's step list + "none of these" + "cannot tell", gate answer behind a "show" control,
// an answers text box at the foot (lines `window id, choice`) and a Copy answers button. No server code, no storage. The gate answers are in the page source (details element), so the page is for a human reader who does not look at the source.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { R2, R4, CASES, rj } from "./notepilot4-lib.mjs";
const picks = rj(join(R4, "surgeon-picks.json")), esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const steps = Object.fromEntries(CASES.map((c) => [c, rj(join(R2, "steplists", `${c}.json`)).steps.map((s) => ({ id: s.id, name: s.name }))]));
const html = `<!doctype html><meta charset="utf-8"><title>Which step is this?</title>
<style>body{font:15px system-ui;max-width:1320px;margin:20px auto;padding:0 12px}.w{border:1px solid #bbb;border-radius:6px;padding:10px;margin:14px 0}img{max-width:100%;display:block}
.opts{columns:2;margin:8px 0}.opts label{display:block;break-inside:avoid}details{margin-top:6px;color:#444}textarea{width:100%;height:260px;font:13px monospace}button{font-size:15px;padding:6px 14px}</style>
<h1>Which step is this?</h1>
<p>${picks.length} windows of one minute each, 12 frames (one every 5 seconds, the label is the second inside the minute). For each, pick the step of the operation the frames fit best, or "none of these", or "cannot tell". The answers collect in the box at the foot; press "Copy answers" and send the text. Nothing is stored or sent by this page. The "show" control reveals what the automatic gate said; leave it closed until you have answered.</p>
${picks.map((p, i) => `<div class="w" id="${p.id}"><b>${i + 1}. ${p.id}</b><img loading="lazy" src="surgeon/${p.id}.jpg" alt="12 frames of ${p.id}">
<div class="opts">${[...steps[p.c].map((s) => [s.id, `${s.id} ${s.name}`]), ["none", "none of these"], ["cannot", "cannot tell"]].map(([v, t]) => `<label><input type="radio" name="${p.id}" value="${esc(t)}" data-id="${p.id}"> ${esc(t)}</label>`).join("")}</div>
<details><summary>show</summary>Gate: ${esc(p.gate)}${p.gate_questions.length ? "<br>Landmarks asked: " + p.gate_questions.map(esc).join(" / ") : ""}</details></div>`).join("\n")}
<h2>Answers</h2><textarea id="out" readonly></textarea><p><button id="copy">Copy answers</button> <span id="msg"></span></p>
<script>
const ids=${JSON.stringify(picks.map((p) => p.id))};
function render(){const l=[];for(const id of ids){const r=document.querySelector('input[name="'+id+'"]:checked');if(r)l.push(id+", "+r.value)}document.getElementById('out').value=l.join("\\n")}
document.addEventListener('change',render);
document.getElementById('copy').onclick=()=>{const t=document.getElementById('out');t.select();(navigator.clipboard?navigator.clipboard.writeText(t.value):Promise.resolve(document.execCommand('copy'))).then(()=>{document.getElementById('msg').textContent='copied '+t.value.split("\\n").filter(Boolean).length+' answers'})};
</script>`;
writeFileSync(join(R4, "surgeon-check.html"), html);
console.log("surgeon page", picks.length, "windows", html.length, "bytes");
