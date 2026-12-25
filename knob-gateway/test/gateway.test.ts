import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { lineOf } from "../src/gateway.js";
import { startFakeApp, type FakeApp } from "./fake-app.js";
import { body, CASES, DEVICE, Device, login, OT, plainConfig, sleep, startGateway, TOKEN } from "./helpers.js";
import type { Gateway } from "../src/gateway.js";

let app: FakeApp;
let gateway: Gateway;
let port: number;
let logs: Record<string, unknown>[];
let config: ReturnType<typeof plainConfig>;
const devices: Device[] = [];
const t0 = "2026-11-25T10:15:00+05:30";
/** An hour before the time the test entries state: when case-a became the active case. */
const BEFORE = Date.parse(t0) - 3600000;
const dev = async (...args: Parameters<typeof login> extends [number, ...infer R] ? R : never) => { const d = await login(port, ...args); devices.push(d); return d; };

beforeEach(async () => {
  app = await startFakeApp(CASES);
  app.setActive(OT, "case-a", BEFORE); // the OR Box set case-a as the active case of OT3 (knob-1) and OT4 (knob-2)
  app.setActive("OT4", "case-a", BEFORE);
  logs = [];
  config = plainConfig(app.url);
  ({ gateway, port } = await startGateway(config, logs));
});
afterEach(async () => {
  for (const d of devices.splice(0)) d.close();
  await gateway.stop();
  await app.close();
});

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
    config.devices[long] = { ...config.devices[DEVICE]! };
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

describe("robustness", () => {
  const internalErrors = () => logs.filter((l) => l.ev === "error");

  it("a device name that is a prototype key is just an unknown device, not a crash", async () => {
    for (const name of ["constructor", "__proto__", "toString", "valueof", "hasownproperty", "tostring", "isprototypeof"]) {
      const d = await Device.connect(`ws://127.0.0.1:${port}`);
      d.send({ type: "hello", device: name, token: TOKEN });
      assert.equal(await d.waitClosed(), 4401, name);
    }
    // names the pattern allows but that are Object.prototype members
    for (const name of ["constructor", "__proto__", "toString"]) { const d = await Device.connect(`ws://127.0.0.1:${port}`); d.send({ type: "hello", device: name, token: "x" }); assert.equal(await d.waitClosed(), 4401); }
    assert.deepEqual(internalErrors(), [], "refused by the lookup, not by a caught exception");
    const d = await dev(); // the gateway still serves
    assert.equal((await ent(d, 1)).ok, true);
  });

  it("a token that is not a string, empty, or the wrong length is refused", async () => {
    for (const token of [undefined, null, 5, true, {}, [], ["a"], "", "short", "x".repeat(300), `${TOKEN} `]) {
      const d = await Device.connect(`ws://127.0.0.1:${port}`);
      d.send({ type: "hello", device: DEVICE, token });
      assert.equal(await d.waitClosed(), 4401, JSON.stringify(token));
    }
    assert.deepEqual(internalErrors(), []);
  });

  it("a stored hash of the wrong form never matches (hand-made config)", async () => {
    config.devices["bad-hash"] = { tokenHash: "sha256:abc", ot: null };
    config.devices["fn-hash"] = { tokenHash: (() => 1) as unknown as string, ot: null };
    for (const name of ["bad-hash", "fn-hash"]) { const d = await Device.connect(`ws://127.0.0.1:${port}`); d.send({ type: "hello", device: name, token: "abc" }); assert.equal(await d.waitClosed(), 4401); }
    assert.deepEqual(internalErrors(), []);
  });

  it("200 random malformed frames leave the gateway answering and the app untouched", async () => {
    config.maxPerSecond = 100000;
    let seed = 0x9e3779b9;
    const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const pick = <T,>(list: T[]): T => list[Math.floor(rnd() * list.length)]!;
    const junk = (depth = 0): unknown => {
      const base: unknown[] = [null, true, false, 0, -1, 1.5, 2 ** 60, -0, "", "x", "constructor", "__proto__", "toString", "case-a", t0, "a".repeat(3000), "ünï", "\u0000", [], {}];
      if (depth < 3 && rnd() < 0.3) return pick([() => [junk(depth + 1), junk(depth + 1)], () => ({ entry: junk(depth + 1) }), () => ({ entries: [junk(depth + 1)] }), () => ({ [pick(["__proto__", "constructor", "group", "entry", "dose", "action"])]: junk(depth + 1) })])();
      return pick(base);
    };
    const frame = (): string => {
      const roll = rnd();
      if (roll < 0.1) return pick(["", "{", "[", "null", "5", "\"x\"", "{\"type\":", "[[[[[[", "{\"type\":\"entry\"", "\u0000"]);
      if (roll < 0.2) return JSON.stringify(junk());
      const type = rnd() < 0.7 ? pick(["entry", "undo", "cases", "active", "no_case", "menu", "hello", "setup", "closeout", "sign", "constructor", "__proto__", "toString"]) : junk();
      const msg: Record<string, unknown> = { type };
      for (const key of ["device", "token", "seq", "caseId", "t", "body", "fw", "now", "ids"]) if (rnd() < 0.6) msg[key] = rnd() < 0.4 ? pick([DEVICE, TOKEN, 1, 2, "case-a", t0, { entry: { group: "note", entry: "note", text: "x" } }]) : junk();
      return JSON.stringify(msg);
    };
    const d = await dev();
    for (let i = 0; i < 100; i++) { d.ws.send(frame()); if (i % 17 === 0) d.ws.send(Buffer.from([1, 2, 3])); if (d.closed) break; }
    for (let i = 0; i < 100; i++) {
      const f = await Device.connect(`ws://127.0.0.1:${port}`);
      f.ws.send(frame());
      if (i % 9 === 0) f.ws.send(Buffer.from([0, 255]));
      await sleep(5);
      f.ws.terminate();
    }
    await sleep(300);
    assert.deepEqual(internalErrors(), [], "every malformed frame was refused by a check, not by a caught exception");
    assert.ok(app.posts.every((p) => p.action === "add" || p.action === "void"));
    // still answering: on a fresh socket and (if it was not closed for a bad frame) on the old one
    const fresh = await dev();
    const last = await ent(fresh, 4242); assert.equal(last.ok, true, JSON.stringify(last) + JSON.stringify(app.posts.slice(-3)));
    assert.equal((await fresh.request({ type: "cases" }, "error")).error, "That message is not allowed."); // the knob has no case list any more
  });

  it("a flood of bad hellos from the same address does not stop the real device", async () => {
    for (let i = 0; i < 60; i++) {
      const f = await Device.connect(`ws://127.0.0.1:${port}`);
      f.send({ type: "hello", device: i % 2 ? DEVICE : `x${i}`, token: "wrong" });
      await f.waitClosed();
    }
    const d = await dev(); // right token, same address, right after the flood
    assert.equal((await ent(d, 1)).ok, true);
  });

  it("a state file that cannot be read is moved aside, the entry is acked normally and undo works", async () => {
    writeFileSync(join(config.stateDir, `${DEVICE}.json`), "{not json");
    const d = await dev();
    const ack = await ent(d, 1);
    assert.equal(ack.ok, true);
    assert.equal(ack.retry, undefined);
    assert.equal(app.entries("case-a").length, 1);
    const files = readdirSync(config.stateDir);
    assert.ok(files.some((f) => f.startsWith(`${DEVICE}.json.bad-`)), `moved aside: ${files.join(",")}`);
    assert.equal(readFileSync(join(config.stateDir, files.find((f) => f.startsWith(`${DEVICE}.json.bad-`))!), "utf8"), "{not json");
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).ok, true);
    // a file of the wrong shape is treated the same way
    writeFileSync(join(config.stateDir, "knob-2.json"), JSON.stringify({ seqs: 5 }));
    const d2 = await dev("knob-2", "other-token");
    assert.equal((await ent(d2, 1)).ok, true);
  });

  it("the per-device lock: the same entry sent at once on two sockets is written once", async () => {
    app.setDelay(120);
    const d1 = await dev();
    const d2 = await dev();
    const msg = { type: "entry", seq: 3, caseId: "case-a", t: t0, body: body() };
    d1.send(msg); d2.send(msg);
    const [a, b] = await Promise.all([d1.next((f) => f.type === "ack", 5000), d2.next((f) => f.type === "ack", 5000)]);
    assert.equal(a.ok, true); assert.equal(b.ok, true);
    assert.equal([a, b].filter((x) => x.dup === true).length, 1);
    assert.equal(app.entries("case-a").length, 1);
    assert.equal(app.posts.filter((p) => p.action === "add").length, 1);
  });
});

describe("a reused seq", () => {
  const same = { type: "entry", seq: 1, caseId: "case-a", t: t0, body: body() };
  const used = "That entry number was already used for a different entry.";
  const refusedAs = (ack: Record<string, unknown>) => assert.deepEqual({ ok: ack.ok, error: ack.error, retry: ack.retry }, { ok: false, error: used, retry: undefined });

  it("the same seq, case, time and body is a duplicate", async () => {
    const d = await dev();
    await d.request(same, "ack");
    const again = await d.request(same, "ack");
    assert.deepEqual({ ok: again.ok, dup: again.dup }, { ok: true, dup: true });
  });

  it("the same seq with another time is refused, nothing is written, and the state is not overwritten", async () => {
    const d = await dev();
    const first = await d.request(same, "ack");
    const posts = app.posts.length;
    refusedAs(await d.request({ ...same, t: "2026-11-25T10:05:00+05:30" }, "ack"));
    assert.equal(app.posts.length, posts);
    assert.equal(app.entries("case-a").length, 1);
    // undo still cancels the first entry
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).ok, true);
    assert.deepEqual(app.entries("case-a").filter((e) => e.voids).map((e) => e.voids), first.ids);
  });

  it("the same seq with another dose is refused (the new dose is not silently dropped)", async () => {
    const d = await dev();
    await d.request(same, "ack");
    const posts = app.posts.length;
    refusedAs(await d.request({ ...same, body: body(3) }, "ack"));
    refusedAs(await d.request({ ...same, body: { entry: { ...body().entry, name: "Other drug" } } }, "ack"));
    refusedAs(await d.request({ ...same, body: { entries: [body().entry, body().entry] } }, "ack"));
    assert.equal(app.posts.length, posts);
  });

  it("the same seq on another case is refused, writes nothing there, and undo still reaches the first case", async () => {
    const d = await dev();
    const first = await d.request(same, "ack");
    refusedAs(await d.request({ ...same, caseId: "case-b" }, "ack"));
    assert.equal(app.entries("case-b").length, 0);
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).ok, true);
    assert.deepEqual(app.entries("case-a").filter((e) => e.voids).map((e) => e.voids), first.ids);
    assert.equal(app.entries("case-b").length, 0);
  });

  it("with the state lost, the record's `from` still decides: a different body is refused, the same body is a duplicate", async () => {
    const d = await dev();
    await d.request(same, "ack");
    d.close();
    await gateway.stop();
    config.stateDir = plainConfig(app.url).stateDir; // an empty state directory
    ({ gateway, port } = await startGateway(config));
    const d2 = await dev();
    const posts = app.posts.length;
    refusedAs(await d2.request({ ...same, body: body(4) }, "ack"));
    refusedAs(await d2.request({ ...same, t: "2026-11-25T11:00:00+05:30" }, "ack"));
    assert.equal(app.posts.length, posts);
    assert.equal((await d2.request(same, "ack")).dup, true);
    assert.equal(app.entries("case-a").length, 1);
  });

  it("with the record emptied (start over) the state still refuses a seq reused for another entry", async () => {
    const d = await dev();
    await d.request(same, "ack");
    app.wipe("case-a");
    const posts = app.posts.length;
    refusedAs(await d.request({ ...same, body: body(3) }, "ack"));
    refusedAs(await d.request({ ...same, t: "2026-11-25T10:09:00+05:30" }, "ack"));
    refusedAs(await d.request({ ...same, caseId: "case-b" }, "ack"));
    assert.equal(app.posts.length, posts);
  });

  it("a pair resent with one drug changed is refused with the state lost", async () => {
    const d = await dev();
    const pair = (dose: number) => ({ type: "entry", seq: 9, caseId: "case-a", t: t0, body: { entries: [{ group: "drug", entry: "reversal", name: "A", dose: 2.5, unit: "mg" }, { group: "drug", entry: "anticholinergic", name: "B", dose, unit: "mg" }] } });
    await d.request(pair(0.4), "ack");
    d.close(); await gateway.stop();
    config.stateDir = plainConfig(app.url).stateDir;
    ({ gateway, port } = await startGateway(config));
    const d2 = await dev();
    refusedAs(await d2.request(pair(0.5), "ack"));
    assert.equal((await d2.request(pair(0.4), "ack")).dup, true);
  });
});

describe("the app's own cleaning, the field allow-list and recovery", () => {
  const freshState = async () => { await gateway.stop(); config.stateDir = plainConfig(app.url).stateDir; ({ gateway, port } = await startGateway(config, logs)); };

  it("a resend after a lost ack is a duplicate when the app's cleaning changed the entry (stop with a dose, a unit with no dose, padded text)", async () => {
    const cases: Record<string, unknown>[] = [
      { group: "drug", entry: "vasopressor", name: "Noradrenaline", mode: "stop", dose: 5, unit: "mcg_kg_min" },
      { group: "drug", entry: "opioid", name: "Test drug", unit: "mcg" },
      { group: "drug", entry: "Opioid ", name: "  Padded name  ", dose: 50, unit: "mcg", mode: " bolus " },
      { group: "note", entry: "note", text: "  some words  " },
    ];
    for (const [i, entry] of cases.entries()) {
      const msg = { type: "entry", seq: 100 + i, caseId: "case-a", t: t0, body: { entry } };
      const d = await dev();
      assert.equal((await d.request(msg, "ack")).ok, true, `case ${i} is written`);
      if (i === 0) { const stored = app.entries("case-a")[0]!; assert.ok(!("dose" in stored) && !("unit" in stored), "the app dropped dose and unit of a stop"); }
      d.close();
      await freshState(); // the state is lost: only the record and the app's cleaning can tell it is the same entry
      const d2 = await dev();
      const again = await d2.request(msg, "ack");
      assert.deepEqual({ ok: again.ok, dup: again.dup, error: again.error }, { ok: true, dup: true, error: undefined }, `case ${i} resend`);
    }
    assert.equal(app.entries("case-a").length, cases.length);
  });

  it("only the fields the app reads are passed on (unknown keys and ids never reach the POST), and nested values are refused", async () => {
    const d = await dev();
    const ack = await d.request({ type: "entry", seq: 1, caseId: "case-a", t: t0, body: { entry: { group: "note", entry: "note", text: "x", site: "left", caseId: "case-b", signed: true, action2: "x", id: "zz", voids: "q", made_at: "1", by: "me", from: "setup:antibiotic:0" } } }, "ack");
    assert.equal(ack.ok, true);
    const sent = (app.posts[0] as { entry: Record<string, unknown> }).entry;
    assert.deepEqual(Object.keys(sent).sort(), ["entry", "from", "group", "site", "t", "text"]);
    const before = app.posts.length;
    for (const [i, bad] of [{ name: { a: 1 } }, { dose: [5] }, { text: null }, { site: true }].entries()) {
      const r = await d.request({ type: "entry", seq: 10 + i, caseId: "case-a", t: t0, body: { entry: { ...body().entry, ...bad } } }, "ack");
      assert.equal(r.ok, false, JSON.stringify(bad));
    }
    assert.equal(app.posts.length, before);
  });

  it("an add the app answers without ids is a retry, and the resend finds the entry by its `from`", async () => {
    const d = await dev();
    app.setAddMode("no-ids");
    const first = await ent(d, 1);
    assert.deepEqual({ ok: first.ok, retry: first.retry }, { ok: false, retry: true });
    app.setAddMode("none");
    const again = await ent(d, 1);
    assert.deepEqual({ ok: again.ok, dup: again.dup }, { ok: true, dup: true });
    assert.equal(app.entries("case-a").length, 1);
  });

  it("a state directory that cannot be written still gives a normal ack (no retry loop)", async () => {
    await gateway.stop();
    config.stateDir = mkdtempSync(join(tmpdir(), "knobgw-ro-"));
    chmodSync(config.stateDir, 0o555);
    try {
      ({ gateway, port } = await startGateway(config, logs));
      const d = await dev();
      const ack = await ent(d, 1);
      assert.deepEqual({ ok: ack.ok, retry: ack.retry }, { ok: true, retry: undefined });
      assert.equal(app.entries("case-a").length, 1);
      assert.ok(logs.some((l) => l.ev === "state-write-failed"));
      assert.equal((await ent(d, 1)).dup, true);
    } finally { chmodSync(config.stateDir, 0o755); }
  });

  it("an add that the app saves and then never answers is found again by its `from`, not retried", async () => {
    await gateway.stop();
    ({ gateway, port } = await startGateway(config, logs, 300));
    const d = await dev();
    app.setAddMode("hang");
    const ack = await ent(d, 1);
    assert.deepEqual({ ok: ack.ok, retry: ack.retry, dup: ack.dup, n: (ack.ids as string[] | undefined)?.length }, { ok: true, retry: undefined, dup: undefined, n: 1 });
    assert.equal(app.entries("case-a").length, 1);
    assert.equal(app.posts.filter((p) => p.action === "add").length, 1);
    assert.equal(app.entries("case-a")[0]!.id, (ack.ids as string[])[0]);
    app.setAddMode("none");
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).ok, true);
  });

  it("an add that the app never saw and never answered is a retry", async () => {
    await gateway.stop();
    ({ gateway, port } = await startGateway(config, logs, 300));
    const d = await dev();
    app.setDown(true);
    const ack = await ent(d, 1);
    assert.deepEqual({ ok: ack.ok, retry: ack.retry }, { ok: false, retry: true });
    app.setDown(false);
    assert.equal((await ent(d, 1)).ok, true);
    assert.equal(app.entries("case-a").length, 1);
  });

  it("with the state lost, a seq seen on one case is refused on another (the index is rebuilt from the records)", async () => {
    const d = await dev();
    assert.equal((await d.request({ type: "entry", seq: 5, caseId: "case-a", t: t0, body: body() }, "ack")).ok, true);
    d.close();
    await freshState();
    const d2 = await dev();
    const posts = app.posts.length;
    const other = await d2.request({ type: "entry", seq: 5, caseId: "case-b", t: t0, body: body() }, "ack");
    assert.deepEqual({ ok: other.ok, error: other.error }, { ok: false, error: "That entry number was already used for a different entry." });
    assert.equal(app.entries("case-b").length, 0);
    assert.equal(app.posts.length, posts);
    assert.equal((await d2.request({ type: "entry", seq: 5, caseId: "case-a", t: t0, body: body() }, "ack")).dup, true);
    // a new seq on the other case is fine once that case is the active one, and then that seq is held there
    app.setActive(OT, "case-b", BEFORE);
    assert.equal((await d2.request({ type: "entry", seq: 6, caseId: "case-b", t: t0, body: body() }, "ack")).ok, true);
    assert.equal((await d2.request({ type: "entry", seq: 6, caseId: "case-a", t: t0, body: body() }, "ack")).ok, false);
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
    const down = await d.request({ type: "entry", seq: 8, caseId: "case-a", t: `2026-11-25T10:08:00+05:30`, body: body(8) }, "ack");
    assert.equal(down.retry, true, "the app is down: a retry ack, not a refusal");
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

describe("menu pass-through", () => {
  it("the menu request answers with the menu of the OT's active case, whatever case it names", async () => {
    const d = await dev();
    const m = await d.request({ type: "menu", caseId: "case-b" }, "menu");
    assert.equal((m.menu as { caseId: string }).caseId, "case-a");
    assert.deepEqual((m.menu as { offsets: number[] }).offsets, [0, 2, 5, 10]);
    assert.ok(app.gets.includes("/api/anaes-record/knob-menu?caseId=case-a"));
    assert.ok(!app.gets.some((g) => g.startsWith("/api/anaes-record/knob-menu") && g.includes("caseId=case-b")));
    assert.equal(app.posts.length, 0);
  });

  it("with no active case the menu request answers no_case; a malformed or unknown case id changes nothing", async () => {
    app.setActive(OT, null);
    const d = await dev();
    assert.equal((await d.request({ type: "menu", caseId: "case-a" }, "no_case")).type, "no_case");
    await d.request({ type: "menu", caseId: "a&b=../" }, "no_case");
  });
});

describe("A10 OT binding and the active case", () => {
  const stateOf = async (d: Device) => d.frames.filter((f) => f.type === "menu" || f.type === "no_case");

  it("a knob is told its OT's active case at once after welcome (a menu), or no_case", async () => {
    const d = await dev();
    const first = await d.next((f) => f.type === "menu");
    assert.equal((first.menu as { caseId: string }).caseId, "case-a");
    app.setActive("OT4", null);
    const d2 = await dev("knob-2", "other-token");
    assert.equal((await d2.next((f) => f.type === "no_case")).type, "no_case");
    assert.ok(app.gets.some((g) => g === "/api/anaes-record/active?ot=OT3"));
    assert.ok(app.gets.some((g) => g === "/api/anaes-record/active?ot=OT4"));
  });

  it("the gateway follows a change: a new menu is pushed when the OT's active case changes, no_case when it is cleared, and nothing while it stays", async () => {
    const d = await dev();
    await d.next((f) => f.type === "menu");
    await sleep(350);
    assert.deepEqual(await stateOf(d), [], "no push while the case stays");
    app.setActive(OT, "case-b");
    const pushed = await d.next((f) => f.type === "menu");
    assert.equal((pushed.menu as { caseId: string }).caseId, "case-b");
    app.setActive(OT, null);
    assert.equal((await d.next((f) => f.type === "no_case")).type, "no_case");
    app.setActive(OT, "case-a");
    assert.equal(((await d.next((f) => f.type === "menu")).menu as { caseId: string }).caseId, "case-a");
  });

  it("knob-1's change never reaches knob-2 (each is bound to its own OT)", async () => {
    app.setActive("OT4", "case-b");
    const d1 = await dev(); const d2 = await dev("knob-2", "other-token");
    await d1.next((f) => f.type === "menu"); await d2.next((f) => f.type === "menu");
    app.setActive(OT, "case-b"); // same case, but knob-2's OT is unchanged
    assert.equal(((await d1.next((f) => f.type === "menu")).menu as { caseId: string }).caseId, "case-b");
    app.setActive(OT, null);
    await d1.next((f) => f.type === "no_case");
    await sleep(300);
    assert.deepEqual(await stateOf(d2), []);
  });

  it("an entry for a case that was never the OT's active case is refused by the app with case_closed and writes nothing", async () => {
    const d = await dev();
    const other = await d.request({ type: "entry", seq: 1, caseId: "case-b", t: t0, body: body() }, "ack");
    assert.deepEqual({ ok: other.ok, error: other.error }, { ok: false, error: "case_closed" });
    assert.equal(other.retry, undefined);
    assert.equal(app.entries("case-b").length, 0);
    assert.equal(app.posts.length, 1); // the app decides now, so the add reaches it
    assert.equal((await ent(d, 2)).ok, true); // the active case still takes entries
  });

  it("a queued entry that may have been pressed after its case closed is refused case_closed, also after that case is active again", async () => {
    const d = await dev();
    app.setActive(OT, "case-b", Date.parse(t0) - 60000);
    const ack = await ent(d, 7);
    assert.equal(ack.error, "case_closed");
    assert.equal(app.entries("case-a").length, 0);
    app.setActive(OT, "case-a");
    assert.equal((await ent(d, 7)).error, "case_closed");
    assert.equal(app.entries("case-a").length, 0);
  });

  it("a knob with no OT (old config form, or ot null) has no active case: every entry and undo is refused", async () => {
    config.devices["old-form"] = { tokenHash: config.devices[DEVICE]!.tokenHash, ot: null };
    await gateway.stop();
    ({ gateway, port } = await startGateway(config, logs));
    const d = await dev("old-form", TOKEN);
    assert.equal((await d.next((f) => f.type === "no_case")).type, "no_case");
    assert.equal((await ent(d, 1)).error, "case_closed");
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).ok, false);
    assert.equal(app.posts.length, 0);
    assert.ok(!app.gets.some((g) => g.includes("/active?ot=null")));
  });

  it("a demo case id never reaches the app: it is refused as an unknown case", async () => {
    const d = await dev();
    const ack = await d.request({ type: "entry", seq: 1, caseId: "demo:fixture", t: t0, body: body() }, "ack");
    assert.deepEqual({ ok: ack.ok, error: ack.error }, { ok: false, error: "That case is not known." });
    assert.equal(app.posts.length, 0);
  });

  it("a void is refused for a case that is not active, except the device's own last entry within 10 s of its store", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1)).ok, true);
    assert.equal((await ent(d, 2)).ok, true);
    app.setActive(OT, "case-b"); // case-a is closed
    // seq 1 is not the last entry: refused. seq 2 is the last one and fresh: allowed.
    const first = await d.request({ type: "undo", seq: 1 }, "undone");
    assert.deepEqual({ ok: first.ok, error: first.error }, { ok: false, error: "case_closed" });
    assert.equal((await d.request({ type: "undo", seq: 2 }, "undone")).ok, true);
    assert.equal(app.posts.filter((p) => p.action === "void").length, 1);
    // while the case is active, any entry can be undone as before
    app.setActive(OT, "case-a");
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).ok, true);
  });

  it("the void exception ends 10 s after the store, and a later entry of the same device moves it", async () => {
    let clock = Date.parse("2026-11-26T10:00:00Z");
    await gateway.stop();
    const { createGateway } = await import("../src/gateway.js");
    gateway = createGateway(config, { log: (l) => logs.push(l), activePollMs: 100000, now: () => new Date(clock) });
    ({ port } = await gateway.start());
    const d = await dev();
    assert.equal((await ent(d, 1)).ok, true);
    clock += 10001;
    app.setActive(OT, "case-b");
    const late = await d.request({ type: "undo", seq: 1 }, "undone");
    assert.equal(late.error, "case_closed");
    app.setActive(OT, "case-a");
    clock += 1;
    assert.equal((await ent(d, 2)).ok, true);
    app.setActive(OT, "case-b");
    assert.equal((await d.request({ type: "undo", seq: 1 }, "undone")).error, "case_closed"); // seq 1 is not the last any more
    assert.equal((await d.request({ type: "undo", seq: 2 }, "undone")).ok, true);
  });

  it("a resend of an entry that is already stored still gets its dup ack after the case closed", async () => {
    const d = await dev();
    const a = await ent(d, 1);
    app.setActive(OT, "case-b");
    const again = await ent(d, 1);
    assert.deepEqual({ ok: again.ok, dup: again.dup, ids: again.ids }, { ok: true, dup: true, ids: a.ids });
    assert.equal(app.entries("case-a").length, 1);
  });

  it("A10b B1: a resend after the state was wiped never opens a void window: resend seq 5, then undo seq 5, is refused", async () => {
    const d = await dev();
    assert.equal((await ent(d, 5)).ok, true);
    assert.equal((await ent(d, 6)).ok, true);
    d.close();
    await gateway.stop();
    config.stateDir = plainConfig(app.url).stateDir; // the state is wiped: the stored seqs carry no `at` any more
    ({ gateway, port } = await startGateway(config, logs));
    app.setActive(OT, "case-b"); // case-a is closed
    const d2 = await dev();
    const again = await ent(d2, 5);
    assert.deepEqual({ ok: again.ok, dup: again.dup }, { ok: true, dup: true });
    const voids = app.posts.filter((p) => p.action === "void").length;
    const undo = await d2.request({ type: "undo", seq: 5 }, "undone");
    assert.deepEqual({ ok: undo.ok, error: undo.error }, { ok: false, error: "case_closed" });
    assert.equal((await ent(d2, 6)).dup, true); // the later seq is no "last entry" either
    assert.equal((await d2.request({ type: "undo", seq: 6 }, "undone")).error, "case_closed");
    assert.equal(app.posts.filter((p) => p.action === "void").length, voids);
  });

  it("A10b the gateway passes the knob's OT in an add (the app checks it against its own active case)", async () => {
    const d = await dev();
    assert.equal((await ent(d, 1)).ok, true);
    assert.equal(app.posts.find((p) => p.action === "add")!.ot, OT);
  });

  it("A10b the app's own refusal (case_closed, 409) comes back as case_closed", async () => {
    const d = await dev();
    app.setAddRefusal("case_closed");
    const ack = await ent(d, 1);
    assert.deepEqual({ ok: ack.ok, error: ack.error }, { ok: false, error: "case_closed" });
    app.setAddRefusal(null);
  });

  it("fails closed: when the app cannot be reached, nothing is written and the knob may retry", async () => {
    const d = await dev();
    await d.next((f) => f.type === "menu");
    app.setDown(true);
    const ack = await ent(d, 1);
    assert.equal(ack.ok, false);
    assert.equal(ack.retry, true);
    app.setDown(false);
    assert.equal(app.entries("case-a").length, 0);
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
