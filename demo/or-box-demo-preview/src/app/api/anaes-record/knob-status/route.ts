import { NextResponse } from "next/server";
import { otShaped } from "@/lib/knob/active";
import { readRecord } from "@/lib/anaes-record/store";
import { listCases } from "@/lib/read-case";
import { gatewayDevice } from "@/lib/knob/gateway-status";
import { knobDevices } from "../active/knobs";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/** GET ?ot=: the knob of this OT. `lastEntryAt` is the time of the newest entry whose `from` is "knob:<device>:..." on any case (voided ones too: the knob was heard from).
 *  `gateway` is { linked, lastSeenAt } from the gateway's status endpoint, or null when it cannot be read (then `source` is "entries", else "gateway").
 *  Replies { ot, device | null, source, gateway, lastEntryAt: ISO | null }. */
export async function GET(request: Request) {
  const ot = (new URL(request.url).searchParams.get("ot") ?? "").toUpperCase();
  if (!otShaped(ot)) return NextResponse.json({ error: "Give the OT to read." }, { status: 400 });
  try {
    const device = (await knobDevices())[ot] ?? null;
    if (!device) return NextResponse.json({ ot, device: null, source: "entries", gateway: null, lastEntryAt: null }, { headers: NO_STORE });
    const gateway = await gatewayDevice(device);
    let newest = 0;
    for (const item of await listCases()) {
      const record = await readRecord(item.id);
      for (const entry of record.entries) {
        if (typeof entry.from !== "string" || !entry.from.startsWith(`knob:${device}:`)) continue;
        const at = Date.parse(entry.made_at);
        if (Number.isFinite(at) && at > newest) newest = at;
      }
    }
    return NextResponse.json({ ot, device, source: gateway ? "gateway" : "entries", gateway, lastEntryAt: newest ? new Date(newest).toISOString() : null }, { headers: NO_STORE });
  } catch { return NextResponse.json({ error: "The knob status could not be read just now." }, { status: 500 }); }
}
