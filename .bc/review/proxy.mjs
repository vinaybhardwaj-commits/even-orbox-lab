// A TCP proxy between the gateway and the app: see each request leave, freeze the way, drop an answer (onDropped runs when the app has answered), delay one request.
import net from "node:net";
export async function startProxy(port, appPort, hooks = {}) {
  const held = []; let frozen = false;
  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    const app = net.connect({ port: appPort, host: "127.0.0.1", allowHalfOpen: true });
    const c = { client, app, dropAnswer: false };
    app.setNoDelay(true); client.setNoDelay(true);
    const toApp = (fn) => { if (frozen) held.push(fn); else fn(); };
    let chain = Promise.resolve();
    client.on("data", (d) => { const text = d.toString("utf8"); chain = chain.then(async () => { await hooks.onRequest?.(text, c, state); toApp(() => app.write(d)); }); });
    client.on("end", () => { chain = chain.then(() => toApp(() => app.end())); });
    client.on("close", () => { chain = chain.then(() => toApp(() => app.end())); });
    client.on("error", () => undefined);
    let back = Promise.resolve(); // answers and the end of the connection keep their order, also when an answer is held up
    app.on("data", (d) => {
      if (c.dropAnswer) { if (!c.dropped) { c.dropped = true; void hooks.onDropped?.(d.toString("utf8"), c, state); } return; }
      const pass = () => { if (!client.destroyed) client.write(d); };
      if (!hooks.onAnswer) { pass(); return; }
      back = back.then(() => hooks.onAnswer(d.toString("utf8"), c, state)).then((ok) => { if (ok !== false) pass(); });
    });
    app.on("end", () => { back = back.then(() => client.end()); }); app.on("error", () => client.destroy());
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const state = { freeze() { frozen = true; }, thaw() { frozen = false; for (const fn of held.splice(0)) fn(); }, close: () => { server.close(); } };
  return state;
}
export const isAdd = (text) => text.includes('"action":"add"');
