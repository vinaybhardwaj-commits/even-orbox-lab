import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { TOKEN_HASH } from "./token.js";

/** A device name as it appears in `from` and `by`: at most 16 characters. */
export const DEVICE_NAME = /^[a-z0-9-]{1,16}$/;

export type DeviceConfig = { tokenHash: string; ot: string | null };
/** An OT name as the app keeps it (the same shape as the app's active-case store). */
export const OT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/;

export type Config = {
  host: string;
  port: number;
  /** Paths of the certificate chain and the key (wss). Null in plain-ws mode. */
  tls: { certFile: string; keyFile: string } | null;
  /** Plain ws, for local tests only: refused unless `host` is a loopback address. */
  plainWs: boolean;
  appBaseUrl: string;
  /** device name -> { tokenHash: "sha256:<hex>" of its token, ot: the OT the knob is bound to, or null = never an active case }. */
  devices: Record<string, DeviceConfig>;
  stateDir: string;
  maxPerSecond: number;
};

export class ConfigError extends Error {}

export function isLoopback(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h === "::ffff:127.0.0.1") return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return !!m && [m[1], m[2], m[3]].every((part) => Number(part) <= 255);
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Checks the config (already parsed from JSON). Paths are relative to `baseDir`. Throws ConfigError with one plain line. */
export function parseConfig(raw: unknown, baseDir: string): Config {
  if (!isObject(raw)) throw new ConfigError("The config must be a JSON object.");
  const listen = raw.listen;
  if (!isObject(listen) || typeof listen.host !== "string" || !listen.host) throw new ConfigError("listen.host is required.");
  const port = listen.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError("listen.port must be a port number.");
  const plainWs = raw.plain_ws === true;
  const tls = raw.tls;
  if (plainWs && tls !== undefined) throw new ConfigError("Set either tls or plain_ws, not both.");
  if (plainWs && !isLoopback(listen.host)) throw new ConfigError("Plain ws is for local tests only: listen.host must be a loopback address.");
  let tlsPaths: Config["tls"] = null;
  if (!plainWs) {
    if (!isObject(tls) || typeof tls.cert !== "string" || typeof tls.key !== "string" || !tls.cert || !tls.key) throw new ConfigError("tls.cert and tls.key are required (or plain_ws for a loopback test).");
    tlsPaths = { certFile: resolve(baseDir, tls.cert), keyFile: resolve(baseDir, tls.key) };
  }
  if (typeof raw.app_base_url !== "string" || !/^https?:\/\/[^\s]+$/.test(raw.app_base_url)) throw new ConfigError("app_base_url must be an http(s) URL.");
  if (typeof raw.state_dir !== "string" || !raw.state_dir) throw new ConfigError("state_dir is required.");
  if (!isObject(raw.devices) || Object.keys(raw.devices).length === 0) throw new ConfigError("devices must list at least one device.");
  const devices: Record<string, DeviceConfig> = Object.create(null) as Record<string, DeviceConfig>;
  for (const [name, value] of Object.entries(raw.devices)) {
    if (!DEVICE_NAME.test(name)) throw new ConfigError("A device name is 1 to 16 characters of a-z, 0-9 and -.");
    // The old form (name -> "sha256:<hex>") is read as { tokenHash, ot: null }: such a knob is bound to no OT and never has an active case.
    const hash = isObject(value) ? value.tokenHash : value;
    if (typeof hash !== "string" || !TOKEN_HASH.test(hash)) throw new ConfigError("A device is given as a tokenHash (sha256:<64 hex>), never a plain token.");
    let ot: string | null = null;
    if (isObject(value) && value.ot !== undefined && value.ot !== null) {
      if (typeof value.ot !== "string" || !OT_NAME.test(value.ot)) throw new ConfigError("A device's ot is an OT name of 1 to 16 characters (a-z, A-Z, 0-9, _ and -), or null.");
      ot = value.ot;
    }
    devices[name] = { tokenHash: hash, ot };
  }
  const rate = raw.max_messages_per_second;
  if (rate !== undefined && (typeof rate !== "number" || !Number.isInteger(rate) || rate < 1 || rate > 100)) throw new ConfigError("max_messages_per_second must be 1 to 100.");
  return {
    host: listen.host,
    port,
    tls: tlsPaths,
    plainWs,
    appBaseUrl: raw.app_base_url.replace(/\/+$/, ""),
    devices,
    stateDir: resolve(baseDir, raw.state_dir),
    maxPerSecond: typeof rate === "number" ? rate : 5,
  };
}

export function loadConfig(path: string): Config {
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { throw new ConfigError("The config file could not be read as JSON."); }
  return parseConfig(parsed, dirname(resolve(path)));
}
