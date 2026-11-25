// Test helper: strips the /research/Surgery prefix like the Vercel rewrite does, then forwards to the origin. Usage: node proxy.mjs <listen port> <origin port>
import http from "node:http";
const [lp, op] = process.argv.slice(2).map(Number);
http.createServer((req, res) => {
  const m = /^\/research\/Surgery(\/.*)?(\?.*)?$/.exec(req.url.replace(/^([^?]*)(\?.*)?$/, (_, a, b) => a + (b ?? "")));
  if (!m) { res.writeHead(404); return res.end("no"); }
  const u = new URL(req.url, "http://x"); const path = u.pathname.replace(/^\/research\/Surgery/, "") || "/";
  const p = http.request({ host: "127.0.0.1", port: op, path: path + u.search, method: req.method, headers: { ...req.headers, "x-forwarded-for": "9.9.9.9" } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  req.pipe(p); p.on("error", () => { res.writeHead(502); res.end(); });
}).listen(lp, "127.0.0.1");
