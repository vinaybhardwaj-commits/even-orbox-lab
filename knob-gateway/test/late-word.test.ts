// The word `late` on the `menu` message (SPEC knob-late): there when the app's menu answer says it, absent when it does not.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { type Gateway } from "../src/gateway.js";
import { startFakeApp, type FakeApp } from "./fake-app.js";
import { CASES, DEVICE, Device, login, OT, plainConfig, startGateway, TOKEN } from "./helpers.js";

let app: FakeApp;
let gateway: Gateway;
let port: number;
let devices: Device[] = [];

beforeEach(async () => {
  app = await startFakeApp(CASES);
  app.setActive(OT, "case-a");
  ({ gateway, port } = await startGateway(plainConfig(app.url), []));
});
afterEach(async () => {
  for (const d of devices.splice(0)) d.close();
  await gateway.stop();
  await app.close();
});

/** The menu pushed after welcome, and the menu given in answer to `menu`. */
async function both() {
  const d = await login(port, DEVICE, TOKEN);
  devices.push(d);
  const pushed = await d.next((f) => f.type === "menu");
  const asked = await d.request({ type: "menu", caseId: "case-a" }, "menu");
  return [pushed, asked];
}

describe("the word late", () => {
  it("is beside `menu` when the app says it, after welcome and in answer to `menu`", async () => {
    for (const frame of await both()) assert.equal(frame.late, true, JSON.stringify(frame));
  });

  it("is absent with an app that does not say it, after welcome and in answer to `menu`", async () => {
    app.setLate(false);
    for (const frame of await both()) assert.ok(!("late" in frame), JSON.stringify(frame));
  });
});
