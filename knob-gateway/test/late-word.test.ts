// The words beside the menu (SPEC knob-late): `late`, there when the app's menu answer says it, and `now`, there in an answer to the knob's own request.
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

describe("the time in an answer to `menu`", () => {
  it("is there in an answer, with an active case and without one, and not in a push", async () => {
    const [pushed, asked] = await both();
    assert.ok(!("now" in pushed!));
    assert.ok(Math.abs(Date.parse(String(asked!.now)) - Date.now()) < 2000, String(asked!.now));
    app.setActive(OT, null);
    const push = await devices[0]!.next((f) => f.type === "no_case");
    assert.ok(!("now" in push));
    const answer = await devices[0]!.request({ type: "menu", caseId: "case-a" }, "no_case");
    assert.ok(Math.abs(Date.parse(String(answer.now)) - Date.now()) < 2000, String(answer.now));
  });
});

describe("the word late", () => {
  it("is beside `menu` when the app says it, after welcome and in answer to `menu`", async () => {
    for (const frame of await both()) assert.equal(frame.late, true, JSON.stringify(frame));
  });

  it("is absent with an app that does not say it, after welcome and in answer to `menu`", async () => {
    app.setLate(false);
    for (const frame of await both()) assert.ok(!("late" in frame), JSON.stringify(frame));
  });
});
