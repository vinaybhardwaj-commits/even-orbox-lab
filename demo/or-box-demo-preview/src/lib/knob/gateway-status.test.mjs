// Tests of the gateway status reader and the status words. Run: node --test src/lib/knob/gateway-status.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import https from "node:https";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true, jsx: true });
const G = await jiti.import(`${process.cwd()}/src/lib/knob/gateway-status.ts`);
const K = await jiti.import(`${process.cwd()}/src/components/handover/record/knob-control.tsx`);

// Two throwaway CAs; the server cert is signed by A for 127.0.0.1.
const dir = mkdtempSync(join(tmpdir(), "gw-status-"));
const sh = (...a) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
const mkCa = (n) => { sh("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", `${n}.key`, "-out", `${n}.crt`, "-subj", `/CN=test-${n}`, "-days", "2"); };
mkCa("a"); mkCa("b");
writeFileSync(join(dir, "ext.cnf"), "subjectAltName=IP:127.0.0.1\n");
sh("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "s.key", "-out", "s.csr", "-subj", "/CN=127.0.0.1");
sh("x509", "-req", "-in", "s.csr", "-CA", "a.crt", "-CAkey", "a.key", "-CAcreateserial", "-out", "s.crt", "-days", "2", "-extfile", "ext.cnf");

let reply = (res) => res.end("{}");
let hits = 0;
const server = https.createServer({ key: readFileSync(join(dir, "s.key")), cert: readFileSync(join(dir, "s.crt")) }, (req, res) => { hits++; reply(res, req); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `https://127.0.0.1:${server.address().port}/status`;
const json = (obj) => (res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(obj)); };
const env = (u, ca) => { process.env.ORBOX_KNOB_GW_STATUS = u; process.env.ORBOX_KNOB_GW_CA = ca; G.resetGatewayStatus(); hits = 0; };
test.after(() => server.close());

test("right CA: linked and not linked", async () => {
  env(url, join(dir, "a.crt"));
  reply = json({ devices: { knob1: { linked: true, lastSeenAt: "2026-11-27T08:32:00.000Z", fw: "1" } }, now: "x" });
  assert.deepEqual(await G.gatewayDevice("knob1"), { linked: true, lastSeenAt: "2026-11-27T08:32:00.000Z" });
  env(url, join(dir, "a.crt"));
  reply = json({ devices: { knob1: { linked: false, lastSeenAt: null, fw: null } } });
  assert.deepEqual(await G.gatewayDevice("knob1"), { linked: false, lastSeenAt: null });
});

test("wrong CA, no CA, unreadable CA: null", async () => {
  reply = json({ devices: { knob1: { linked: true, lastSeenAt: null } } });
  env(url, join(dir, "b.crt")); assert.equal(await G.gatewayDevice("knob1"), null);
  env(url, ""); assert.equal(await G.gatewayDevice("knob1"), null);
  env(url, join(dir, "nope.crt")); assert.equal(await G.gatewayDevice("knob1"), null);
});

test("http URL, unset, junk URL: null and the fetch is never called", async () => {
  let calls = 0; const f = async () => { calls++; return "{}"; };
  for (const u of ["http://127.0.0.1:1/status", "", "not a url", "ftp://x/y"]) { env(u, ""); assert.equal(await G.gatewayDevice("knob1", f), null); }
  assert.equal(calls, 0);
});

test("timeout: null within about 1.5 s", { timeout: 5000 }, async () => {
  env(url, join(dir, "a.crt"));
  reply = () => {}; // never answers
  const t = Date.now();
  assert.equal(await G.gatewayDevice("knob1"), null);
  assert.ok(Date.now() - t < 2500, `took ${Date.now() - t} ms`);
});

test("no CA path or an unreadable CA: the fetch is never called (no fall back to the system roots)", async () => {
  let calls = 0; const f = async () => { calls++; return JSON.stringify({ devices: { knob1: { linked: true, lastSeenAt: null } } }); };
  env("https://gw.test/status", ""); assert.equal(await G.gatewayDevice("knob1", f), null);
  env("https://gw.test/status", "   "); assert.equal(await G.gatewayDevice("knob1", f), null);
  env("https://gw.test/status", join(dir, "nope.crt")); assert.equal(await G.gatewayDevice("knob1", f), null);
  assert.equal(calls, 0);
});

test("slow-drip body: cut by the overall 1.5 s timer, not the idle timeout", { timeout: 8000 }, async () => {
  env(url, join(dir, "a.crt"));
  reply = (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"devices":{"knob1":{"linked":true,"lastSeenAt":null}}');
    let n = 0;
    const iv = setInterval(() => { if (res.destroyed || n++ > 50) { clearInterval(iv); if (!res.destroyed) res.end("}"); return; } res.write(" "); }, 100);
  };
  const t = Date.now();
  assert.equal(await G.gatewayDevice("knob1"), null);
  assert.ok(Date.now() - t < 2500, `took ${Date.now() - t} ms`);
});

test("oversize body: null", async () => {
  env(url, join(dir, "a.crt"));
  reply = (res) => res.end(JSON.stringify({ devices: { knob1: { linked: true, lastSeenAt: null } }, pad: "x".repeat(20000) }));
  assert.equal(await G.gatewayDevice("knob1"), null);
});

test("device absent, bad JSON, bad shape, redirect, non-200: null", async () => {
  env(url, join(dir, "a.crt"));
  reply = json({ devices: { knob2: { linked: true, lastSeenAt: null } } });
  assert.equal(await G.gatewayDevice("knob1"), null);
  assert.equal(await G.gatewayDevice("toString"), null);
  for (const r of [(res) => res.end("{nope"), json({ devices: { knob1: { linked: "yes" } } }), json({ devices: [] }), (res) => { res.statusCode = 302; res.setHeader("location", url); res.end(); }, (res) => { res.statusCode = 500; res.end("{}"); }]) {
    env(url, join(dir, "a.crt")); reply = r; assert.equal(await G.gatewayDevice("knob1"), null);
  }
});

test("a bad lastSeenAt reads as null", async () => {
  env(url, join(dir, "a.crt"));
  reply = json({ devices: { knob1: { linked: false, lastSeenAt: "yesterday" } } });
  assert.deepEqual(await G.gatewayDevice("knob1"), { linked: false, lastSeenAt: null });
});

test("cache: one fetch within 2 s, a new one after", async () => {
  env("https://gw.test/status", join(dir, "a.crt"));
  let calls = 0, t = 1_000_000;
  const f = async () => { calls++; return JSON.stringify({ devices: { knob1: { linked: calls > 1, lastSeenAt: null } } }); };
  const now = () => t;
  assert.equal((await G.gatewayDevice("knob1", f, now)).linked, false);
  t += 1900; assert.equal((await G.gatewayDevice("knob1", f, now)).linked, false);
  assert.equal(calls, 1);
  t += 200; assert.equal((await G.gatewayDevice("knob1", f, now)).linked, true);
  assert.equal(calls, 2);
  // concurrent callers share one fetch
  G.resetGatewayStatus(); calls = 0;
  await Promise.all([1, 2, 3].map(() => G.gatewayDevice("knob1", f, now)));
  assert.equal(calls, 1);
});

test("statusWords", () => {
  const clock = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  const at = "2026-11-27T08:32:00.000Z";
  assert.equal(K.statusWords(null), "No knob entry yet");
  assert.equal(K.statusWords({ lastEntryAt: null }), "No knob entry yet");
  assert.equal(K.statusWords({ lastEntryAt: at }), `Last knob entry ${clock(at)}`);
  assert.equal(K.statusWords({ device: "knob1", gateway: null, lastEntryAt: at }), `Last knob entry ${clock(at)}`);
  assert.equal(K.statusWords({ device: "knob1", gateway: { linked: true, lastSeenAt: at }, lastEntryAt: at }), `Knob 1 linked · last entry ${clock(at)}`);
  assert.equal(K.statusWords({ device: "knob1", gateway: { linked: true, lastSeenAt: at }, lastEntryAt: null }), "Knob 1 linked");
  assert.equal(K.statusWords({ device: "knob1", gateway: { linked: false, lastSeenAt: at }, lastEntryAt: at }), `Knob 1 not linked · last seen ${clock(at)}`);
  assert.equal(K.statusWords({ device: "knob1", gateway: { linked: false, lastSeenAt: null }, lastEntryAt: at }), "Knob 1 not linked");
});
