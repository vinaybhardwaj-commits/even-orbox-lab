import { hostAllowed, otShaped } from "@/lib/knob/active";
import { current, subscribe, type Held } from "../store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEARTBEAT_MS = 15000;
const WATCH_MS = 1000;

/** GET ?ot=[&caseId=]: server-sent events. The current cursor at once ({ cursor: ... | null }), then each change, a heartbeat comment every 15 s.
 *  When the OT's active case moves away from the case of the cursor (the knob is released), the cursor is dropped within a second. With caseId, only that case's cursor is sent. */
export async function GET(request: Request) {
  if (!hostAllowed(request.headers.get("host"))) return Response.json({ error: "That request is not allowed from there." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const ot = (params.get("ot") ?? "").toUpperCase();
  const only = params.get("caseId");
  if (!otShaped(ot)) return Response.json({ error: "Give the OT to read." }, { status: 400 });
  const enc = new TextEncoder();
  let stop: () => void = () => undefined;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let last = "";
      const send = (text: string) => { if (closed) return; try { controller.enqueue(enc.encode(text)); } catch { stop(); } };
      const emit = (held: Held | null) => {
        const shown = held && (only === null || held.caseId === only) ? { caseId: held.caseId, device: held.device, ...held.cursor } : null;
        const data = JSON.stringify({ cursor: shown });
        // The same "nothing" twice is not sent again; every cursor message is (a change of the cursor is the point).
        if (shown === null && last === data) return;
        last = data;
        send(`data: ${data}\n\n`);
      };
      const unsub = subscribe(ot, emit);
      const beat = setInterval(() => send(": heartbeat\n\n"), HEARTBEAT_MS);
      // The knob released (or the active case moved): current() drops a cursor whose case is no longer the OT's active case.
      const watch = setInterval(() => { void current(ot).then((held) => { if (!held) emit(null); }).catch(() => undefined); }, WATCH_MS);
      stop = () => { if (closed) return; closed = true; unsub(); clearInterval(beat); clearInterval(watch); try { controller.close(); } catch { /* closed */ } };
      request.signal.addEventListener("abort", stop);
      send("retry: 1000\n\n");
      try { emit(await current(ot)); } catch { emit(null); }
    },
    cancel() { stop(); },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" } });
}
