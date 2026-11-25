import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** The stored form of a device token: "sha256:" and 64 hex digits. Tokens are 32 random bytes, so one SHA-256 round is enough (no password stretching is needed). */
export const TOKEN_HASH = /^sha256:[0-9a-f]{64}$/;

export const hashToken = (token: string): string => `sha256:${createHash("sha256").update(token, "utf8").digest("hex")}`;

/** A new device token: 32 random bytes, base64url. Shown once; only its hash is kept. */
export const newToken = (): string => randomBytes(32).toString("base64url");

/** True when `token` hashes to `stored`. The work is the same for an unknown device (`stored` undefined), and the compare is constant time. */
export function tokenMatches(token: unknown, stored: string | undefined): boolean {
  const text = typeof token === "string" && token.length > 0 && token.length <= 200 ? token : "";
  const given = Buffer.from(hashToken(text));
  const want = Buffer.from(stored ?? hashToken("\u0000no-such-device"));
  const same = given.length === want.length && timingSafeEqual(given, want);
  return same && stored !== undefined && text !== "";
}
