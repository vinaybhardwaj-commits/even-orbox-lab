// An entry that reaches the gateway after its case closed (SPEC knob-late): the gateway passes it to the app with the moment of the press, and the app decides.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createGateway, type Gateway } from "../src/gateway.js";
import { startFakeApp, type FakeApp } from "./fake-app.js";
import { body, CASES, DEVICE, Device, login, OT, plainConfig, sleep, startGateway, TOKEN } from "./helpers.js";

/** The time the person stated for the event. */
const T = Date.parse("2026-11-25T10:15:00+05:30");
const t0 = "2026-11-25T10:15:00+05:30";
const MIN = 60000;
const SIGNED_LINE = "The record is signed, so nothing was stored.";

let app: FakeApp;
let gateway: Gateway;
let port: number;
let logs: Record<string, unknown>[];
let config: ReturnType<typeof plainConfig>;
const devices: Device[] = [];

beforeEach(async () => {
  app = await startFakeApp(CASES);
  app.setActive(OT, "case-a", T - 60 * MIN);
  logs = [];
  config = plainConfig(app.url);
  ({ gateway, port } = await startGateway(config, logs));
});
afterEach(async () => {
  for (const d of devices.splice(0)) d.close();
  await gateway.stop();
  await app.close();
});

/** A connected knob that has had its first menu (or no_case), so the gateway knows what it was told. */
async function dev(name = DEVICE, token = TOKEN): Promise<Device> {
  const d = await login(port, name, token);
  devices.push(d);
  await d.next((f) => f.type === "menu" || f.type === "no_case");
  return d;
}
/** The OT moves on to the next case, `after` ms after the stated time. */
const close = (after: number) => app.setActive(OT, "case-b", T + after);
const entry = (seq: number, extra: Record<string, unknown> = {}) => ({ type: "entry", seq, caseId: "case-a", t: t0, body: body(), ...extra });
const ent = (d: Device, seq: number, extra: Record<string, unknown> = {}) => d.request(entry(seq, extra), "ack");
const refusal = (ack: Record<string, unknown>) => ({ ok: ack.ok, error: ack.error, retry: ack.retry });
const adds = () => app.posts.filter((p) => p.action === "add");
const stored = (seq: number) => app.entries("case-a").filter((e) => e.from === `knob:${DEVICE}:${seq}`);
const logged = (seq: number) => logs.filter((l) => l.ev === "entry" && l.seq === seq && l.ok === true && !l.dup);
const pairBody = { entries: [{ group: "drug", entry: "reversal", name: "A", dose: 2.5, unit: "mg" }, { group: "drug", entry: "anticholinergic", name: "B", dose: 0.4, unit: "mg" }] };

describe("late entries: the app decides", () => {
  it("a late entry of a closed unsigned case is stored in its own case, with `made` on the request and not on the record", async () => {
    close(20 * MIN);
    const d = await dev();
    const ack = await ent(d, 1, { off: 5 });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    assert.equal(stored(1).length, 1);
    assert.equal(app.entries("case-b").length, 0);
    assert.equal(adds()[0]!.made, new Date(T + 5 * MIN).toISOString()); // "+05:30" in, UTC out
    assert.equal(adds()[0]!.made, "2026-11-25T04:50:00.000Z");
    assert.equal(adds()[0]!.ot, OT);
    assert.ok(!("made" in stored(1)[0]!) && !("off" in stored(1)[0]!));
    assert.ok(!("off" in adds()[0]!));
    assert.equal(stored(1)[0]!.t, t0);
  });

  it("`off` 0 and 60 are taken, and 0 sends `made` equal to t", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1, { off: 0 })).ok, true);
    assert.equal((await ent(d, 2, { off: 60 })).ok, true);
    assert.deepEqual(adds().map((p) => p.made), [new Date(T).toISOString(), new Date(T + 60 * MIN).toISOString()]);
  });

  it("an entry made after the close is refused with no retry, also after that case is active again", async () => {
    close(2 * MIN);
    const d = await dev();
    const gone = { ok: false, error: "case_closed", retry: undefined };
    assert.deepEqual(refusal(await ent(d, 1, { off: 5 })), gone); // t is before the close, the press is not
    app.setActive(OT, "case-a", T + 30 * MIN);
    assert.deepEqual(refusal(await ent(d, 1, { off: 5 })), gone);
    assert.equal(app.entries("case-a").length, 0);
    assert.equal(app.entries("case-b").length, 0);
    assert.ok(logs.some((l) => l.ev === "entry" && l.seq === 1 && l.ok === false && l.closed === true && l.status === 409));
  });

  it("older knob software (no `off`): no `made` is sent, and the app takes it only when the press cannot have been after the close", async () => {
    close(12 * MIN);
    const d = await dev();
    assert.equal((await ent(d, 1)).ok, true); // t + 10 minutes is inside
    assert.ok(!("made" in adds()[0]!));
    assert.equal((await ent(d, 2, { t: new Date(T + 3 * MIN).toISOString() })).error, "case_closed"); // t + 10 minutes is not
    assert.equal(app.entries("case-a").length, 1);
  });

  it("a signed record: with `off` the error is record_signed, without `off` it is a sentence; neither is retried or written", async () => {
    app.sign("case-a");
    const d = await dev();
    assert.deepEqual(refusal(await ent(d, 1, { off: 0 })), { ok: false, error: "record_signed", retry: undefined });
    assert.deepEqual(refusal(await ent(d, 2)), { ok: false, error: SIGNED_LINE, retry: undefined });
    close(20 * MIN); // a signed record of a closed case answers the same
    assert.deepEqual(refusal(await ent(d, 3, { off: 2 })), { ok: false, error: "record_signed", retry: undefined });
    assert.deepEqual(refusal(await ent(d, 4)), { ok: false, error: SIGNED_LINE, retry: undefined });
    assert.equal(app.entries("case-a").length, 0);
    assert.ok(logs.some((l) => l.ev === "entry" && l.seq === 2 && l.signed === true));
    app.sign("case-a", false); // reopened: the entry the knob kept is stored
    assert.equal((await ent(d, 1, { off: 0 })).ok, true);
    assert.equal(stored(1).length, 1);
  });

  it("a bad `off` is not an entry and writes nothing", async () => {
    const d = await dev();
    for (const [i, off] of [-1, 61, 1.5, "5", null, true, [], {}].entries()) {
      assert.deepEqual(refusal(await ent(d, i + 1, { off })), { ok: false, error: "That is not an entry.", retry: undefined }, JSON.stringify(off));
    }
    assert.equal(app.posts.length, 0);
    assert.equal(app.entries("case-a").length, 0);
  });

  it("a time whose press is past the last possible date is refused, not thrown", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1, { t: "+275760-09-13T00:00:00.000Z", off: 60 })).error, "The entry has no time.");
    assert.equal(app.posts.length, 0);
  });

  it("a late pair is stored whole in its own case, with and without `off`", async () => {
    close(20 * MIN);
    const d = await dev();
    for (const [seq, extra] of [[1, { off: 10 }], [2, {}]] as const) {
      const ack = await ent(d, seq, { body: pairBody, ...extra });
      assert.equal(ack.ok, true, JSON.stringify(ack));
      assert.equal((ack.ids as string[]).length, 2);
      assert.equal(stored(seq).length, 2);
    }
    assert.equal(adds()[0]!.made, new Date(T + 10 * MIN).toISOString());
    assert.equal(app.entries("case-b").length, 0);
  });

  it("a resend of a late entry is a duplicate, with or without `off` on either send", async () => {
    close(20 * MIN);
    const d = await dev();
    for (const [seq, first, second] of [[1, { off: 5 }, {}], [2, {}, { off: 5 }], [3, { off: 5 }, { off: 10 }], [4, { off: 2 }, { off: 2 }]] as const) {
      const a = await ent(d, seq, first);
      const b = await ent(d, seq, second);
      assert.deepEqual({ ok: b.ok, dup: b.dup, ids: b.ids, error: b.error }, { ok: true, dup: true, ids: a.ids, error: undefined }, `seq ${seq}`);
      assert.equal(stored(seq).length, 1);
    }
    assert.equal(adds().length, 4);
  });

  it("the app down during a late entry gives retry, and then the entry is stored once", async () => {
    close(20 * MIN);
    const d = await dev();
    app.setDown(true);
    const failed = await ent(d, 1, { off: 5 });
    assert.deepEqual({ ok: failed.ok, retry: failed.retry }, { ok: false, retry: true });
    app.setDown(false);
    assert.equal((await ent(d, 1, { off: 5 })).ok, true);
    assert.equal((await ent(d, 1, { off: 5 })).dup, true);
    assert.equal(stored(1).length, 1);
  });

  it("an app that answers 500 gives retry, and then the entry is stored once", async () => {
    close(20 * MIN);
    const d = await dev();
    app.setAddRefusal("The record could not be saved just now. Please try again.", 500);
    const failed = await ent(d, 1, { off: 5 });
    assert.deepEqual({ ok: failed.ok, retry: failed.retry }, { ok: false, retry: true });
    assert.equal(app.entries("case-a").length, 0);
    app.setAddRefusal(null);
    assert.equal((await ent(d, 1, { off: 5 })).ok, true);
    assert.equal(stored(1).length, 1);
  });

  /** Sends an entry the app will store and never answer, and runs `meanwhile` once it is stored (before the gateway gives up). */
  async function lost(meanwhile: () => void): Promise<{ d: Device; ack: Record<string, unknown> }> {
    await gateway.stop();
    ({ gateway, port } = await startGateway(config, logs, 500));
    const d = await dev();
    app.setAddMode("hang");
    d.send(entry(1, { off: 0 }));
    for (let i = 0; i < 100 && !stored(1).length; i++) await sleep(5);
    assert.equal(stored(1).length, 1);
    meanwhile();
    const ack = await d.next((f) => f.type === "ack");
    app.setAddMode("none");
    return { d, ack };
  }

  it("the app stores but its answer is lost, and the case closes in between: the entry is found by its `from`", async () => {
    const { d, ack } = await lost(() => close(20 * MIN));
    assert.deepEqual({ ok: ack.ok, retry: ack.retry, n: (ack.ids as string[] | undefined)?.length }, { ok: true, retry: undefined, n: 1 });
    assert.equal((await ent(d, 1, { off: 0 })).dup, true);
    assert.equal(stored(1).length, 1);
    assert.equal(adds().length, 1);
  });

  it("the answer is lost and the record cannot be read either: retry, and the resend after the close is a duplicate", async () => {
    const { d, ack } = await lost(() => app.setDown(true));
    assert.deepEqual({ ok: ack.ok, retry: ack.retry }, { ok: false, retry: true });
    app.setDown(false);
    app.setActive(OT, "case-b", T + MIN);
    app.sign("case-a"); // even signed by now: it is on the record already
    const again = await ent(d, 1, { off: 0 });
    assert.deepEqual({ ok: again.ok, dup: again.dup }, { ok: true, dup: true });
    assert.equal(stored(1).length, 1);
    assert.equal(adds().length, 1);
  });

  it("a refusal because an earlier, slow send of the same entry was stored in the meantime is a yes, also when the record was signed since", async () => {
    const d = await dev();
    for (const [seq, signed] of [[1, false], [2, true]] as const) {
      app.setAddMode("stored-by-another-send", signed);
      const ack = await ent(d, seq, { off: 0 });
      app.setAddMode("none");
      assert.deepEqual({ ok: ack.ok, error: ack.error, ids: ack.ids }, { ok: true, error: undefined, ids: stored(seq).map((e) => e.id) }, `signed: ${signed}`);
      assert.equal(stored(seq).length, 1);
    }
    // a refusal with nothing on the record stays a refusal
    assert.deepEqual(refusal(await ent(d, 3, { off: 0 })), { ok: false, error: "record_signed", retry: undefined });
    assert.equal(stored(3).length, 0);
  });

  it("a refusal, and the record cannot be read to check it: retry, never a wrong no", async () => {
    const d = await dev();
    app.setAddMode("stored-by-another-send");
    app.setUnreadableAfterAdd(true);
    const ack = await ent(d, 1, { off: 0 });
    assert.deepEqual({ ok: ack.ok, retry: ack.retry }, { ok: false, retry: true });
    app.setAddMode("none");
    app.setUnreadableAfterAdd(false);
    const again = await ent(d, 1, { off: 0 });
    assert.deepEqual({ ok: again.ok, dup: again.dup }, { ok: true, dup: true });
    assert.equal(stored(1).length, 1);
  });

  it("a pair is stored once, its resend is a duplicate, and the same drug twice in one press is refused", async () => {
    const d = await dev();
    const pair = { entries: [{ group: "drug", entry: "reversal", name: "neostigmine", dose: 2.5, unit: "mg" }, { group: "drug", entry: "reversal", name: "glycopyrrolate", dose: 0.4, unit: "mg" }] };
    assert.equal((await ent(d, 1, { off: 0, body: pair })).ok, true);
    assert.equal(stored(1).length, 2);
    assert.equal((await ent(d, 1, { off: 0, body: pair })).dup, true);
    assert.equal(stored(1).length, 2);
    const twice = { entries: [pair.entries[0], { ...pair.entries[0], dose: 5 }] };
    assert.deepEqual(refusal(await ent(d, 2, { off: 0, body: twice })), { ok: false, error: "That knob entry is already in the record.", retry: undefined });
    assert.equal(stored(2).length, 0);
  });

  it("half of a pair on the record is another entry: the pair is refused and nothing is written", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1, { off: 0, body: { entry: pairBody.entries[0] } })).ok, true);
    d.close();
    await gateway.stop();
    config.stateDir = plainConfig(app.url).stateDir; // the state is lost: only the record knows the number
    ({ gateway, port } = await startGateway(config, logs));
    const again = await dev();
    const posts = adds().length;
    assert.deepEqual(refusal(await ent(again, 1, { off: 0, body: pairBody })), { ok: false, error: "That entry number was already used for a different entry.", retry: undefined });
    assert.equal(adds().length, posts);
    assert.equal(stored(1).length, 1);
  });

  it("after a 409, another entry under the same number on the record is not taken for this one", async () => {
    const d = await dev();
    app.setAddMode("number-taken");
    assert.deepEqual(refusal(await ent(d, 1, { off: 0 })), { ok: false, error: "That entry number was already used for a different entry.", retry: undefined });
    assert.equal(adds().length, 1);
    assert.equal(stored(1).length, 1);
    assert.equal(stored(1)[0]!.name, "another drug");
  });

  /** A gateway whose clock the test moves, with one stored entry (seq 1) of case-a; `gone` moves past the 10 s of the knob's own last entry and closes the case. */
  async function storedOne(extra: Record<string, unknown> = {}) {
    let clock = Date.parse("2026-12-25T10:00:00Z");
    await gateway.stop();
    gateway = createGateway(config, { log: (line) => logs.push(line), activePollMs: 100000, now: () => new Date(clock) });
    ({ port } = await gateway.start());
    const d = await dev();
    const ack = await ent(d, 1, { off: 0, ...extra });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    const gone = () => { clock += 10001; close(20 * MIN); };
    const undo = async () => { const r = await d.request({ type: "undo", seq: 1 }, "undone"); return { ok: r.ok, error: r.error, retry: r.retry }; };
    return { ids: ack.ids as string[], gone, undo };
  }
  const voidPosts = () => app.posts.filter((p) => p.action === "void").length;
  const done = { ok: true, error: undefined, retry: undefined };

  it("a cancel that comes again after its answer was lost is ok in a closed case, and writes nothing", async () => {
    const k = await storedOne();
    assert.deepEqual(await k.undo(), done);
    k.gone();
    assert.deepEqual(await k.undo(), done);
    assert.equal(voidPosts(), 1);
    assert.ok(logs.some((l) => l.ev === "undo" && l.ok === true && l.already === true));
    app.sign("case-a");
    assert.deepEqual(await k.undo(), done);
    assert.equal(voidPosts(), 1);
  });

  it("an entry that still stands in a closed case is not cancelled", async () => {
    const k = await storedOne();
    k.gone();
    assert.deepEqual(await k.undo(), { ok: false, error: "case_closed", retry: undefined });
    assert.equal(voidPosts(), 0);
    assert.equal(app.entries("case-a").length, 1);
  });

  it("when the record cannot be read the cancel is to be sent again", async () => {
    app.setUnreadableAfterAdd(true);
    const k = await storedOne();
    k.gone();
    const r = await k.undo();
    assert.deepEqual([r.ok, r.retry], [false, true]);
    assert.equal(voidPosts(), 0);
  });

  it("half a pair cancelled on the page, the case closed: the other half stands, so the cancel is refused", async () => {
    const k = await storedOne({ body: pairBody });
    app.voidDirect("case-a", k.ids[0]!);
    k.gone();
    assert.deepEqual(await k.undo(), { ok: false, error: "case_closed", retry: undefined });
    assert.equal(voidPosts(), 0);
    assert.equal(app.entries("case-a").filter((e) => e.voids).length, 1);
  });

  it("a record that does not show the entry: ok while the case is open (started over), not when it is closed (an empty store proves nothing)", async () => {
    const k = await storedOne();
    app.wipe("case-a");
    assert.deepEqual(await k.undo(), done);
    k.gone();
    assert.deepEqual(await k.undo(), { ok: false, error: "case_closed", retry: undefined });
    assert.equal(voidPosts(), 0);
  });

  /** The record was started over and holds the entry of the knob again, under another id than the gateway remembers. */
  async function storedAgain() {
    const k = await storedOne();
    app.wipe("case-a");
    const r = await fetch(`${app.url}/api/anaes-record`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: "case-a", action: "add", by: `Knob ${DEVICE}`, ot: OT, made: t0, entry: { t: t0, ...body().entry, from: `knob:${DEVICE}:1` } }) });
    assert.equal(r.status, 200);
    assert.notEqual(stored(1)[0]!.id, k.ids[0]);
    return k;
  }
  it("stored again under another id, the case closed: it stands, so the cancel is refused", async () => {
    const k = await storedAgain();
    k.gone();
    assert.deepEqual(await k.undo(), { ok: false, error: "case_closed", retry: undefined });
    assert.equal(voidPosts(), 0);
  });
  it("stored again under another id, the case open: the cancel takes the one that stands", async () => {
    const k = await storedAgain();
    const id = stored(1)[0]!.id;
    assert.deepEqual(await k.undo(), done);
    assert.deepEqual(app.entries("case-a").flatMap((e) => (e.voids ? [e.voids] : [])), [id]);
  });

  it("the route of a drug is passed on", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1, { off: 0, body: { entry: { group: "drug", entry: "opioid", name: "Fentanyl", dose: 50, unit: "mcg", route: "iv", mode: "bolus" } } })).ok, true);
    assert.equal(stored(1)[0]!.route, "iv");
  });

  it("a cancel on a signed record is refused without the name of the signer", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1, { off: 0 })).ok, true);
    app.sign("case-a");
    const answer = await d.request({ type: "undo", seq: 1 }, "undone");
    assert.deepEqual({ ok: answer.ok, error: answer.error, retry: answer.retry }, { ok: false, error: "The record is signed, so nothing was cancelled.", retry: undefined });
    assert.equal(app.entries("case-a").filter((e) => e.voids).length, 0);
  });

  it("a late entry can be undone within 10 s of its store, and not after", async () => {
    let clock = Date.parse("2026-12-25T10:00:00Z");
    await gateway.stop();
    gateway = createGateway(config, { log: (line) => logs.push(line), activePollMs: 100000, now: () => new Date(clock) });
    ({ port } = await gateway.start());
    close(20 * MIN);
    const d = await dev();
    assert.equal((await ent(d, 1, { off: 0 })).ok, true);
    clock += 10000;
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).ok, true);
    assert.equal((await ent(d, 2, { off: 0 })).ok, true);
    clock += 10001;
    const late = await d.request({ type: "undo", seq: 2 }, "undone");
    assert.deepEqual({ ok: late.ok, error: late.error }, { ok: false, error: "case_closed" });
    assert.equal(app.entries("case-a").filter((e) => e.voids).length, 1);
  });

  it("a knob with no OT never reaches the app, with `off` too", async () => {
    config.devices["no-ot"] = { tokenHash: config.devices[DEVICE]!.tokenHash, ot: null };
    await gateway.stop();
    ({ gateway, port } = await startGateway(config, logs));
    const d = await dev("no-ot");
    assert.deepEqual(refusal(await ent(d, 1, { off: 0 })), { ok: false, error: "case_closed", retry: undefined });
    assert.equal(app.posts.length, 0);
  });
});

describe("late entries: the log", () => {
  it("a normal entry has no `late`; one for a case the knob was told to leave has `late: true`", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1, { off: 0 })).ok, true);
    close(20 * MIN);
    await d.next((f) => f.type === "menu"); // the follower told the knob about case-b
    assert.equal((await ent(d, 2, { off: 0 })).ok, true);
    assert.equal(logged(1).length, 1);
    assert.ok(!("late" in logged(1)[0]!));
    assert.equal(logged(2)[0]!.late, true);
  });

  it("an entry stored after the knob was told no_case has `late: true`", async () => {
    app.setActive(OT, null, T + 20 * MIN);
    const d = await dev();
    assert.equal((await ent(d, 1, { off: 0 })).ok, true);
    assert.equal(logged(1)[0]!.late, true);
  });
});
