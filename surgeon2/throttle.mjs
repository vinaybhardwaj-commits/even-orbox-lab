// Wrong-password limits. Per client (address from X-Forwarded-For or the socket) and one global limit that depends on no header.
// A lock refuses every attempt, also with the right password.
export function createThrottle({ windowMs = 600000, maxClient = 5, maxGlobal = 30, maxClients = 10000, now = Date.now } = {}) {
  const clients = new Map(); const g = { fails: [], until: 0 };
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
      clients.set(c, v); if (clients.size > Math.min(maxClients, 1000)) prune(t);
    },
    ok(c) { clients.delete(c); },
    size: () => clients.size,
  };
}
