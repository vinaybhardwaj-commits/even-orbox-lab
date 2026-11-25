import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { lineOf } from "../src/gateway.js";
import { startFakeApp, type FakeApp } from "./fake-app.js";
import { body, CASES, DEVICE, Device, login, plainConfig, sleep, startGateway, TOKEN } from "./helpers.js";
import type { Gateway } from "../src/gateway.js";

let app: FakeApp;
let gateway: Gateway;
let port: number;
let logs: Record<string, unknown>[];
let config: ReturnType<typeof plainConfig>;
const devices: Device[] = [];
const dev = async (...args: Parameters<typeof login> extends [number, ...infer R] ? R : never) => { const d = await login(port, ...args); devices.push(d); return d; };

beforeEach(async () => {
  app = await startFakeApp(CASES);
  logs = [];
  config = plainConfig(app.url);
  ({ gateway, port } = await startGateway(config, logs));
});
afterEach(async () => {
  for (const d of devices.splice(0)) d.close();
  await gateway.stop();
  await app.close();
});

const t0 = "2026-11-25T10:15:00+05:30";
const ent = (d: Device, seq: number, extra: Record<string, unknown> = {}) => d.request({ type: "entry", seq, caseId: "case-a", t: t0, body: body(), ...extra }, "ack");

describe("add, pair, duplicates, undo", () => {
  it("welcome carries the server time as ISO", async () => {
    const d = await Device.connect(`ws://127.0.0.1:${port}`);
    devices.push(d);
    d.send({ type: "hello", device: DEVICE, token: TOKEN, fw: "x" });
    const w = await d.next((f) => f.type === "welcome");
    assert.equal(new Date(w.now as string).toISOString(), w.now);
  });

  it("add writes one entry with t, from, by and acks the ids and a line", async () => {
    const d = await dev();
    const ack = await ent(d, 1);
    assert.equal(ack.ok, true);
    assert.equal(ack.seq, 1);
    assert.equal((ack.ids as string[]).length, 1);
    assert.equal(ack.line, "Test drug 50 mcg");
    assert.equal(ack.dup, undefined);
    const stored = app.entries("case-a");
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.t, t0);
    assert.equal(stored[0]!.from, `knob:${DEVICE}:1`);
    assert.equal(stored[0]!.by, `Knob ${DEVICE}`);
    assert.equal(stored[0]!.id, (ack.ids as string[])[0]);
    assert.deepEqual(app.posts.map((p) => p.action), ["add"]);
    assert.ok("entry" in app.posts[0]! && !("entries" in app.posts[0]!));
  });

  it("a pair writes both entries with the same t and from, in order", async () => {
    const d = await dev();
    const pair = { entries: [{ group: "drug", entry: "reversal", name: "A", dose: 2.5, unit: "mg" }, { group: "drug", entry: "anticholinergic", name: "B", dose: 0.4, unit: "mg" }] };
    const ack = await d.request({ type: "entry", seq: 2, caseId: "case-a", t: t0, body: pair }, "ack");
    assert.equal(ack.ok, true);
    assert.equal((ack.ids as string[]).length, 2);
    assert.equal(ack.line, "A 2.5 mg + B 0.4 mg");
    const stored = app.entries("case-a");
    assert.deepEqual(stored.map((e) => e.name), ["A", "B"]);
    assert.ok(stored.every((e) => e.t === t0 && e.from === `knob:${DEVICE}:2`));
    assert.ok("entries" in app.posts[0]!);
  });

  it("the device cannot choose t, from or by through the body", async () => {
    const d = await dev();
    const sneaky = { entry: { ...body().entry, from: "setup:antibiotic:0", by: "Someone", t: "2020-01-01T00:00:00Z", id: "x" } };
    const ack = await d.request({ type: "entry", seq: 3, caseId: "case-a", t: t0, body: sneaky }, "ack");
    assert.equal(ack.ok, true);
    const e = app.entries("case-a")[0]!;
    assert.equal(e.from, `knob:${DEVICE}:3`);
    assert.equal(e.by, `Knob ${DEVICE}`);
    assert.equal(e.t, t0);
  });

  it("the same seq twice writes once and the second ack says dup", async () => {
    const d = await dev();
    const a = await ent(d, 5);
    const b = await ent(d, 5);
    assert.equal(b.ok, true);
    assert.equal(b.dup, true);
    assert.deepEqual(b.ids, a.ids);
    assert.equal(app.entries("case-a").length, 1);
    assert.equal(app.posts.length, 1);
  });

  it("a duplicate after a gateway restart is still caught (with the state kept, and with it lost)", async () => {
    const d = await dev();
    const a = await ent(d, 6);
    d.close();
    await gateway.stop();
    for (const fresh of [false, true]) {
      const next = fresh ? plainConfig(app.url) : config; // fresh: a new, empty state directory
      const started = await startGateway(next);
      gateway = started.gateway; port = started.port;
      const d2 = await dev();
      const again = await ent(d2, 6);
      assert.equal(again.dup, true);
      assert.deepEqual(again.ids, a.ids);
      assert.equal(app.entries("case-a").length, 1);
      d2.close();
      await gateway.stop();
    }
    ({ gateway, port } = await startGateway(config));
  });

  it("undo cancels the ids kept for that seq, also after a restart", async () => {
    const d = await dev();
    const a = await ent(d, 7);
    d.close();
    await gateway.stop();
    ({ gateway, port } = await startGateway(config));
    const d2 = await dev();
    const done = await d2.request({ type: "undo", seq: 7 }, "undone");
    assert.deepEqual({ ok: done.ok, seq: done.seq }, { ok: true, seq: 7 });
    const voids = app.entries("case-a").filter((e) => e.voids);
    assert.deepEqual(voids.map((e) => e.voids), a.ids);
    assert.equal(voids[0]!.by, `Knob ${DEVICE}`);
  });

  it("undo of a pair cancels both", async () => {
    const d = await dev();
    const pair = { entries: [{ group: "drug", entry: "reversal", name: "A", dose: 1, unit: "mg" }, { group: "drug", entry: "anticholinergic", name: "B", dose: 1, unit: "mg" }] };
    await d.request({ type: "entry", seq: 8, caseId: "case-a", t: t0, body: pair }, "ack");
    const done = await d.request({ type: "undo", seq: 8 }, "undone");
    assert.equal(done.ok, true);
    assert.equal(app.entries("case-a").filter((e) => e.voids).length, 2);
  });

  it("undo of an already-cancelled entry is ok and writes nothing more", async () => {
    const d = await dev();
    await ent(d, 9);
    assert.equal((await d.request({ type: "undo", seq: 9 }, "undone")).ok, true);
    const before = app.posts.length;
    const second = await d.request({ type: "undo", seq: 9 }, "undone");
    assert.deepEqual({ ok: second.ok, error: second.error }, { ok: true, error: undefined });
    assert.equal(app.posts.length, before);
  });

  it("undo of an entry cancelled by someone else is ok", async () => {
    const d = await dev();
    const a = await ent(d, 10);
    app.voidDirect("case-a", (a.ids as string[])[0]!);
    const before = app.posts.length;
    assert.equal((await d.request({ type: "undo", seq: 10 }, "undone")).ok, true);
    assert.equal(app.posts.length, before);
  });

  it("undo of an unknown seq is refused with one plain line", async () => {
    const d = await dev();
    const done = await d.request({ type: "undo", seq: 999 }, "undone");
    assert.equal(done.ok, false);
    assert.equal(typeof done.error, "string");
    assert.equal(app.posts.length, 0);
  });

  it("the duplicate check counts cancelled entries too: a replay after undo writes nothing", async () => {
    const d = await dev();
    const a = await ent(d, 11);
    await d.request({ type: "undo", seq: 11 }, "undone");
    const posts = app.posts.length;
    const again = await ent(d, 11);
    assert.equal(again.ok, true);
    assert.equal(again.dup, true);
    assert.deepEqual(again.ids, a.ids);
    assert.equal(app.posts.length, posts);
    assert.equal(app.entries("case-a").filter((e) => !e.voids).length, 1);
  });

  it("the same seq from another device is a different entry", async () => {
    const d1 = await dev();
    const d2 = await dev("knob-2", "other-token");
    await ent(d1, 1);
    const b = await ent(d2, 1);
    assert.equal(b.dup, undefined);
    assert.equal(app.entries("case-a").length, 2);
  });

  it("`from` stays within 60 characters for the largest seq and the longest device name", async () => {
    const long = "abcdefghijklmnop"; // 16 characters
    config.devices[long] = config.devices[DEVICE]!;
    await gateway.stop();
    ({ gateway, port } = await startGateway(config));
    const d = await dev(long, TOKEN);
    const ack = await ent(d, Number.MAX_SAFE_INTEGER);
    assert.equal(ack.ok, true);
    const from = app.entries("case-a")[0]!.from!;
    assert.equal(from, `knob:${long}:${Number.MAX_SAFE_INTEGER}`);
    assert.ok(from.length <= 60, `from is ${from.length} long`);
    assert.equal((await ent(d, Number.MAX_SAFE_INTEGER)).dup, true);
  });

  it("a seq that is not a positive safe integer is refused", async () => {
    const d = await dev();
    for (const seq of [0, -1, 1.5, 2 ** 53, "7", null]) {
      d.send({ type: "entry", seq, caseId: "case-a", t: t0, body: body() });
      const f = await d.next((x) => x.type === "error" || x.type === "ack");
      assert.equal(f.type, "error");
    }
    assert.equal(app.posts.length, 0);
  });
});

describe("refusals", () => {
  it("a case the app does not list is refused and nothing is written", async () => {
    const d = await dev();
    const ack = await d.request({ type: "entry", seq: 1, caseId: "no-such-case", t: t0, body: body() }, "ack");
    assert.deepEqual({ ok: ack.ok, error: ack.error }, { ok: false, error: "That case is not known." });
    const odd = await d.request({ type: "entry", seq: 2, caseId: "../etc", t: t0, body: body() }, "ack");
    assert.equal(odd.ok, false);
    assert.equal(app.posts.length, 0);
  });

  it("only add and void reach the app: setup, closeout, sign, reopen, startover and the rest are refused", async () => {
    const d = await dev();
    for (const type of ["setup", "closeout", "sign", "reopen", "startover", "tray_add", "usual_save", "add", "void", "record", "post", "anything"]) {
      d.send({ type, caseId: "case-a", card: "before", data: {}, name: "x" });
      const f = await d.next((x) => x.type === "error");
      assert.equal(f.error, "That message is not allowed.");
    }
    const bodies: unknown[] = [
      { action: "setup", card: "before", data: {} }, { action: "closeout", part: "totals", data: {} }, { action: "sign", name: "x" }, { action: "startover" },
      { setup: { card: "before" } }, { entry: body().entry, action: "sign" }, { entry: { ...body().entry, action: "startover" } }, { entry: body().entry, entries: [] },
      { entries: [] }, { entries: "x" }, { entries: new Array(11).fill(body().entry) }, { entry: "x" }, { entry: null }, {}, [], null, "text", 5,
    ];
    for (const [i, b] of bodies.entries()) {
      d.send({ type: "entry", seq: i + 1, caseId: "case-a", t: t0, body: b });
      const ack = await d.next((x) => x.type === "ack");
      assert.equal(ack.ok, false, `body ${i} must be refused`);
    }
    assert.equal(app.posts.length, 0);
    assert.equal(app.entries("case-a").length, 0);
  });

  it("an entry with a bad time is refused", async () => {
    const d = await dev();
    const ack = await d.request({ type: "entry", seq: 1, caseId: "case-a", t: "not a time", body: body() }, "ack");
    assert.equal(ack.ok, false);
    assert.equal(app.posts.length, 0);
  });

  it("a bad token, an unknown device and a bad device name close the socket with no welcome", async () => {
    const cases: [string, unknown][] = [[DEVICE, "wrong"], ["nobody", TOKEN], ["Knob_1", TOKEN], ["abcdefghijklmnopq", TOKEN], ["../x", TOKEN], [DEVICE, ""], [DEVICE, 5]];
    for (const [device, token] of cases) {
      const d = await Device.connect(`ws://127.0.0.1:${port}`);
      d.send({ type: "hello", device, token });
      assert.equal(await d.waitClosed(), 4401);
      assert.ok(!d.frames.some((f) => f.type === "welcome"));
    }
  });

  it("an address that fails hello 10 times in a minute is closed even with the right token", async () => {
    for (let i = 0; i < 10; i++) {
      const d = await Device.connect(`ws://127.0.0.1:${port}`);
      d.send({ type: "hello", device: DEVICE, token: "wrong" });
      assert.equal(await d.waitClosed(), 4401);
    }
    const d = await Device.connect(`ws://127.0.0.1:${port}`);
    d.send({ type: "hello", device: DEVICE, token: TOKEN });
    assert.equal(await d.waitClosed(), 4401);
    assert.ok(!d.frames.some((f) => f.type === "welcome"));
  });

  it("anything before hello closes the socket", async () => {
    const d = await Device.connect(`ws://127.0.0.1:${port}`);
    d.send({ type: "entry", seq: 1, caseId: "case-a", t: t0, body: body() });
    assert.equal(await d.waitClosed(), 4401);
    assert.equal(app.posts.length, 0);
  });

  it("a device is limited to 5 messages per second and may resend after", async () => {
    config.maxPerSecond = 5;
    const d = await dev();
    for (let seq = 1; seq <= 8; seq++) d.send({ type: "entry", seq, caseId: "case-a", t: t0, body: body() });
    const acks: Record<string, unknown>[] = [];
    while (acks.length < 8) acks.push(await d.next((f) => f.type === "ack"));
    const limited = acks.filter((a) => a.ok === false);
    assert.equal(limited.length, 3);
    assert.ok(limited.every((a) => a.retry === true && typeof a.error === "string"));
    assert.equal(app.entries("case-a").length, 5);
    await sleep(1100);
    for (const a of limited) {
      const r = await ent(d, a.seq as number);
      assert.equal(r.ok, true);
      await sleep(250);
    }
    assert.equal(app.entries("case-a").length, 8);
  });

  it("an app that is down gives a retry ack, and the entry is written once when it is back", async () => {
    const d = await dev();
    app.setDown(true);
    const failed = await ent(d, 1);
    assert.equal(failed.ok, false);
    assert.equal(failed.retry, true);
    app.setDown(false);
    const ok = await ent(d, 1);
    assert.equal(ok.ok, true);
    assert.equal(app.entries("case-a").length, 1);
  });
});

describe("offline replay", () => {
  it("20 queued entries arrive in order with no duplicates, through a lost ack, a drop and a reconnect", async () => {
    config.maxPerSecond = 5; // the real limit: the device backs off on a retry ack
    const queue = Array.from({ length: 20 }, (_, i) => i + 1);
    let d = await dev();
    const send = async (seq: number): Promise<Record<string, unknown>> => {
      for (;;) {
        const ack = await d.request({ type: "entry", seq, caseId: "case-a", t: `2026-11-25T10:${String(seq).padStart(2, "0")}:00+05:30`, body: body(seq) }, "ack");
        if (ack.ok === false && ack.retry === true) { await sleep(300); continue; }
        return ack;
      }
    };
    // 1..7 are sent and acked; the ack of 8 is "lost" (sent, never removed from the queue).
    for (const seq of queue.slice(0, 8)) assert.equal((await send(seq)).ok, true);
    d.close();
    await sleep(100);
    app.setDown(true); // the app drops while the device is away
    d = await dev();
    const down = await d.request({ type: "entry", seq: 8, caseId: "case-a", t: t0, body: body() }, "ack");
    assert.equal(down.ok, false);
    app.setDown(false);
    d.close();
    d = await dev();
    // The device resends its whole queue from 8 on, in order.
    const results: Record<string, unknown>[] = [];
    for (const seq of queue.slice(7)) results.push(await send(seq));
    assert.ok(results.every((r) => r.ok === true));
    assert.equal(results[0]!.dup, true, "seq 8 was already stored");
    const stored = app.entries("case-a");
    assert.equal(stored.length, 20);
    assert.deepEqual(stored.map((e) => e.from), queue.map((n) => `knob:${DEVICE}:${n}`));
    assert.equal(new Set(stored.map((e) => e.id)).size, 20);
    assert.deepEqual(stored.map((e) => e.dose), queue.map((n) => 50 * n));
  });
});

describe("cases and menu pass-through", () => {
  it("cases and menu come back as the app sent them", async () => {
    const d = await dev();
    const c = await d.request({ type: "cases" }, "cases");
    assert.deepEqual(c.cases, CASES);
    const m = await d.request({ type: "menu", caseId: "case-a" }, "menu");
    assert.equal((m.menu as { caseId: string }).caseId, "case-a");
    assert.deepEqual((m.menu as { offsets: number[] }).offsets, [0, 2, 5, 10]);
    assert.ok(app.gets.includes("/api/anaes-record/knob-menu?caseId=case-a"));
    assert.equal(app.posts.length, 0);
  });

  it("a menu for a case the app does not list is an error line, and a malformed case id never reaches the app", async () => {
    const d = await dev();
    const e = await d.request({ type: "menu", caseId: "nope" }, "error");
    assert.deepEqual({ for: e.for, error: e.error }, { for: "menu", error: "That case is not known." });
    const before = app.gets.length;
    const bad = await d.request({ type: "menu", caseId: "a&b=../" }, "error");
    assert.equal(bad.for, "menu");
    assert.equal(app.gets.length, before);
  });
});

describe("hygiene", () => {
  it("logs and the state directory hold no token, no entry text and no body", async () => {
    const d = await dev();
    await d.request({ type: "entry", seq: 1, caseId: "case-a", t: t0, body: { entry: { group: "note", entry: "note", text: "MARKER-TEXT-9" } } }, "ack");
    const logged = JSON.stringify(logs);
    assert.ok(!logged.includes(TOKEN) && !logged.includes("MARKER-TEXT-9") && !logged.includes("other-token"));
    const files = readdirSync(config.stateDir);
    assert.deepEqual(files, [`${DEVICE}.json`]);
    const state = readFileSync(join(config.stateDir, files[0]!), "utf8");
    assert.ok(!state.includes(TOKEN) && !state.includes("MARKER-TEXT-9"));
  });

  it("lineOf joins fields generically", () => {
    assert.equal(lineOf([{ entry: "red_cells", units: 1 }]), "Red cells 1 unit");
    assert.equal(lineOf([{ entry: "crystalloid", volume_ml: 500 }]), "Crystalloid 500 mL");
  });
});

after(() => undefined);
