#!/usr/bin/env python3
"""knob-relay: a plain TCP relay (stdlib only). TLS passes through untouched: no termination, no payload read, no payload log.
Usage: knob-relay.py --listen IP --port N --upstream HOST:PORT --allow CIDR [--allow CIDR ...]
         [--max 8] [--max-per-ip 2] [--first-byte 5] [--idle 120]
Limits: --max connections in total, --max-per-ip per source address, a connection that sends no byte within --first-byte seconds of accept is closed,
and one with no traffic in either direction for --idle seconds is closed.
Logs: connects and disconnects (peer, byte counts); refused connections only as one summary line per minute (count and top sources).
If the listen address is missing (DHCP change, link down) the relay waits and retries (5 s, 30 s, then every 5 min) and logs once per change; it does not exit."""
import argparse, asyncio, collections, ipaddress, signal, sys, time

def log(msg):
    print(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {msg}", flush=True)

async def pipe(r, w, state, idle, first_byte, count):
    """Copy r to w. state: shared dict with 'last' (monotonic time of the last byte either way) and 'seen' (any byte from the client yet)."""
    try:
        while True:
            limit = idle if (state["seen"] or not first_byte) else first_byte
            try:
                data = await asyncio.wait_for(r.read(16384), limit)
            except asyncio.TimeoutError:
                if not state["seen"] and first_byte:
                    break                                   # nothing from the client within the first-byte deadline
                if time.monotonic() - state["last"] >= idle:
                    break                                   # idle in both directions
                continue
            if not data:
                break
            state["last"] = time.monotonic()
            if first_byte:
                state["seen"] = True
            count[0] += len(data)
            w.write(data)
            await w.drain()
    except (ConnectionError, OSError):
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
    ap.add_argument("--max-per-ip", type=int, default=2)
    ap.add_argument("--first-byte", type=float, default=5)
    ap.add_argument("--idle", type=float, default=120)
    ap.add_argument("--backoff", default="5,30,300", help="bind retry delays in seconds")
    a = ap.parse_args()
    if a.listen in ("0.0.0.0", "::", ""):
        sys.exit("refusing to listen on a wildcard address")
    nets = [ipaddress.ip_network(c, strict=False) for c in a.allow]
    uhost, uport = a.upstream.rsplit(":", 1)
    uport = int(uport)
    delays = [float(x) for x in a.backoff.split(",")]
    active = [0]
    per_ip = collections.Counter()
    refused = collections.Counter()

    def refuse(ip):
        refused[ip] += 1

    async def handle(cr, cw):
        peer = cw.get_extra_info("peername")
        src = peer[0]
        try:
            ip = ipaddress.ip_address(src)
        except Exception:
            cw.close(); return
        if not any(ip in n for n in nets):
            refuse(src); cw.close(); return
        if active[0] >= a.max or per_ip[src] >= a.max_per_ip:
            refuse(src); cw.close(); return
        active[0] += 1; per_ip[src] += 1
        up = [0]; down = [0]
        state = {"last": time.monotonic(), "seen": False}
        log(f"connect {src}:{peer[1]} ({active[0]} open)")
        uw = None
        try:
            try:
                ur, uw = await asyncio.wait_for(asyncio.open_connection(uhost, uport), 5)
            except Exception as e:
                log(f"upstream unreachable for {src}: {type(e).__name__}")
                cw.close(); return
            await asyncio.gather(pipe(cr, uw, state, a.idle, a.first_byte, up), pipe(ur, cw, state, a.idle, 0, down))
        finally:
            active[0] -= 1; per_ip[src] -= 1
            if per_ip[src] <= 0: del per_ip[src]
            log(f"disconnect {src}:{peer[1]} up={up[0]}B down={down[0]}B ({active[0]} open)")

    async def summary():
        while True:
            await asyncio.sleep(60)
            if refused:
                total = sum(refused.values())
                top = ", ".join(f"{k} x{v}" for k, v in refused.most_common(3))
                log(f"refused {total} connection(s) in the last minute from {len(refused)} source(s): {top}")
                refused.clear()
    asyncio.get_running_loop().create_task(summary())

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for s in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(s, stop.set)
    server = None; fails = 0; last_err = None
    while not stop.is_set():
        try:
            server = await asyncio.start_server(handle, a.listen, a.port, backlog=16)
        except OSError as e:
            err = f"{type(e).__name__} errno {e.errno}"
            delay = delays[min(fails, len(delays) - 1)]
            if err != last_err or fails < len(delays):
                log(f"cannot listen on {a.listen}:{a.port} ({err}); retrying in {int(delay)} s")
            last_err = err; fails += 1
            try:
                await asyncio.wait_for(stop.wait(), delay)
            except asyncio.TimeoutError:
                pass
            continue
        if last_err or fails:
            log(f"listen address is back after {fails} failed attempt(s)")
        last_err = None; fails = 0
        log(f"listening on {a.listen}:{a.port} -> {a.upstream}, allow {','.join(a.allow)}, max {a.max}, per-ip {a.max_per_ip}, first byte {a.first_byte:g}s, idle {a.idle:g}s")
        await stop.wait()
    if server:
        server.close()

asyncio.run(main())
