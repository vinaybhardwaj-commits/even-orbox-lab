#!/usr/bin/env python3
"""knob-relay: a plain TCP relay (stdlib only). TLS passes through untouched: no termination, no payload read, no payload log.
Usage: knob-relay.py --listen IP --port N --upstream HOST:PORT --allow CIDR [--allow CIDR ...] [--max 8] [--idle 120]
Logs connects and disconnects (peer address, byte counts) and refusals only."""
import argparse, asyncio, ipaddress, signal, sys, time

def log(msg):
    print(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {msg}", flush=True)

async def pipe(r, w, idle, count):
    try:
        while True:
            data = await asyncio.wait_for(r.read(16384), idle)
            if not data:
                break
            count[0] += len(data)
            w.write(data)
            await w.drain()
    except (asyncio.TimeoutError, ConnectionError, OSError):
        pass
    finally:
        try:
            w.close()
        except Exception:
            pass

async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--listen", required=True)
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--upstream", required=True)
    ap.add_argument("--allow", action="append", required=True)
    ap.add_argument("--max", type=int, default=8)
    ap.add_argument("--idle", type=float, default=120)
    a = ap.parse_args()
    if a.listen in ("0.0.0.0", "::", ""):
        sys.exit("refusing to listen on a wildcard address")
    nets = [ipaddress.ip_network(c, strict=False) for c in a.allow]
    uhost, uport = a.upstream.rsplit(":", 1)
    uport = int(uport)
    active = [0]

    async def handle(cr, cw):
        peer = cw.get_extra_info("peername")
        try:
            ip = ipaddress.ip_address(peer[0])
        except Exception:
            cw.close(); return
        if not any(ip in n for n in nets):
            log(f"refused {peer[0]}: source not allowed"); cw.close(); return
        if active[0] >= a.max:
            log(f"refused {peer[0]}: {a.max} connections already open"); cw.close(); return
        active[0] += 1
        up = [0]; down = [0]
        log(f"connect {peer[0]}:{peer[1]} ({active[0]} open)")
        try:
            ur, uw = await asyncio.wait_for(asyncio.open_connection(uhost, uport), 5)
        except Exception as e:
            log(f"upstream unreachable for {peer[0]}: {type(e).__name__}")
            cw.close(); active[0] -= 1; return
        try:
            await asyncio.gather(pipe(cr, uw, a.idle, up), pipe(ur, cw, a.idle, down))
        finally:
            active[0] -= 1
            log(f"disconnect {peer[0]}:{peer[1]} up={up[0]}B down={down[0]}B ({active[0]} open)")

    server = await asyncio.start_server(handle, a.listen, a.port, backlog=16)
    log(f"listening on {a.listen}:{a.port} -> {a.upstream}, allow {','.join(a.allow)}, max {a.max}")
    loop = asyncio.get_running_loop()
    for s in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(s, server.close)
    async with server:
        try:
            await server.serve_forever()
        except asyncio.CancelledError:
            pass

asyncio.run(main())
