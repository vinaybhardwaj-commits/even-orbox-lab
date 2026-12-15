// Sets the shared password for the public listener. Reads the password from stdin (no echo on a terminal), prints nothing about it.
// Usage: node surgeon2/set-password.mjs        (type the password, press Enter)
//        printf '%s' "$PW" | node surgeon2/set-password.mjs
// Writes ~/.secrets/surgeon2-gate.env (mode 600) with GATE_SALT and GATE_HASH (scrypt, 32 bytes). Override the path with GATE_FILE.
import { randomBytes, scryptSync } from "node:crypto";
import { mkdirSync, writeFileSync, renameSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
const FILE = process.env.GATE_FILE ?? join(homedir(), ".secrets/surgeon2-gate.env");
const readPw = () => new Promise((ok) => {
  const si = process.stdin; let buf = "";
  if (si.isTTY) { process.stderr.write("Password (not shown): "); si.setRawMode(true); }
  si.setEncoding("utf8"); si.resume();
  si.on("data", (d) => {
    if (!si.isTTY) { buf += d; return; }
    for (const ch of d) { if (ch === "\r" || ch === "\n") { si.setRawMode(false); si.pause(); process.stderr.write("\n"); return ok(buf); } else if (ch === "\u0003") process.exit(1); else if (ch === "\u007f") buf = buf.slice(0, -1); else buf += ch; }
  });
  si.on("end", () => ok(buf));
});
const pw = (await readPw()).replace(/\r?\n$/, "");
if (pw.length < 8 || pw.length > 200) { console.error("Password must be 8 to 200 characters. Nothing written."); process.exit(1); }
const salt = randomBytes(16).toString("hex"), hash = scryptSync(pw.normalize("NFC"), Buffer.from(salt, "hex"), 32).toString("hex");
mkdirSync(dirname(FILE), { recursive: true, mode: 0o700 });
const tmp = FILE + ".tmp"; writeFileSync(tmp, `GATE_SALT=${salt}\nGATE_HASH=${hash}\n`, { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, FILE);
console.log("Password set. Old logins stop working. File:", FILE);
