import { NextResponse } from "next/server";
import { activeOf, allowedOts, hostAllowed, otShaped } from "@/lib/knob/active";
import { knownCaseId, readRecord } from "@/lib/anaes-record/store";
import { readCase } from "@/lib/read-case";
import { techniqueOf } from "@/lib/anaes-record/technique";
import { buildMenu } from "@/lib/knob/menu";
import { indexMenu, isSectionId } from "@/lib/knob/mirror-map";
import { knobDevices } from "../active/knobs";
import { current, put, type Cursor } from "./store";

export const dynamic = "force-dynamic";

const reply = (error: string, status: number) => NextResponse.json({ error }, { status });
const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY = 4096;
const SCREENS = ["home", "list", "confirm", "offset", "saved", "no_case"] as const;
const OFFSETS = [0, 2, 5, 10] as const;

/** The menu index of a case (node id -> node, parent, section), kept with the record's rev: a changed rev (a drug added, an entry saved) drops it. */
type Index = ReturnType<typeof indexMenu>;
const menus = new Map<string, { rev: number; index: Index }>();
async function menuIndex(caseId: string): Promise<Index> {
  const record = await readRecord(caseId);
  const held = menus.get(caseId);
  if (held && held.rev === record.rev) return held.index;
  const tech = techniqueOf(await readCase(caseId), record);
  const index = indexMenu(buildMenu(caseId, "case", record, { tech }));
  if (menus.size > 50) menus.clear();
  menus.set(caseId, { rev: record.rev, index });
  return index;
}

/** The body as text, never more than MAX_BODY bytes: Content-Length first, then the bytes counted as they arrive (a longer body is refused without reading the rest). null: too long. */
async function readCapped(request: Request): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY)) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { void reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const short = (v: unknown, n: number): v is string => typeof v === "string" && v.length > 0 && v.length <= n;

/** GET ?ot=: the cursor now, { ot, cursor: { caseId, device, ...cursor } | null } (the polling fallback of the stream). */
export async function GET(request: Request) {
  if (!hostAllowed(request.headers.get("host"))) return reply("That request is not allowed from there.", 403);
  const ot = (new URL(request.url).searchParams.get("ot") ?? "").toUpperCase();
  if (!otShaped(ot)) return reply("Give the OT to read.", 400);
  try {
    const held = await current(ot);
    return NextResponse.json({ ot, cursor: held ? { caseId: held.caseId, device: held.device, ...held.cursor } : null }, { headers: NO_STORE });
  } catch { return reply("The cursor could not be read just now.", 500); }
}

/** POST { ot, device, caseId, cursor, at }: the knob's place, from the gateway (or the simulator). Display only: nothing is stored on disk or in the record. */
export async function POST(request: Request) {
  if (!hostAllowed(request.headers.get("host"))) return reply("That request is not allowed from there.", 403);
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return reply("Send JSON.", 415);
  const origin = request.headers.get("origin");
  if (origin !== null) { let same = false; try { same = new URL(origin).host === request.headers.get("host"); } catch { /* not a URL */ } if (!same) return reply("That request is not allowed from there.", 403); }
  let text: string | null;
  try { text = await readCapped(request); } catch { return reply("The request could not be read.", 400); }
  if (text === null) return reply("That message is too long.", 413);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return reply("The request could not be read.", 400); }
  if (!isObject(body)) return reply("Give the OT, the knob and the cursor.", 400);
  const rawOt = body.ot;
  if (!otShaped(rawOt)) return reply("Give the OT.", 400);
  const ot = rawOt.toUpperCase();
  if (!allowedOts().includes(ot)) return reply("That OT is not on the list.", 400);
  if (!short(body.device, 32)) return reply("Give the knob.", 400);
  if (body.at !== undefined && !(typeof body.at === "number" ? Number.isFinite(body.at) : short(body.at, 40))) return reply("The time is not valid.", 400);
  const c = body.cursor;
  if (!isObject(c)) return reply("Give the cursor.", 400);
  const screen = SCREENS.find((s) => s === c.screen);
  if (!screen) return reply("The screen is not valid.", 400);
  if (typeof c.seq !== "number" || !Number.isSafeInteger(c.seq) || c.seq < 0) return reply("The sequence number is not valid.", 400);
  const caseId = body.caseId;
  if (caseId !== null && !short(caseId, 120)) return reply("Give the case, or null for no case.", 400);
  if (caseId === null && screen !== "no_case") return reply("Give the case.", 400);
  // Section: one of the nine (null only on the no-case screen). Path and item: node ids; value: a finite number or null; offset: 0, 2, 5 or 10.
  const rawSection = c.section === null || c.section === undefined ? null : c.section;
  if (rawSection === null ? screen !== "no_case" : !isSectionId(rawSection)) return reply("The section is not valid.", 400);
  const section: string | null = rawSection === null ? null : String(rawSection);
  if (c.path !== undefined && (!Array.isArray(c.path) || c.path.length > 8 || !c.path.every((p) => short(p, 120)))) return reply("The path is not valid.", 400);
  const path = (c.path ?? []) as string[];
  const item = c.item === undefined ? null : c.item;
  if (item !== null && !short(item, 120)) return reply("The item is not valid.", 400);
  const value = c.value === undefined ? null : c.value;
  if (value !== null && !(typeof value === "number" && Number.isFinite(value))) return reply("The value is not valid.", 400);
  const unit = c.unit === undefined || c.unit === null ? null : typeof c.unit === "string" && c.unit.length <= 24 ? c.unit : false;
  if (unit === false) return reply("The unit is not valid.", 400);
  const offsetMin = c.offsetMin === undefined ? 0 : OFFSETS.find((n) => n === c.offsetMin);
  if (offsetMin === undefined) return reply("The time offset is not valid.", 400);

  try {
    const devices = await knobDevices();
    if (devices[ot] !== body.device) return reply("That knob is not the knob of this OT.", 403);
    if (caseId !== null) {
      // Only the OT's active case is mirrored: a message for any other case is dropped.
      if ((await activeOf(ot)) !== caseId || !(await knownCaseId(caseId))) return reply("That case is not the active case of this OT.", 409);
      const known = await menuIndex(caseId);
      if (path.some((p) => !known.has(p)) || (item !== null && !known.has(item))) return reply("The path or the item is not in the menu of this case.", 400);
      // The value, the unit and the section must be the ones the item offers: a dose or total from its options, the unit of its label, the section it is in.
      const held = item === null ? undefined : known.get(item);
      if (held) {
        if (section !== held.section) return reply("The section is not the section of the item.", 400);
        const adjust = held.node.kind === "adjust" ? held.node : null;
        if (value !== null && !(adjust && adjust.options.includes(value))) return reply("The value is not one the item offers.", 400);
        if (unit !== null && !(adjust && unit === adjust.unit_label)) return reply("The unit is not the unit of the item.", 400);
      } else if (value !== null || unit !== null) return reply("A value or a unit needs an item.", 400);
    }
    const cursor: Cursor = { seq: c.seq, screen, section, path, item, value, unit, offsetMin };
    const kept = put({ ot, device: body.device, caseId, cursor, receivedAt: Date.now() });
    return NextResponse.json({ ok: true, ...(kept ? {} : { ignored: "older" }) }, { headers: NO_STORE });
  } catch { return reply("The cursor could not be kept just now.", 500); }
}
