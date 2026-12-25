// One run against a real test server of this branch. Skipped unless KNOB_GW_APP_URL (and KNOB_GW_CASE) are set.
// Start the app on its own port with its own store: ORBOX_NOTE_STORE_DIR=/tmp/knob-b-store next dev -p 43142
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAppClient } from "../src/app-client.js";
import { DEVICE, login, OT, plainConfig, startGateway } from "./helpers.js";

const url = process.env.KNOB_GW_APP_URL;
const caseId = process.env.KNOB_GW_CASE ?? "sim-lap-chole";

describe("integration against the app", { skip: url ? false : "NOT RUN: set KNOB_GW_APP_URL to a test app (README, Tests)" }, () => {
  it("add, pair, duplicate, undo, replay-after-undo, wrong case and the allow-list on the real record route", async () => {
    const app = createAppClient(url!);
    // the OR Box sets the active case of the knob's OT on the real app (a test server)
    const set = await fetch(`${url}/api/anaes-record/active`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ot: OT, caseId }) });
    assert.equal(set.status, 200);
    const { gateway, port } = await startGateway(plainConfig(url!));
    const d = await login(port);
    const run = Date.now() % 1_000_000_000; // a fresh seq range each run, so reruns on the same store do not collide
    const t = new Date().toISOString();
    try {
      const single = await d.request({ type: "entry", seq: run, caseId, t, body: { entry: { group: "drug", entry: "opioid", name: "Test drug", dose: 50, unit: "mcg", mode: "bolus" } } }, "ack");
      assert.equal(single.ok, true, JSON.stringify(single));
      assert.equal((single.ids as string[]).length, 1);
      const pair = await d.request({ type: "entry", seq: run + 1, caseId, t, body: { entries: [{ group: "drug", entry: "reversal", name: "Drug A", dose: 2.5, unit: "mg", mode: "bolus" }, { group: "drug", entry: "anticholinergic", name: "Drug B", dose: 0.5, unit: "mg", mode: "bolus" }] } }, "ack");
      assert.equal(pair.ok, true, JSON.stringify(pair));
      assert.equal((pair.ids as string[]).length, 2);

      let record = await app.record(caseId);
      const mine = (seq: number) => record.entries.filter((e) => e.from === `knob:${DEVICE}:${seq}` && !e.voids);
      assert.deepEqual(mine(run).map((e) => e.id), single.ids);
      assert.deepEqual(mine(run + 1).map((e) => e.id), pair.ids);
      assert.ok(mine(run).every((e) => e.t === t));
      assert.equal((mine(run)[0] as unknown as { by: string }).by, `Knob ${DEVICE}`);

      const before = record.entries.length;
      const dup = await d.request({ type: "entry", seq: run, caseId, t, body: { entry: { group: "drug", entry: "opioid", name: "Test drug", dose: 50, unit: "mcg", mode: "bolus" } } }, "ack");
      assert.equal(dup.dup, true);
      assert.deepEqual(dup.ids, single.ids);
      assert.equal((await app.record(caseId)).entries.length, before);

      assert.equal((await d.request({ type: "undo", seq: run + 1 }, "undone")).ok, true);
      record = await app.record(caseId);
      assert.equal(record.entries.filter((e) => e.voids && (pair.ids as string[]).includes(e.voids)).length, 2);
      assert.equal((await d.request({ type: "undo", seq: run + 1 }, "undone")).ok, true, "already cancelled is ok");
      assert.equal((await app.record(caseId)).entries.length, record.entries.length, "no second cancel");
      const replay = await d.request({ type: "entry", seq: run + 1, caseId, t, body: { entries: [{ group: "drug", entry: "reversal", name: "Drug A", dose: 2.5, unit: "mg", mode: "bolus" }, { group: "drug", entry: "anticholinergic", name: "Drug B", dose: 0.5, unit: "mg", mode: "bolus" }] } }, "ack");
      assert.equal(replay.dup, true, "a cancelled entry still counts for the duplicate check");
      assert.equal((await app.record(caseId)).entries.length, record.entries.length);

      const wrong = await d.request({ type: "entry", seq: run + 2, caseId: "no-such-case", t, body: { entry: { group: "note", entry: "note", text: "x" } } }, "ack");
      assert.deepEqual({ ok: wrong.ok, error: wrong.error }, { ok: false, error: "That case is not known." });
      const refused = await d.request({ type: "entry", seq: run + 3, caseId, t, body: { action: "sign", name: "x" } }, "ack");
      assert.equal(refused.ok, false);
      const vocab = await d.request({ type: "entry", seq: run + 4, caseId, t, body: { entry: { group: "drug", entry: "not_a_real_entry", name: "x", dose: 1, unit: "mg" } } }, "ack");
      assert.deepEqual({ ok: vocab.ok, error: vocab.error }, { ok: false, error: "That entry is not in the list for its kind." });
      assert.equal((await app.record(caseId)).entries.length, record.entries.length);

      // cleanup of this run's standing entry, so reruns leave the record as it was (cancelled entries remain, as the app keeps them)
      assert.equal((await d.request({ type: "undo", seq: run }, "undone")).ok, true);
    } finally { d.close(); await gateway.stop(); }
  });
});
