import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfigError, isLoopback, parseConfig, type Config } from "../src/config.js";
import { createGateway } from "../src/gateway.js";
import { hashToken, newToken, tokenMatches, TOKEN_HASH } from "../src/token.js";

const h = hashToken("a-token");
const base = { listen: { host: "127.0.0.1", port: 9 }, plain_ws: true, app_base_url: "http://127.0.0.1:1/", state_dir: "state", devices: { "knob-1": { tokenHash: h, ot: "OT3" } } };
const withCfg = (patch: Record<string, unknown>) => ({ ...base, ...patch });
const refuses = (raw: unknown, pattern: RegExp) => assert.throws(() => parseConfig(raw, "/tmp/x"), (e) => e instanceof ConfigError && pattern.test(e.message));

describe("config", () => {
  it("accepts a loopback plain-ws test config and resolves paths against the config directory", () => {
    const c = parseConfig(base, "/etc/knob");
    assert.equal(c.stateDir, "/etc/knob/state");
    assert.equal(c.appBaseUrl, "http://127.0.0.1:1");
    assert.equal(c.maxPerSecond, 5);
  });

  it("plain ws refuses every non-loopback bind", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.20", "100.86.4.104", "10.0.0.1", "example.com", "128.0.0.1", "127.0.0.256"]) refuses(withCfg({ listen: { host, port: 9 } }), /loopback/);
    for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]"]) assert.ok(parseConfig(withCfg({ listen: { host, port: 9 } }), "/t").plainWs);
    assert.equal(isLoopback("0.0.0.0"), false);
  });

  it("the gateway itself refuses to start plain ws on a non-loopback bind, even from a hand-made config", async () => {
    const c: Config = { ...parseConfig(base, "/t"), host: "0.0.0.0" };
    await assert.rejects(createGateway(c).start(), /loopback/);
  });

  it("wss needs a certificate and a key; both modes at once are refused", () => {
    const tlsless = { listen: base.listen, app_base_url: base.app_base_url, state_dir: base.state_dir, devices: base.devices };
    refuses(tlsless, /tls\.cert and tls\.key/);
    refuses({ ...tlsless, tls: { cert: "a" } }, /tls\.cert and tls\.key/);
    const ok = parseConfig({ ...tlsless, listen: { host: "0.0.0.0", port: 8443 }, tls: { cert: "c.pem", key: "k.pem" } }, "/etc/knob");
    assert.deepEqual(ok.tls, { certFile: "/etc/knob/c.pem", keyFile: "/etc/knob/k.pem" });
    assert.equal(ok.plainWs, false);
    refuses({ ...base, tls: { cert: "c", key: "k" } }, /either tls or plain_ws/);
  });

  it("A10 a device is { tokenHash, ot }; the old string form is { tokenHash, ot: null }; a bad ot is refused", () => {
    assert.deepEqual(parseConfig(base, "/t").devices["knob-1"], { tokenHash: h, ot: "OT3" });
    assert.deepEqual(parseConfig(withCfg({ devices: { "knob-1": h } }), "/t").devices["knob-1"], { tokenHash: h, ot: null });
    assert.deepEqual(parseConfig(withCfg({ devices: { "knob-1": { tokenHash: h } } }), "/t").devices["knob-1"], { tokenHash: h, ot: null });
    assert.deepEqual(parseConfig(withCfg({ devices: { "knob-1": { tokenHash: h, ot: null } } }), "/t").devices["knob-1"], { tokenHash: h, ot: null });
    for (const ot of ["", "a b", "../x", "x".repeat(17), 3, {}, "OT:3"]) refuses(withCfg({ devices: { "knob-1": { tokenHash: h, ot } } }), /ot/);
    refuses(withCfg({ devices: { "knob-1": { ot: "OT3" } } }), /tokenHash/);
  });

  it("devices are given by tokenHash only: a plain token, a short hash or the wrong prefix is refused", () => {
    for (const bad of ["a-plain-token", "sha256:abc", `sha1:${"0".repeat(64)}`, `sha256:${"G".repeat(64)}`, "", 5, null, { token: "x" }, { tokenHash: "nope", ot: "OT3" }]) refuses(withCfg({ devices: { "knob-1": bad } }), /tokenHash/);
    assert.ok(TOKEN_HASH.test(h));
  });

  it("a device name outside [a-z0-9-]{1,16} is refused", () => {
    for (const name of ["", "Knob", "knob_1", "knob.1", "knob 1", "abcdefghijklmnopq", "../x", "knob:1", "ünï"]) refuses(withCfg({ devices: { [name]: { tokenHash: h, ot: "OT3" } } }), /device name/);
    for (const name of ["a", "knob-1", "abcdefghijklmnop", "0-9"]) assert.ok(parseConfig(withCfg({ devices: { [name]: { tokenHash: h, ot: "OT3" } } }), "/t").devices[name]);
  });

  it("other bad config lines are refused with one plain line", () => {
    refuses(null, /JSON object/);
    refuses(withCfg({ listen: { host: "127.0.0.1", port: 70000 } }), /port/);
    refuses(withCfg({ app_base_url: "ftp://x" }), /app_base_url/);
    refuses(withCfg({ state_dir: "" }), /state_dir/);
    refuses(withCfg({ devices: {} }), /at least one/);
    refuses(withCfg({ max_messages_per_second: 0 }), /max_messages_per_second/);
  });
});

describe("token hashing", () => {
  it("hashToken is sha256:<64 hex>, stable, and never equals the token", () => {
    const t = newToken();
    assert.match(hashToken(t), TOKEN_HASH);
    assert.equal(hashToken(t), hashToken(t));
    assert.ok(!hashToken(t).includes(t));
    assert.notEqual(newToken(), newToken());
  });
  it("tokenMatches accepts the token and nothing else", () => {
    assert.equal(tokenMatches("a-token", h), true);
    for (const bad of ["a-tokeN", "", undefined, null, 5, "x".repeat(500)]) assert.equal(tokenMatches(bad, h), false);
    assert.equal(tokenMatches("a-token", undefined), false);
    assert.equal(tokenMatches("", undefined), false);
  });
});
