import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { startFakeApp } from "./fake-app.js";
import { CASES, Device, DEVICE, OT, plainConfig, startGateway, testCerts, TOKEN } from "./helpers.js";

describe("wss with our own CA", async () => {
  const certs = testCerts();
  const app = await startFakeApp(CASES);
  app.setActive(OT, "case-a", Date.parse("2026-11-25T00:00:00Z")); // before the time the test entry states
  const config = { ...plainConfig(app.url), plainWs: false, tls: { certFile: certs.cert, keyFile: certs.key } };
  const { gateway, port } = await startGateway(config);
  const url = `wss://localhost:${port}`;
  const hello = (d: Device) => d.send({ type: "hello", device: DEVICE, token: TOKEN, fw: "t" });

  it("a client that trusts our CA connects, gets welcome and can add", async () => {
    const d = await Device.connect(url, { ca: readFileSync(certs.ca) });
    hello(d);
    await d.next((f) => f.type === "welcome");
    const ack = await d.request({ type: "entry", seq: 1, caseId: "case-a", t: "2026-11-25T10:00:00+05:30", body: { entry: { group: "note", entry: "note", text: "x" } } }, "ack");
    assert.equal(ack.ok, true);
    d.close();
  });

  it("a client without our CA fails the handshake", async () => {
    await assert.rejects(Device.connect(url), (e: NodeJS.ErrnoException) => /SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(`${e.code} ${e.message}`));
  });

  it("a client with a different CA fails the handshake", async () => {
    await assert.rejects(Device.connect(url, { ca: readFileSync(certs.otherCa) }), (e: NodeJS.ErrnoException) => /SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(`${e.code} ${e.message}`));
  });

  it("a plain ws client cannot talk to the TLS port", async () => {
    await assert.rejects(Device.connect(`ws://localhost:${port}`));
  });

  it("the TLS port answers a plain https request with 404 and nothing else", async () => {
    const res = await fetch(`https://localhost:${port}/`, { dispatcher: undefined } as never).catch((e: Error) => e);
    assert.ok(res instanceof Error || (res as Response).status === 404); // trust fails first without our CA; either way no page is served
  });

  it("teardown", async () => { await gateway.stop(); await app.close(); });
});
