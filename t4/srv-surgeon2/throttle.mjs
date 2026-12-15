// Wrong-password limits. Per client (address from X-Forwarded-For or the socket) and one global limit that depends on no header.
// A lock refuses every attempt, also with the right password.
import { readFileSync, writeFileSync, renameSync, chmodSync } from "node:fs";
// With `file`, the state is kept on disk (mode 600), written on each wrong try and read at start, so a restart does not clear a lock.
export function createThrottle({ windowMs = 600000, maxClient = 5, maxGlobal = 30, maxClients = 10000, now = Date.now, file = null } = {}) {
  const clients = new Map(); const g = { fails: [], until: 0 };
  if (file) { try { const s = JSON.parse(readFileSync(file, "utf8")); Object.assign(g, { fails: s.global.fails.map(Number), until: Number(s.global.until) || 0 }); for (const [k, v] of s.clients.slice(-maxClients)) clients.set(String(k), { fails: v.fails.map(Number), until: Number(v.until) || 0 }); } catch { /* no file or unreadable: start empty */ } }
  const save = () => { if (!file) return; try { const tmp = file + ".tmp"; writeFileSync(tmp, JSON.stringify({ global: g, clients: [...clients] }), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, file); } catch { /* keep running; the memory state still holds */ } };
  const recent = (a, t) => a.filter((x) => t - x < windowMs);
  function prune(t) {
    for (const [k, v] of clients) { v.fails = recent(v.fails, t); if (!v.fails.length && v.until <= t) clients.delete(k); }
    while (clients.size > maxClients) clients.delete(clients.keys().next().value); // oldest entry first
  }
  return {
    globalLocked() { return g.until > now(); },
    locked(c) { const t = now(), v = clients.get(c); return g.until > t || !!(v && v.until > t); },
    failed(c) {
      const t = now(); g.fails = recent(g.fails, t); g.fails.push(t); if (g.fails.length >= maxGlobal) { g.until = t + windowMs; g.fails = []; }
      const v = clients.get(c) ?? { fails: [], until: 0 }; clients.delete(c); v.fails = recent(v.fails, t); v.fails.push(t);
      if (v.fails.length >= maxClient) { v.until = t + windowMs; v.fails = []; }
      clients.set(c, v); if (clients.size > Math.min(maxClients, 1000)) prune(t); save();
    },
    ok(c) { clients.delete(c); },
    size: () => clients.size,
  };
}
