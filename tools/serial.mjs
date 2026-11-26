// Minimal serial port for Node (no native module): stty + one non-blocking fd polled every 10 ms.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";

export class Port extends EventEmitter {
  constructor(path = "/dev/ttyACM0") {
    super();
    execFileSync("stty", ["-F", path, "115200", "raw", "-echo", "-echoe", "-echok", "-crtscts", "-hupcl"]);
    this.fd = fs.openSync(path, fs.constants.O_RDWR | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY);
    this.buf = "";
    this.closed = false;
    this.chunk = Buffer.alloc(8192);
    this.timer = setInterval(() => this.pump(), 10);
  }
  pump() {
    if (this.closed) return;
    for (;;) {
      let n = 0;
      try { n = fs.readSync(this.fd, this.chunk, 0, this.chunk.length, null); } catch (e) { if (e.code === "EAGAIN") return; this.emit("error", e); return; }
      if (n <= 0) return;
      this.buf += this.chunk.toString("utf8", 0, n);
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) { const line = this.buf.slice(0, i).replace(/\r$/, ""); this.buf = this.buf.slice(i + 1); this.emit("line", line); }
    }
  }
  write(line) {
    const b = Buffer.from(line + "\n", "utf8"); let off = 0; const end = Date.now() + 5000;
    while (off < b.length && Date.now() < end) { try { off += fs.writeSync(this.fd, b, off); } catch (e) { if (e.code !== "EAGAIN") throw e; } }
  }
  close() { if (this.closed) return; this.closed = true; clearInterval(this.timer); try { fs.closeSync(this.fd); } catch {} }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
