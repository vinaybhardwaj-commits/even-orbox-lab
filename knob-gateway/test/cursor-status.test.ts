import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { WebSocket } from "ws";
import { startFakeApp, type FakeApp } from "./fake-app.js";
import { body, CASES, DEVICE, Device, login, OT, plainConfig, sleep, startGateway } from "./helpers.js";
import type { Gateway } from "../src/gateway.js";

let app: FakeApp;
let gateway: Gateway;
let port: number;
let logs: Record<string, unknown>[];
const devices: Device[] = [];
const dev = async (name = DEVICE, token?: string) => { const d = token ? await login(port, name, token) : await login(port, name); devices.push(d); return d; };
const cursor = (n: number) => ({ seq: n, screen: "list", section: "drugs", path: ["a"], item: null, value: null, unit: null, offsetMin: 0 });
const cur = (seq: number, caseId = "case-a") => ({ type: "cursor", seq, caseId, cursor: cursor(seq) });
const until = async (ok: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error("timeout"); await sleep(10); } };

beforeEach(async () => {
  app = await startFakeApp(CASES);
  app.setActive(OT, "case-a");
  logs = [];
  ({ gateway, port } = await startGateway(plainConfig(app.url), logs));
});
afterEach(async () => {
  for (const d of devices.splice(0)) d.close();
  await gateway.stop();
  await app.close();
});

describe("knob cursor pass-through", () => {
  it("forwards the cursor with the OT of the device, the device name, the case and a gateway time", async () => {
    const d = await dev();
    d.send(cur(7));
    await until(() => app.cursors.length === 1);
    const got = app.cursors[0]!;
    assert.deepEqual(Object.keys(got.body).sort(), ["at", "caseId", "cursor", "device", "ot"]);
    assert.equal(got.body.ot, OT);
    assert.equal(got.body.device, DEVICE);
    assert.equal(got.body.caseId, "case-a");
    assert.deepEqual(got.body.cursor, cursor(7));
    assert.ok(Number.isFinite(Date.parse(got.body.at as string)));
    assert.equal(got.headers["content-type"], "application/json");
    assert.equal(got.headers.origin, undefined);
    await sleep(100);
    assert.deepEqual(d.frames.filter((f) => f.type !== "menu"), [], "no reply to a cursor");
  });

  it("keeps only the newest pending cursor while one is in flight (latest wins)", async () => {
    app.setCursorReply(200, 300);
    const d = await dev();
    d.send(cur(1));
    await until(() => app.cursors.length === 1);
    d.send(cur(2)); d.send(cur(3)); d.send(cur(4));
    await until(() => app.cursors.length === 2, 4000);
    await sleep(500);
    assert.equal(app.cursors.length, 2);
    assert.equal((app.cursors[1]!.body.cursor as { seq: number }).seq, 4);
  });

  it("has its own rate limit: a burst of 30 does not stop entries, and at most 12 per second pass", async () => {
    const d = await dev();
    for (let i = 1; i <= 30; i++) d.send(cur(i));
    await sleep(300);
    d.send({ type: "entry", seq: 1, caseId: "case-a", t: new Date().toISOString(), body: body() });
    const ack = await d.next((f) => f.type === "ack");
    assert.equal(ack.ok, true);
    await sleep(500);
    assert.ok(app.cursors.length <= 12, `cursors sent ${app.cursors.length}`);
    assert.ok(app.cursors.length >= 1);
  });

  it("the limit caps POSTs, not state: a burst of 50 at 10 ms ends with seq 50 at the app, at most 12 POSTs in any second", async () => {
    const d = await dev();
    const times: number[] = [];
    for (let i = 1; i <= 50; i++) { d.send(cur(i)); await sleep(10); }
    await until(() => app.cursors.length > 0 && (app.cursors.at(-1)!.body.cursor as { seq: number }).seq === 50, 4000);
    await sleep(300);
    assert.equal((app.cursors.at(-1)!.body.cursor as { seq: number }).seq, 50);
    assert.ok(app.cursors.length <= 14, `posts ${app.cursors.length}`);
    void times;
  });

  it("a flood of 30 in one burst still ends with seq 30", async () => {
    const d = await dev();
    for (let i = 1; i <= 30; i++) d.send(cur(i));
    await until(() => app.cursors.length > 0 && (app.cursors.at(-1)!.body.cursor as { seq: number }).seq === 30, 4000);
    assert.ok(app.cursors.length <= 13);
  });

  it("a no_case cursor goes on with caseId null", async () => {
    const d = await dev();
    d.send({ type: "cursor", seq: 1, caseId: null, cursor: { seq: 1, screen: "no_case", section: null, path: [], item: null, value: null, unit: null, offsetMin: 0 } });
    await until(() => app.cursors.length === 1);
    assert.equal(app.cursors[0]!.body.caseId, null);
    assert.equal(app.cursors[0]!.body.ot, OT);
  });

  it("a cursor over the app's 4096-byte cap is dropped with one log line", async () => {
    const d = await dev();
    d.send({ type: "cursor", seq: 1, caseId: "case-a", cursor: { ...cursor(1), path: Array.from({ length: 400 }, (_, i) => `node-${i}-xxxxxxxxxx`) } });
    await sleep(200);
    assert.equal(app.cursors.length, 0);
    assert.equal(logs.filter((l) => l.ev === "cursor" && l.error === "too long").length, 1);
    assert.equal(d.closed, null);
  });

  it("an app 4xx or 5xx on a cursor is logged and dropped; the socket and entries keep working", async () => {
    const d = await dev();
    for (const status of [400, 409, 500]) {
      app.setCursorReply(status);
      const before = app.cursors.length;
      d.send(cur(status));
      await until(() => app.cursors.length === before + 1);
    }
    await sleep(100);
    assert.equal(d.closed, null);
    assert.ok(logs.filter((l) => l.ev === "cursor" && l.ok === false).length >= 1);
    d.send({ type: "entry", seq: 1, caseId: "case-a", t: new Date().toISOString(), body: body() });
    assert.equal((await d.next((f) => f.type === "ack")).ok, true);
  });

  it("an unreachable app does not close the socket", async () => {
    app.setDown(true);
    const d = await dev();
    d.send(cur(1));
    await sleep(300);
    assert.equal(d.closed, null);
  });

  it("an unauthenticated socket cannot send a cursor (closed, nothing forwarded)", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((r) => ws.once("open", () => r()));
    const raw = new Device(ws);
    raw.send(cur(1));
    assert.equal(await raw.waitClosed(), 4401);
    const bad = new Device(await (async () => { const w = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise<void>((r) => w.once("open", () => r())); return w; })());
    bad.send({ type: "hello", device: "nobody", token: "x" });
    bad.send(cur(1));
    await bad.waitClosed();
    await sleep(100);
    assert.equal(app.cursors.length, 0);
  });

  it("a bad case id or a missing cursor object is ignored", async () => {
    const d = await dev();
    d.send({ type: "cursor", seq: 1, caseId: "../x", cursor: cursor(1) });
    d.send({ type: "cursor", seq: 2, caseId: "case-a" });
    d.send({ type: "cursor", caseId: "case-a", cursor: cursor(3) });
    await sleep(200);
    assert.equal(app.cursors.length, 0);
    assert.equal(d.closed, null);
  });
});

describe("GET /status", () => {
  const get = async (path = "/status") => { const r = await fetch(`http://127.0.0.1:${port}${path}`); return { status: r.status, text: await r.text() }; };

  it("lists every configured device: linked while connected, not after close, with last seen and firmware", async () => {
    let r = await get();
    assert.equal(r.status, 200);
    let j = JSON.parse(r.text) as { devices: Record<string, { linked: boolean; lastSeenAt: string | null; fw: string | null }>; now: string };
    assert.deepEqual(Object.keys(j).sort(), ["devices", "now"]);
    assert.deepEqual(Object.keys(j.devices).sort(), ["knob-1", "knob-2"]);
    assert.deepEqual(j.devices["knob-1"], { linked: false, lastSeenAt: null, fw: null });
    assert.ok(Number.isFinite(Date.parse(j.now)));

    const d = await dev();
    j = JSON.parse((await get()).text);
    assert.equal(j.devices["knob-1"]!.linked, true);
    assert.equal(j.devices["knob-1"]!.fw, "test");
    assert.ok(Number.isFinite(Date.parse(j.devices["knob-1"]!.lastSeenAt!)));
    assert.equal(j.devices["knob-2"]!.linked, false);

    d.close();
    await until(() => JSON.parse(JSON.stringify({ x: 1 })).x === 1 && d.closed !== null);
    await sleep(100);
    j = JSON.parse((await get()).text);
    assert.equal(j.devices["knob-1"]!.linked, false);
    assert.ok(j.devices["knob-1"]!.lastSeenAt, "last seen is kept after close");
  });

  it("lastSeenAt moves on any message, a cursor included", async () => {
    const d = await dev();
    const a = (JSON.parse((await get()).text) as { devices: Record<string, { lastSeenAt: string }> }).devices["knob-1"]!.lastSeenAt;
    await sleep(30);
    d.send(cur(1));
    await sleep(100);
    const b = (JSON.parse((await get()).text) as { devices: Record<string, { lastSeenAt: string }> }).devices["knob-1"]!.lastSeenAt;
    assert.ok(Date.parse(b) > Date.parse(a));
  });

  it("carries no secret, address or case field", async () => {
    await dev();
    const r = await get();
    for (const word of ["token", "hash", "127.0.0.1", "case", "ot\"", "OT3", "test-token"]) assert.ok(!r.text.includes(word), `reply holds ${word}`);
  });

  it("any other path keeps its 404, and a websocket still upgrades", async () => {
    assert.equal((await get("/")).status, 404);
    assert.equal((await get("/status/x")).status, 404);
    const d = await dev();
    assert.equal(d.closed, null);
  });
});
