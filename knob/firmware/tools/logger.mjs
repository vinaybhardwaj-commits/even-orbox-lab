// Holds the bedside logger (bvt_logger.py) STOPped while this process owns the knob's serial port. Never kills it.
// holdLogger() throws when a logger exists and cannot be stopped, so the caller refuses to run. A detached watchdog resumes it even if this process is killed.
import fs from "node:fs";
import { spawn } from "node:child_process";

export function holdLogger() {
  let pid = null;
  for (const d of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try { if (fs.readFileSync(`/proc/${d}/cmdline`, "utf8") === "venv/bin/python\0bvt_logger.py\0") pid = Number(d); } catch { /* gone */ }
  }
  if (!pid) { console.log("logger: not running, nothing to hold"); return { pid: null, release() {} }; }
  const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
  console.log(`logger: pid=${pid} cwd=${cwd} -> STOP`);
  process.kill(pid, "SIGSTOP");
  const st = () => fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0];
  let state = st();
  for (let i = 0; i < 50 && state !== "T"; i++) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); state = st(); }  // signal delivery is asynchronous
  if (state !== "T") { try { process.kill(pid, "SIGCONT"); } catch {} throw new Error("the logger could not be stopped: refusing to open the serial port"); }
  spawn("sh", ["-c", `while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; grep -q bvt_logger /proc/${pid}/cmdline 2>/dev/null && kill -CONT ${pid}`], { detached: true, stdio: "ignore" }).unref();
  let done = false;
  const release = () => {
    if (done) return; done = true;
    try { process.kill(pid, "SIGCONT"); const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0]; console.log(`logger: resumed, state ${s}`); } catch { /* gone */ }
  };
  process.on("exit", release);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { release(); process.exit(130); });
  return { pid, release };
}
