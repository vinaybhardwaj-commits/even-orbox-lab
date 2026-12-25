// Changes one thing in the new code, runs the SHIPPED tests on a copy, and lists the changes that no test notices.
// Run: node .bc/review/mutate.mjs [text in the name, for some of them]   Two copies work side by side under /tmp/rv-mut-*.
import { execFile, execFileSync } from "node:child_process"; import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, ""), only = process.argv[2];
const RULE = "src/lib/knob/late-rule.ts", ACTIVE = "src/lib/knob/active.ts", ROUTE = "src/app/api/anaes-record/route.ts", MENU = "src/app/api/anaes-record/knob-menu/route.ts", GW = "knob-gateway/src/gateway.ts", NAV = "src/lib/knob/nav.ts";
const M = [
  ["rule 1: 3 s becomes 15 s", RULE, "SWITCH_SLACK_MS = 3000", "SWITCH_SLACK_MS = 15000"],
  ["rule 2: the end of the other case is not capped by the start", RULE, "Math.min(step.at, start) - SWITCH_SLACK_MS", "step.at - SWITCH_SLACK_MS"],
  ["rule 3: an unreadable line before the start is skipped", RULE, "if (!step || other(step.new)) return start - SWITCH_SLACK_MS;", "if (!step) continue; if (other(step.new)) return start - SWITCH_SLACK_MS;"],
  ["rule 4: a lost end of the other case is ignored", RULE, "if (!step || other(step.new)) return start", "if (!step) return start"],
  ["rule 5: a lost start of the other case is ignored", RULE, "if (!step || other(step.old)) return end", "if (!step) return end"],
  ["rule 6: an unreadable line after the end is skipped", RULE, "if (!step || other(step.old)) return end + SWITCH_SLACK_MS;", "if (!step) continue; if (other(step.old)) return end + SWITCH_SLACK_MS;"],
  ["rule 7: the later limit wins after the end", RULE, "return Math.min(end + MADE_SLACK_MS", "return Math.max(end + MADE_SLACK_MS"],
  ["rule 8: the earlier limit wins before the start", RULE, "return Math.max(start - MADE_SLACK_MS", "return Math.min(start - MADE_SLACK_MS"],
  ["rule 9: only the start of the press time must be inside", RULE, "latestMs <= upperBound", "earliestMs <= upperBound"],
  ["rule 10: only the end of the press time must be inside", RULE, "<= earliestMs && latestMs", "<= latestMs && latestMs"],
  ["rule 11: an end before the start is taken", RULE, " || ends.at < opens.at) continue;", ") continue;"],
  ["rule 12: the open time also for a case that is not on the table", RULE, "if (!activeNow) return false;", ""],
  ["rule 13: a start in the future counts as it stands", RULE, "(opening.at > nowMs ? nowMs - MADE_SLACK_MS : lowerBound(steps, last, caseId))", "lowerBound(steps, last, caseId)"],
  ["rule 14: a start in the future lets everything in", RULE, "opening.at > nowMs ? nowMs - MADE_SLACK_MS", "opening.at > nowMs ? 0"],
  ["rule 15: no opening line: 15 s", RULE, "Math.min(known.at, nowMs) - SWITCH_SLACK_MS", "Math.min(known.at, nowMs) - MADE_SLACK_MS"],
  ["rule 16: no opening line: a last line in the future counts", RULE, "Math.min(known.at, nowMs)", "known.at"],
  ["rule 17: no opening line: the first readable line", RULE, "steps.findLast(", "steps.find("],
  ["rule 18: a press time that is not finite passes", RULE, "if (!Number.isFinite(earliestMs) || !Number.isFinite(latestMs)) return false;", "if (!Number.isFinite(earliestMs)) return false;"],
  ["rule 19: a pair with one name is no double", RULE, "[group, entry, name].map(", "[group, entry, name, Math.random()].map("],
  ["rule 20: capitals make another thing", RULE, 'String(x ?? "").trim().toLowerCase()', 'String(x ?? "")'],
  ["store 1: the case file first, the history after it", ACTIVE, /(    \/\/ The history first:[\s\S]*?\n)(    if \(audit\)[^\n]*\n)(    const tmp[\s\S]*?rename\(tmp, file\(root\)\);\n)/, (_, a, b, c) => a + c + b],
  ["store 2: no line break before the history line", ACTIVE, "`\\n${audit}\\n`", "`${audit}\\n`"],
  ["store 3: history unreadable: the case on the table is refused", ACTIVE, "if (activeNow) return Number.isFinite(earliestMs) && Number.isFinite(latestMs);", ""],
  ["store 4: history unreadable: another case is refused for good", ACTIVE, 'throw new Error("The history of the active cases could not be read.");', "return false;"],
  ["store 5: unreadable lines are left out", ACTIVE, "step === null || step.ot === ot", "step !== null && step.ot === ot"],
  ["store 6: the question does not wait for a change in progress", ACTIVE, /const run = queue\.then\(async \(\) => \{\n    const activeNow/, "const run = Promise.resolve().then(async () => {\n    const activeNow"],
  ["store 7: a question that failed blocks the queue", ACTIVE, /(earliestMs, latestMs, Date\.now\(\)\);\n  \}\);\n)  queue = run\.catch\(\(\) => undefined\);/, "$1  queue = run;"],
  ["route 1: no turns", ROUTE, "inTurn(() => write(request, known))", "write(request, known)"],
  ["route 2: a failed turn blocks the next one", ROUTE, /const mine = turn\.then\(run, run\);\n  turn = mine\.catch\(\(\) => undefined\);/, "const mine = turn.then(run);\n  turn = mine.then((r) => { if ((r as { status?: number }).status !== 200) throw new Error(\"x\"); });\n  turn.catch(() => undefined);"],
  ["route 3: knob: a pair is a double", ROUTE, "if (seen.has(key) || inRequest.has(thingOf(key, item))) return reply(\"That knob entry", "if (seen.has(key) || [...inRequest].some((x) => x.includes(key))) return reply(\"That knob entry"],
  ["route 4: knob: the same thing twice passes", ROUTE, "if (seen.has(key) || inRequest.has(thingOf(key, item))) return reply(\"That knob entry", "if (seen.has(key)) return reply(\"That knob entry"],
  ["route 5: tablet: a pair is a double", ROUTE, "if (seen.has(key) || inRequest.has(thingOf(key, item))) return reply(\"That tablet entry", "if (seen.has(key) || [...inRequest].some((x) => x.includes(key))) return reply(\"That tablet entry"],
  ["route 6: tablet: the same thing twice passes", ROUTE, "if (seen.has(key) || inRequest.has(thingOf(key, item))) return reply(\"That tablet entry", "if (seen.has(key)) return reply(\"That tablet entry"],
  ["route 7: signed in between: the name of the signer goes out", ROUTE, "if (knobAdd && error instanceof RecordError", "if (false && error instanceof RecordError"],
  ["route 8: only the first press time of a request is judged", ROUTE, "for (const [earliest, latest] of times) if", "for (const [earliest, latest] of times.slice(0, 1)) if"],
  ["route 9: `made` in any form", ROUTE, " && ISO_TIME.test(body.made)", ""],
  ["route 10: the older knob's press time is `t` alone", ROUTE, "map((t) => [t, t + MAX_OFF_MS])", "map((t) => [t, t])"],
  ["route 11: the signature is judged before the press time", ROUTE, /(      const times = pressTimes\(body\);[\s\S]*?)(      \/\/ A signed record takes no entry[\s\S]*?      if \(record\.signed\) return reply\("record_signed", 409\);\n)/, (_, a, b) => b + a],
  ["route 12: `made` gets onto the record", ROUTE, "body as unknown as Action)", "(body.made && body.entry ? { ...body, entry: { ...(body.entry as object), text: String(body.made) } } : body) as unknown as Action)"],
  ["menu 1: the app does not say late", MENU, ", late: true }", " }"],
  ["gateway 1: no second look after a refusal", GW, "error.status !== 0 && error.status !== 409", "error.status !== 0"],
  ["gateway 2: record unreadable after a refusal: a final no", GW, 'if (!after && error.status === 409) throw new AppError("The entry could not be checked just now. Try again.", 0, true);', ""],
  ["gateway 3: another entry under the number counts as found", GW, 'if (found === "other") return reused();', 'if (found === "other") throw error;'],
  ["gateway 4: the cancel names the signer", GW, "return fail(undoLine(e), e.transient);", "return fail(e.message, e.transient);"],
  ["gateway 5: the route of a drug is dropped", GW, '"unit", "route", "mode"', '"unit", "mode"'],
  ["gateway 6: late is always said", GW, "isObject(menu) && menu.late === true ? { late: true } : {}", "isObject(menu) ? { late: true } : {}"],
  ["gateway 7: late is never said", GW, "isObject(menu) && menu.late === true ? { late: true } : {}", "isObject(menu) && menu.late === 1 ? { late: true } : {}"],
  ["gateway 8: a push carries the time too", GW, "live.socket.send(JSON.stringify(menuMessage(menu)));", "live.socket.send(JSON.stringify({ ...menuMessage(menu), now: now().toISOString() }));"],
  ["gateway 9: the answer has no time", GW, "send({ ...menuMessage(menu), now: now().toISOString() });", "send(menuMessage(menu));"],
  ["gateway 10: the older knob gets the word record_signed", GW, "signed && off === undefined ? SIGNED_LINE : e.message", "e.message"],
  ["gateway 11: the press time does not go to the app", GW, "{ entries: sent }, ot, made)", "{ entries: sent }, ot, undefined)"],
  ["gateway 12: half of a pair counts as the pair", GW, "held.length !== items.length || held.some", "held.some"],
  ["gateway 13: an entry found after a refusal is said to be a duplicate for ever, not kept", GW, "done = { ids: found.map((item) => item.id), entries: found };", "done = { ids: [], entries: found };"],
  ["gateway 14: the press is `t` itself", GW, "Date.parse(t) + off * 60000", "Date.parse(t)"],
  ["nav 1: a refusal under the eyes is told again", NAV, "!input.ok && (watched || d.told) ? true", "!input.ok && d.told ? true"],
  ["nav 2: a repeated refusal is told again", NAV, "!input.ok && (watched || d.told) ? true", "!input.ok && watched ? true"],
  ["nav 3: an ok keeps told", NAV, "told: !input.ok && (watched || d.told) ? true : undefined", "told: watched || d.told ? true : undefined"],
  ["nav 4: a refused cancel keeps told", NAV, "{ stands: reasonOf(input.error), told: undefined }", "{ stands: reasonOf(input.error) }"],
  ["nav 5: the row stays after a cancel that was taken", NAV, "if (input.ok) return out({ ...state, done: state.done.filter((d) => !mine(d)) });", "if (input.ok) return out(state);"],
  ["nav 6: an ok for a cancel removes a row that stands", NAV, "d.seq === input.seq && d.undone;", "d.seq === input.seq;"],
  ["nav 7: Home tells again and again", NAV, "news.includes(d) ? { ...d, told: true } : d", "d"],
  ["nav 8: the cap drops refused cancels", NAV, "d.status !== \"saved\" || d.undone || d.stands !== undefined || ++plain", "d.status !== \"saved\" || d.undone || ++plain"],
  ["nav 9: the cap drops cancels that wait", NAV, "d.status !== \"saved\" || d.undone || d.stands", "d.status !== \"saved\" || d.stands"],
  ["nav 10: the cap drops held and queued rows", NAV, "d.status !== \"saved\" || d.undone", "d.undone"],
  ["nav 11: no cap", NAV, "++plain <= KEEP", "++plain <= 100000"],
  ["nav 12: a refusal does not start the 10 s again", NAV, "until_ms: input.ok ? m.until_ms : now + RESULT_MS", "until_ms: m.until_ms"],
  ["nav 13: the Cancel screen stays on a refusal", NAV, "if (m.kind === \"cancel\" && m.seq === input.seq && !input.ok) return to(next, { kind: \"held\", seq: m.seq });", ""],
  ["nav 14: the cursor of Last does not follow after a cancel's answer", NAV, "return sameRow(state, undoAck(state, input));", "return undoAck(state, input);"],
  ["nav 15: a refused cancel opened does not tell the host", NAV, ", until_ms: now + RESULT_MS }, { seen: d.seq });", ", until_ms: now + RESULT_MS });"],
  ["nav 16: a refused cancel opened stays marked", NAV, "setRow(state, d.seq, { stands: undefined, told: undefined })", "state"],
  ["nav 17: Home comes back on another section", NAV, "home(state, m.i ?? state.sec)", "home(state, state.sec)"],
  ["nav 18: line breaks of the server's text stay", NAV, ".replace(/[\\u0000-\\u001f\\u007f]+/g, \" \")", ""],
  ["nav 19: a refused cancel cannot be opened with no active case", NAV, "if (d.stands !== undefined) return to(", "if (d.stands !== undefined && !state.noCase) return to("],
  ["nav 20: a hold on a refused Result undoes", NAV, "return m.result === \"refused\" ? home(state) : undoSeq", "return undoSeq"],
  ["nav 21: a red message stays 3 s", NAV, "...words, until_ms: now + RESULT_MS, i }", "...words, until_ms: now + NOTICE_MS, i }"],
  ["nav 22: opening a held row does not count as told", NAV, "to(setRow(state, d.seq, { told: true }), { kind: \"held\", seq: d.seq })", "to(state, { kind: \"held\", seq: d.seq })"],
  ["nav 23: an entry being cancelled needs a look", NAV, "!d.undone && (d.status === \"held\"", "(d.status === \"held\""],
  ["nav 24: a held entry comes back from a refused cancel as a refused cancel", NAV, "...(d.status === \"held\" ? {} : { stands", "...(false ? {} : { stands"],
  ["nav 25: Home tells also over a list", NAV, "if (m.kind === \"home\") return tell(state, m.i, now_ms);", "if (m.kind === \"home\" || m.kind === \"list\") return tell(state, m.i, now_ms);"],
  ["nav 26: the words of the title when both kinds wait", NAV, "held ? \"to check\" : \"not undone\"", "held ? \"not sent\" : \"not undone\""],
];
const APP_TESTS = ["active", "late", "every-item", "app-guard", "nav", "mirror-map"].map((n) => `src/lib/knob/${n}.test.mjs`).concat("src/lib/tablet/tablet-guard.test.mjs");
const exec = (cmd, args, cwd) => new Promise((r) => execFile(cmd, args, { cwd, maxBuffer: 1 << 28, timeout: 240000, env: { ...process.env, HOME: join(cwd, "..") } }, (e, out, err) => r({ code: e ? e.code ?? 1 : 0, out: `${out}${err}` })));
const failing = (out) => [...out.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]).filter((n) => !/\.test\.(js|mjs)$/.test(n));
function copy(n) {
  const d = `/tmp/rv-mut-${n}`; rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); execFileSync("bash", ["-c", `git -C ${REPO} archive HEAD | tar -x -C ${d}`]); symlinkSync(join(REPO, "node_modules"), join(d, "node_modules")); cpSync(join(REPO, "knob-gateway/node_modules"), join(d, "knob-gateway/node_modules"), { recursive: true });
  if (!existsSync(join(d, "public/cases"))) throw new Error("no cases"); return d;
}
async function run(d, file) {
  if (file !== GW) { const r = await exec("node", ["--test", ...(file === NAV ? ["src/lib/knob/nav.test.mjs", "src/lib/knob/mirror-map.test.mjs"] : APP_TESTS.filter((t) => !/nav|mirror/.test(t)))], d); const f = failing(r.out); if (r.code && !f.length) f.push(`the run failed: ${r.out.slice(0, 200)}`); if (file !== RULE || f.length) return f; }
  const b = await exec("npm", ["run", "--silent", "build"], join(d, "knob-gateway")); if (b.code) return [`does not compile: ${b.out.slice(0, 160)}`]; const r = await exec("bash", ["-c", "node --test dist/test/*.test.js"], join(d, "knob-gateway")); return failing(r.out);
}
const list = M.filter(([n]) => !only || n.includes(only)), out = new Array(list.length), copies = [copy(1), copy(2)];
const base = { [GW]: new Set(await run(copies[0], GW)) }; console.log(`gateway tests that fail here without a change (run as root): ${[...base[GW]].join("; ") || "none"}`); for (const f of [ROUTE, NAV]) { const x = await run(copies[1], f); if (x.length) console.log(`app tests that fail without a change: ${x.join("; ")}`); base[f] = new Set(x); }
let next = 0; await Promise.all(copies.map(async (d) => { for (;;) { const i = next++; if (i >= list.length) return; const [name, file, from, to] = list[i], p = join(d, file), text = readFileSync(p, "utf8"); const changed = text.replace(from, to); if (changed === text || (typeof from === "string" && text.split(from).length !== 2)) { out[i] = `NOT MADE ${name}`; console.log(out[i]); continue; }
  writeFileSync(p, changed); const f = (await run(d, file)).filter((x) => !base[GW].has(x) && !(base[file === NAV ? NAV : ROUTE] ?? new Set()).has(x)); writeFileSync(p, text); out[i] = f.length ? `caught   ${name} (${f.length}: ${f[0].slice(0, 90)})` : `SURVIVED ${name}`; console.log(out[i]); } }));
const n = (w) => out.filter((x) => x.startsWith(w)).length; console.log(`\n${list.length} mutations: ${n("caught")} caught, ${n("SURVIVED")} survived, ${n("NOT MADE")} not made`); for (const x of out.filter((y) => !y.startsWith("caught"))) console.log(`  ${x}`);
