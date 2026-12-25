// madeWhileActive (active.ts, with the rule in late-rule.ts): was the case active for the OT when the knob was pressed? Run: node --test src/lib/knob/active.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

// The second write of setActive (the case file) fails while this is true. Patched before the module is loaded, because the loader keeps the functions it finds then.
let diskFull = false;
const realRename = fsp.rename;
fsp.rename = async (...args) => { if (diskFull) throw new Error("the disk is full"); return realRename(...args); };
syncBuiltinESMExports();

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const A = await jiti.import(`${process.cwd()}/src/lib/knob/active.ts`);
const R = await jiti.import(`${process.cwd()}/src/lib/knob/late-rule.ts`);

const T0 = Date.parse("2026-12-25T06:00:00.000Z");
const at = (min) => T0 + min * 60000;
const SLACK = R.MADE_SLACK_MS;
const line = (min, old, next, ot = "OT3") => JSON.stringify({ ev: "active-set", ot, old, new: next, at: new Date(at(min)).toISOString() });
/** A store dir with these active cases and these history lines (null: no history file). */
function store(active, lines) {
  const root = mkdtempSync(join(tmpdir(), "knob-active-"));
  process.env.ORBOX_NOTE_STORE_DIR = root;
  writeFileSync(join(root, "knob-active-cases.json"), JSON.stringify(active));
  if (lines) writeFileSync(join(root, "knob-active-audit.jsonl"), lines.map((l) => `${l}\n`).join(""));
  return root;
}
const made = (caseId, earliest, latest = earliest, ot = "OT3") => A.madeWhileActive(ot, caseId, earliest, latest);
// X from minute 10 to minute 20, then Y (still active).
const XY = [line(10, null, "X"), line(20, "X", "Y")];

test("closed interval next to no active case: before, inside, after, and both slack edges (15000 ms in, 15001 ms out)", async () => {
  store({}, [line(10, null, "X"), line(20, "X", null)]);
  assert.equal(SLACK, 15000);
  assert.equal(await made("X", at(15)), true);
  assert.equal(await made("X", at(5)), false);
  assert.equal(await made("X", at(25)), false);
  assert.equal(await made("X", at(10) - 15000), true);
  assert.equal(await made("X", at(10) - 15001), false);
  assert.equal(await made("X", at(20) + 15000), true);
  assert.equal(await made("X", at(20) + 15001), false);
  assert.equal(await made("Z", at(15)), false, "never active");
  assert.equal(await made("X", at(15), at(15), "OT2"), false, "another OT");
});

test("next to another case the slack is 3 s, so a press that may belong to the next patient stays out", async () => {
  assert.equal(R.SWITCH_SLACK_MS, 3000);
  // a direct switch, X to Y
  store({ OT3: "Y" }, XY);
  assert.equal(await made("X", at(20) + 3000), true);
  assert.equal(await made("X", at(20) + 3001), false);
  assert.equal(await made("Y", at(20) - 3000), true);
  assert.equal(await made("Y", at(20) - 3001), false);
  store({}, [...XY, line(30, "Y", null)]); // the same for Y as a closed interval
  assert.equal(await made("Y", at(20) - 3000), true);
  assert.equal(await made("Y", at(20) - 3001), false);
  // X cleared, and Y set 5 s later: never more than 3 s into Y, and never more than 3 s before the end of X
  const five = 5000 / 60000;
  store({ OT3: "Y" }, [line(10, null, "X"), line(20, "X", null), line(20 + five, null, "Y")]);
  assert.equal(await made("X", at(20) + 8000), true);
  assert.equal(await made("X", at(20) + 8001), false);
  assert.equal(await made("Y", at(20) - 3000), true);
  assert.equal(await made("Y", at(20) - 3001), false);
  // a longer gap than the slack: the full 15 s on both sides
  store({ OT3: "Y" }, [line(10, null, "X"), line(20, "X", null), line(21, null, "Y")]);
  assert.equal(await made("X", at(20) + 15000), true);
  assert.equal(await made("X", at(20) + 15001), false);
  assert.equal(await made("Y", at(21) - 15000), true);
  assert.equal(await made("Y", at(21) - 15001), false);
  // the same case comes back a little later: nobody else was on the table
  store({ OT3: "X" }, [line(10, null, "X"), line(20, "X", null), line(20 + five, null, "X")]);
  for (const ms of [1, 3001, 4999, 8001]) assert.equal(await made("X", at(20) + ms), true, `between the two: ${ms}`);
  // a line that cannot be read, or another case whose other line was lost, may hide another patient right there
  store({}, [line(10, null, "X"), line(20, "X", null), "damaged"]);
  assert.equal(await made("X", at(20) + 3000), true);
  assert.equal(await made("X", at(20) + 3001), false);
  store({}, ["damaged", line(10, null, "X"), line(20, "X", null)]);
  assert.equal(await made("X", at(10) - 3000), true);
  assert.equal(await made("X", at(10) - 3001), false);
  store({}, [line(10, null, "X"), line(20, "X", null), line(40, "Y", null)]); // the start of Y was lost
  assert.equal(await made("X", at(20) + 3000), true);
  assert.equal(await made("X", at(20) + 3001), false);
  store({ OT3: "X" }, [line(5, null, "Y"), line(10, null, "X")]); // the end of Y was lost
  assert.equal(await made("X", at(10) - 3000), true);
  assert.equal(await made("X", at(10) - 3001), false);
});

test("open interval: counts for the case that is active now, from its start on", async () => {
  store({ OT3: "Y" }, [line(20, null, "Y")]);
  assert.equal(await made("Y", at(20) - 15000), true);
  assert.equal(await made("Y", at(20) - 15001), false);
  assert.equal(await made("Y", at(500)), true);
  store({}, XY);
  assert.equal(await made("Y", at(25)), false, "the history says Y, but Y is not the active case now");
});

test("two intervals of one case: the gap between them is out", async () => {
  store({ OT3: "X" }, [...XY, line(30, "Y", "X")]);
  assert.equal(await made("X", at(15)), true);
  assert.equal(await made("X", at(25)), false);
  assert.equal(await made("X", at(35)), true);
  assert.equal(await made("X", at(20), at(29)), false, "from the end of the first interval into the gap");
  assert.equal(await made("Y", at(25)), true);
  assert.equal(await made("Y", at(35)), false);
});

test("a direct switch X to Y ends X and starts Y at the same moment; an X to X line ends one interval and opens the next", async () => {
  store({ OT3: "Y" }, XY);
  assert.equal(await made("X", at(20) - 20000), true);
  assert.equal(await made("Y", at(20) - 20000), false);
  assert.equal(await made("Y", at(20) + 20000), true);
  assert.equal(await made("X", at(20) + 20000), false);
  store({ OT3: "Y" }, [line(10, null, "X"), line(15, "X", "X"), line(20, "X", "Y")]);
  for (const min of [12, 15, 18]) assert.equal(await made("X", at(min)), true, String(min));
});

test("an inconsistent history drops the interval: the next line of the OT names another old case, or the end is before the start", async () => {
  store({ OT3: "Y" }, [line(10, null, "X"), line(20, "Z", "Y")]);
  assert.equal(await made("X", at(15)), false);
  store({ OT3: "Y" }, [line(20, null, "X"), line(10, "X", "Y")]);
  assert.equal(await made("X", at(15)), false);
  assert.equal(await made("X", at(20)), false);
});

test("lines of another OT change nothing", async () => {
  store({ OT3: "Y", OT1: "X" }, [line(10, null, "X"), line(12, null, "X", "OT1"), line(14, "X", null, "OT1"), line(20, "X", "Y")]);
  assert.equal(await made("X", at(15)), true);
  assert.equal(await made("X", at(19)), true);
});

test("history missing: the active case takes a press from the last readable line of the OT on, or any time when the OT has none; another case takes nothing", async () => {
  store({ OT3: "X" }, null);
  assert.equal(await made("X", at(-10000)), true);
  assert.equal(await made("Y", at(0)), false);
  store({}, null);
  assert.equal(await made("X", at(0)), false);
  // the app stopped between the two writes: the last line of OT3 is Y's, X is active
  store({ OT3: "X" }, [line(10, null, "Y"), line(50, null, "Z", "OT1")]);
  assert.equal(await made("X", at(10) - 3000), true);
  assert.equal(await made("X", at(10) - 3001), false);
  assert.equal(await made("Y", at(30)), false, "Y is not active now and no line ended its interval");
  // X was active before, and the line of its second opening was lost: a press while Y was active stays out, a press after the last known change gets in
  store({ OT3: "X" }, [...XY, line(30, "Y", null)]);
  assert.equal(await made("X", at(15)), true);
  assert.equal(await made("X", at(25)), false, "while Y was active");
  assert.equal(await made("X", at(30) - 3001), false);
  assert.equal(await made("X", at(30) - 3000), true);
  assert.equal(await made("X", at(40)), true);
});

test("a line that cannot be read drops the interval that is open there, and only that", async () => {
  const bad = ["not json", "[1]", "null", "7", JSON.stringify({ ev: "other", ot: "OT3", at: new Date(at(15)).toISOString() }), JSON.stringify({ ev: "active-set", ot: "OT3", old: "X", new: "Y", at: "yesterday" }), JSON.stringify({ ev: "active-set", old: "X", new: "Y", at: new Date(at(15)).toISOString() })];
  for (const text of bad) {
    store({ OT3: "Y" }, [line(10, null, "X"), text, line(20, "X", "Y")]);
    assert.equal(await made("X", at(12)), false, `in the middle of an interval: ${text}`);
    assert.equal(await made("Y", at(25)), true);
    store({ OT3: "Y" }, [line(10, null, "X"), line(20, "X", null), text, line(30, null, "Y")]);
    assert.equal(await made("X", at(15)), true, `in the middle of nothing: ${text}`);
    assert.equal(await made("Y", at(35)), true);
    // the case is still active: a line that cannot be read does not lock it out, and nothing from before its last readable line gets in
    store({ OT3: "X" }, [line(10, null, "X"), text]);
    assert.equal(await made("X", at(12)), true, `after the opening line: ${text}`);
    assert.equal(await made("X", at(10) - 15001), false, `before the opening line: ${text}`);
  }
});

test("unknown press time (10 minutes wide): inside yes; straddling the end no; straddling the start yes only for the open interval; neither side no", async () => {
  store({ OT3: "Y" }, [line(100, null, "X"), line(130, "X", "Y")]);
  const wide = (caseId, fromMin) => made(caseId, at(fromMin), at(fromMin + 10));
  assert.equal(await wide("X", 110), true);
  assert.equal(await wide("X", 125), false, "straddles the end");
  assert.equal(await wide("X", 95), false, "straddles the start of a closed interval");
  assert.equal(await wide("Y", 125), true, "straddles the start of the open interval");
  assert.equal(await made("Y", at(120) - 3000, at(130) - 3000), true);
  assert.equal(await made("Y", at(120) - 3001, at(130) - 3001), false);
  assert.equal(await wide("X", 50), false, "wholly before");
  assert.equal(await wide("X", 150), false, "wholly after");
});

test("a time that is not finite is refused", async () => {
  store({ OT3: "X" }, null);
  for (const [a, b] of [[NaN, at(1)], [at(1), NaN], [-Infinity, at(1)], [at(1), Infinity]]) assert.equal(await made("X", a, b), false);
});

test("a history file that is there but cannot be read: the case on the table still takes its entries, any other case throws, no case can be set; the queue goes on", async () => {
  const root = store({ OT3: "X" }, null);
  mkdirSync(join(root, "knob-active-audit.jsonl")); // reading a directory fails with EISDIR
  assert.equal(await made("X", at(0)), true);
  assert.equal(await made("X", NaN), false);
  await assert.rejects(made("Y", at(0)), /history/);
  await assert.rejects(A.setActive("OT3", "Y"));
  assert.equal(await A.activeOf("OT3"), "X", "without its history line a change does not happen");
  rmSync(join(root, "knob-active-audit.jsonl"), { recursive: true });
  await A.setActive("OT3", "Y");
  assert.equal(await made("Y", Date.now()), true);
});

test("a setActive that fails does not block the next question", async () => {
  const root = store({ OT3: "X" }, null);
  writeFileSync(join(root, "knob-active-cases.json"), "{damaged");
  const failed = A.setActive("OT3", "Y");
  await assert.rejects(failed);
  writeFileSync(join(root, "knob-active-cases.json"), JSON.stringify({ OT3: "X" }));
  assert.equal(await made("X", at(0)), true);
});

test("the history is written first: when the case file cannot be written, the old case stays active and the history already ends it", async () => {
  store({}, null);
  await A.setActive("OT3", "X");
  const t = Date.now();
  diskFull = true;
  try { await assert.rejects(A.setActive("OT3", "Y"), /disk is full/); } finally { diskFull = false; }
  assert.equal(await A.activeOf("OT3"), "X");
  assert.equal(await made("Y", Date.now()), false, "Y never became the active case");
  assert.equal(await made("X", t), true, "made before the change that failed");
  assert.equal(await made("X", Date.now() + 60000), true, "X is still on the table, so it is not locked out");
});

test("a line that was cut short (power lost in the middle of a write) does not take the next line with it", async () => {
  const root = store({ OT3: "X" }, [line(10, null, "X")]);
  const path = join(root, "knob-active-audit.jsonl");
  writeFileSync(path, `${line(10, null, "X")}\n${line(20, "X", null).slice(0, 30)}`);
  await A.setActive("OT3", "Y");
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 3);
  assert.equal(R.changeOf(lines[1]), null);
  assert.equal(R.changeOf(lines[2]).new, "Y");
  assert.equal(await made("Y", Date.now()), true);
});

test("the clock of the server was put back: the case on the table is not locked out, and a press from well before now stays out", async () => {
  const now = Date.now();
  const soon = (now + 3600000 - T0) / 60000; // its opening line is one hour in the future
  store({ OT3: "X" }, [line(soon, null, "X")]);
  assert.equal(await made("X", now), true);
  assert.equal(await made("X", now - 14000), true);
  assert.equal(await made("X", now - 16000 - 1000), false);
  store({ OT3: "X" }, [line(soon, null, "Y")]); // the last known line is one hour in the future
  assert.equal(await made("X", now), true);
  assert.equal(await made("X", now - 2000), true);
  assert.equal(await made("X", now - 5000), false);
});

test("the clock of the server was put back between two cases: the new case takes its presses from its start on", async () => {
  // Y from minute 100 to minute 200, then the clock goes back two hours, then X is set at minute 81
  store({ OT3: "X" }, [line(100, null, "Y"), line(200, "Y", null), line(81, null, "X")]);
  const real = Date.now;
  Date.now = () => at(85);
  try {
    assert.equal(await made("X", at(85)), true);
    assert.equal(await made("X", at(81) - 3000), true);
    assert.equal(await made("X", at(81) - 3001), false);
  } finally { Date.now = real; }
});

test("whatever the history says, a press of just now for the case on the table is taken, and a press for a case that was never active is not", () => {
  let seed = 20261225;
  const random = (n) => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return (((x ^ (x >>> 14)) >>> 0) % n); };
  const names = [null, "X", "Y", "Z"];
  const now = at(1000);
  for (let run = 0; run < 50000; run++) {
    const steps = Array.from({ length: random(7) }, () => {
      const kind = random(10);
      const near = [0, 1, 2999, 3000, 3001, 14999, 15000, 15001, 60000, 7200000][random(10)] * (random(2) ? 1 : -1);
      return kind === 0 ? null : { ot: "OT3", old: names[random(4)], new: names[random(4)], at: now + near };
    });
    assert.equal(R.wasActive(steps, "X", true, now, now, now), true, JSON.stringify(steps));
    assert.equal(R.wasActive(steps, "W", false, now, now, now), false);
  }
});

test("a setActive in progress: the question waits for both of its writes", async () => {
  store({}, null);
  await A.setActive("OT3", "X");
  const change = A.setActive("OT3", "Y");
  const late = made("X", Date.now() + 3600000); // asked before the change is on disk
  await change;
  assert.equal(await late, false);
});

test("a question that fails does not block the next question or the next setActive", async () => {
  const root = store({ OT3: "Y" }, null);
  const path = join(root, "knob-active-audit.jsonl");
  mkdirSync(path);
  await assert.rejects(made("X", at(15)), /could not be read/);
  assert.equal(await made("Y", at(15)), true);
  await assert.rejects(made("X", at(15)), /could not be read/);
  rmSync(path, { recursive: true });
  await A.setActive("OT3", "Z"); // straight after a failed question
  assert.equal(await A.activeOf("OT3"), "Z");
});

test("an interval whose end is before its start is dropped, also when the two are close enough for the slack to cover a press", async () => {
  // no other case and nothing active: the two bounds are 15 s wide each, so without the check a press between them would count
  store({}, [line(20, null, "X"), line(20 - 10 / 60, "X", null)]);
  assert.equal(await made("X", at(20) - 10000), false);
});

test("no store dir: the history is kept in memory", async () => {
  delete process.env.ORBOX_NOTE_STORE_DIR;
  const real = Date.now, RealDate = globalThis.Date, log = console.log;
  let now = at(0);
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } };
  console.log = () => undefined;
  try {
    await A.setActive("OT3", "X");
    now = at(10);
    await A.setActive("OT3", "Y");
  } finally { globalThis.Date = RealDate; Date.now = real; console.log = log; }
  assert.equal(await made("X", at(5)), true);
  assert.equal(await made("X", at(11)), false);
  assert.equal(await made("Y", at(11)), true);
  assert.equal(await made("Y", at(5)), false);
});
