// madeWhileActive (active.ts): was the case active for the OT when the knob was pressed? Run: node --test src/lib/knob/active.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const A = await jiti.import(`${process.cwd()}/src/lib/knob/active.ts`);

const T0 = Date.parse("2026-12-25T06:00:00.000Z");
const at = (min) => T0 + min * 60000;
const SLACK = A.MADE_SLACK_MS;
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

test("closed interval: before, inside, after, and both slack edges (15000 ms in, 15001 ms out)", async () => {
  store({ OT3: "Y" }, XY);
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

test("open interval: counts for the case that is active now, from its start on", async () => {
  store({ OT3: "Y" }, XY);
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
  assert.equal(await made("X", at(10) - 15000), true);
  assert.equal(await made("X", at(10) - 15001), false);
  assert.equal(await made("Y", at(30)), false, "Y is not active now and no line ended its interval");
  // X was active before, and the line of its second opening was lost: a press while Y was active stays out, a press after the last known change gets in
  store({ OT3: "X" }, [...XY, line(30, "Y", null)]);
  assert.equal(await made("X", at(15)), true);
  assert.equal(await made("X", at(25)), false, "while Y was active");
  assert.equal(await made("X", at(30) - 15001), false);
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
  assert.equal(await made("Y", at(120) - 15000, at(130) - 15000), true);
  assert.equal(await made("Y", at(120) - 15001, at(130) - 15001), false);
  assert.equal(await wide("X", 50), false, "wholly before");
  assert.equal(await wide("X", 150), false, "wholly after");
});

test("a time that is not finite is refused", async () => {
  store({ OT3: "X" }, null);
  for (const [a, b] of [[NaN, at(1)], [at(1), NaN], [-Infinity, at(1)], [at(1), Infinity]]) assert.equal(await made("X", a, b), false);
});

test("a history file that is there but cannot be read throws; the queue goes on", async () => {
  const root = store({ OT3: "X" }, null);
  mkdirSync(join(root, "knob-active-audit.jsonl")); // reading a directory fails with EISDIR
  await assert.rejects(made("X", at(0)), /history/);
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

test("a setActive in progress: the question waits for both of its writes", async () => {
  store({}, null);
  await A.setActive("OT3", "X");
  const change = A.setActive("OT3", "Y");
  const late = made("X", Date.now() + 3600000); // asked before the change is on disk
  await change;
  assert.equal(await late, false);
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
