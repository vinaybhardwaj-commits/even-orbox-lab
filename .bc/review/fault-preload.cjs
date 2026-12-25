// Loaded before the built app (node --require). While the file named in RV_FAULT exists, the next matching file operation meets the fault that the file names; the file is removed when it strikes.
//   kill          the process dies in place of the append to the history
//   enospc        the append to the history fails once
//   half          half of the history line is written, then the process dies
//   torn          half of the history line is written, then the append fails (the process lives)
//   second        the rename of the case file fails once (after the history line was written)
//   second-kill   the process dies in place of the rename of the case file
//   fail-record   the next write of a record file fails once
//   hang-read     the next read of a record file never settles
//   hang-write    the next write of a record file never settles
//   hang-history  the next read of the history never settles
//   hang-append   the next append to the history never settles
const fsp = require("node:fs/promises"); const fs = require("node:fs");
const real = { appendFile: fsp.appendFile, rename: fsp.rename, readFile: fsp.readFile, writeFile: fsp.writeFile };
const never = () => new Promise(() => undefined);
const full = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
/** The fault that waits, when it is one of `kinds`; it is used up. */
function strike(...kinds) {
  const flag = process.env.RV_FAULT;
  if (!flag || !fs.existsSync(flag)) return null;
  const kind = fs.readFileSync(flag, "utf8").trim();
  if (!kinds.includes(kind)) return null;
  fs.rmSync(flag); return kind;
}
const die = async () => { process.kill(process.pid, "SIGKILL"); await never(); };
const isHistory = (file) => String(file).endsWith("knob-active-audit.jsonl"), isRecord = (file) => /anaes-record-[^/]*\.json/.test(String(file));
fsp.appendFile = async function (file, data, ...rest) {
  const kind = isHistory(file) ? strike("kill", "enospc", "half", "torn", "hang-append") : null;
  if (kind === "enospc") throw full();
  if (kind === "half" || kind === "torn") fs.appendFileSync(file, String(data).slice(0, Math.floor(String(data).length / 2)));
  if (kind === "torn") throw full();
  if (kind === "hang-append") return never();
  if (kind) return die();
  return real.appendFile.call(this, file, data, ...rest);
};
fsp.rename = async function (from, to, ...rest) {
  const kind = String(to).endsWith("knob-active-cases.json") ? strike("second", "second-kill") : null;
  if (kind === "second") throw full();
  if (kind) return die();
  return real.rename.call(this, from, to, ...rest);
};
fsp.readFile = async function (file, ...rest) {
  if (isRecord(file) && strike("hang-read")) return never();
  if (isHistory(file) && strike("hang-history")) return never();
  return real.readFile.call(this, file, ...rest);
};
fsp.writeFile = async function (file, ...rest) {
  if (isRecord(file) && strike("fail-record")) throw full();
  if (isRecord(file) && strike("hang-write")) return never();
  return real.writeFile.call(this, file, ...rest);
};
