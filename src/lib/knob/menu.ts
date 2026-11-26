// The knob menu of one case, built from the vocabulary (vocab.ts) and the case's record at request time. Every body comes from the page's own builders (bodies.ts).
// No vocabulary word is written here: names, units, rates, presets and chips are read from vocab.ts.

import type { AnaesRecord } from "@/lib/anaes-record/model";
import { bloodBody, entryLine, eventBody, eventsRow, fluidBody, lastStanding, lineBody, lossBody, problemBody, trayBodies, trayOf, drugEntry, type Body } from "@/lib/anaes-record/bodies";
import { ENTRIES, FLUID_QUICK, INFUSION_RATES, MORE_LINES, MORE_SURGICAL, nameCap, nameWords, OFFSETS_MIN, POSITIONS, PROBLEMS, trayLine, unitLabel, VOCAB_VERSION, type TrayItem } from "@/lib/anaes-record/vocab";
import { trayKeys } from "./mirror-map";
import type { AdjustNode, EntryNode, KnobBody, ListNode, Menu, Node, SectionNode } from "./types";

const T0 = "2000-01-01T00:00:00Z";
/** The prefix of a demo menu's case id. A colon is not allowed in a real case id, so the gateway refuses it. */
export const DEMO_PREFIX = "demo:";
const SENTINEL = 987654321;
const bodyOf = (list: Body[]): KnobBody => (list.length === 1 ? { entry: list[0] } : { entries: list });
const listOf = (body: KnobBody): Body[] => ("entries" in body ? body.entries : [body.entry]);
/** The stored line of a body, as the page words it ("Fentanyl 50 mcg"); a pair reads "A + B". */
export const lineOfBody = (body: KnobBody): string => listOf(body).map((entry) => entryLine({ id: "k", t: T0, made_at: T0, by: "knob", ...(entry as object) } as never, T0)).join(" + ");
/** A tray item the knob may offer: a dose that is a finite number above 0 and a unit that is text, for the drug and for the second drug of a pair.
 *  The page keeps such an item as it is; the knob leaves it out, because it would store an entry with no dose or a wrong one. */
const usable = (item: TrayItem): boolean => {
  const good = (d: { dose: number; unit: string }) => typeof d.dose === "number" && Number.isFinite(d.dose) && d.dose > 0 && typeof d.unit === "string" && d.unit.trim() !== "";
  return good(item) && (!item.also || good(item.also));
};
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const entryNode = (id: string, label: string, body: Body | Body[]): EntryNode => { const b = bodyOf(Array.isArray(body) ? body : [body]); return { kind: "entry", id, label, line: lineOfBody(b), body: b }; };

/** The tray dose times 0.25, 0.5, 0.75, 1, 1.5 and 2, each rounded to a step of 10^floor(log10(dose)) / 4 (25 mg: 2.5; 2.5 mg: 0.25; 100 mcg: 25; 1 mg: 0.25).
 *  Values of 0 or less and duplicates are dropped, the list is ascending, and the exact tray dose is always in it. A dose that is not a number above 0 gives no options. */
export function doseOptions(dose: number): { options: number[]; index: number } {
  if (typeof dose !== "number" || !Number.isFinite(dose) || dose <= 0) return { options: [], index: -1 };
  let power = Math.floor(Math.log10(dose));
  if (10 ** (power + 1) <= dose) power += 1; // log10 of an exact power of ten can fall just below it
  const step = 10 ** power / 4;
  const round = (value: number) => Number((Math.round(value / step + 1e-9) * step).toPrecision(12));
  const options = [...new Set([...[0.25, 0.5, 0.75, 1.5, 2].map((k) => round(dose * k)), dose])].filter((v) => v > 0).sort((a, b) => a - b);
  return { options, index: options.indexOf(dose) };
}

const adjustNode = (id: string, label: string, body: Body[], field: AdjustNode["field"], options: number[], index: number, unit_label: string): AdjustNode => {
  const sentinel = body.map((entry, i) => (i === 0 ? { ...entry, [field]: SENTINEL } : entry));
  return { kind: "adjust", id, label, body: bodyOf(body), field, options, index, unit_label, line_template: lineOfBody(bodyOf(sentinel)).replace(String(SENTINEL), "{v}") };
};

function drugNode({ item, key }: { item: TrayItem; key: string }): Node {
  if (item.infusion) {
    const rates = INFUSION_RATES[item.name] ?? [item.dose];
    const u = unitLabel(item.unit);
    return {
      kind: "list", id: `drug:${key}`, label: `${nameCap(item.name)} infusion`,
      // Stop first: after "‹ Back" the first item is the most common one, and a running infusion is stopped as often as it is started.
      children: [
        entryNode(`drug:${key}:stop`, "Stop", drugEntry(item, "stop")),
        ...rates.map((rate) => entryNode(`drug:${key}:start:${rate}`, `Start at ${rate} ${u}`, drugEntry(item, "infusion_start", rate))),
        ...rates.map((rate) => entryNode(`drug:${key}:rate:${rate}`, `Change rate to ${rate} ${u}`, drugEntry(item, "rate_change", rate))),
      ],
    };
  }
  const { options, index } = doseOptions(item.dose);
  return adjustNode(`drug:${key}`, trayLine(item), trayBodies(item), "dose", options, index, unitLabel(item.unit));
}

/** The running total of a loss entry: the last one that stands (0 when none). */
const validTotal = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
/** A total that is not a finite number of 0 or more (a damaged file: text, null, a negative) is ignored, never multiplied or added to. */
const lastTotal = (record: AnaesRecord, entry: string) => {
  const found = lastStanding(record, (e) => e.entry === entry && validTotal(e.volume_ml));
  return found && validTotal(found.volume_ml) ? found.volume_ml : 0;
};

function totalNode(record: AnaesRecord, entry: "estimated_blood_loss" | "urine_output", label: string): AdjustNode {
  const from = lastTotal(record, entry);
  // The last total itself (index 0), then the next multiples of 50: a total of 333 gives 333, 350, 400 ... (60 steps), never 383, 433.
  const options = [from, ...Array.from({ length: 60 }, (_, i) => (Math.floor(from / 50) + 1 + i) * 50)];
  return adjustNode(`loss:${entry}`, label, [lossBody(entry, from)], "volume_ml", options, 0, unitLabel("ml"));
}

const list = (id: string, label: string, children: Node[]): ListNode => ({ kind: "list", id, label, children });
const section = (id: string, label: string, icon: string, children: Node[], direct?: true): SectionNode => ({ kind: "section", id, label, icon, children, ...(direct ? { direct } : {}) });

/** `demo`: the menu of an offline demo (a baked fixture). Its caseId is prefixed "demo:" and the menu says demo: true; the gateway refuses such a case id, so a demo menu can never store. */
export function buildMenu(caseId: string, caseLabel: string, record: AnaesRecord, opts: { demo?: boolean; tech?: Parameters<typeof eventsRow>[1] & Parameters<typeof trayOf>[0]["tech"] } = {}): Menu {
  // Events, most common first: Induction, Airway in, Incision, Airway out (Extubation), then the rest (Tourniquet). The members, groups and labels come from eventsRow (bodies.ts), as on the page.
  const KNOB_ORDER = ["induction", "airway-in", "incision", "airway-out", "tourniquet"];
  const events: Node[] = eventsRow(record, opts.tech)
    .sort((a, b) => KNOB_ORDER.indexOf(a.id) - KNOB_ORDER.indexOf(b.id))
    .map((item): Node => item.body
      ? entryNode(`event:${item.id}`, item.label, item.body)
      : list(`event:${item.id}`, item.label, (item.choices ?? []).map((c) => entryNode(`event:${String(c.body.entry)}`, c.label, c.body))));
  // HOME RING, fixed order (index 0 = Drugs; the ring wraps; a turn to the right goes down this list). Every Home entry is a section with an icon (Tabler icon name).
  // This is the only place the order is set; nav.ts shows the menu as it comes.
  // Keys over the whole tray, as the During tab draws it, then the unusable items are left out: the key of an item does not depend on what the knob omits.
  const trayItems = trayOf({ record, ...(opts.tech ? { tech: opts.tech } : {}) }).items;
  const keys = trayKeys(trayItems);
  const home: SectionNode[] = [
    section("drugs", "Drugs", "pill", trayItems.map((item, i) => ({ item, key: keys[i] ?? item.name })).filter(({ item }) => usable(item)).map(drugNode)),
    section("case", "Case", "clipboard-list", [{ kind: "case" }, { kind: "last" }]),
    section("blood", "Blood", "droplet", ENTRIES.blood.map((entry) => entryNode(`blood:${entry}`, `${cap(nameWords(entry))} 1 unit`, bloodBody(entry, 1)))),
    section("problem", "Problem", "alert-triangle", PROBLEMS.map((pick) => entryNode(`problem:${pick}`, cap(pick), problemBody(pick)))),
    section("position", "Position", "bed", POSITIONS.map((entry) => entryNode(`position:${entry}`, cap(nameWords(entry)), eventBody(entry, "position")))),
    section("fluids", "Fluids", "bottle", FLUID_QUICK.map((q, i) => entryNode(`fluid:${i}`, `${nameCap(q.name)} ${q.volume_ml} mL ${q.status}`, fluidBody(q)))),
    section("urine", "Urine total", "flask", [totalNode(record, "urine_output", "Urine total")], true),
    section("bloodloss", "Blood loss", "ripple", [totalNode(record, "estimated_blood_loss", "Blood loss total")], true),
    section("events", "Events", "flag", [
      ...events,
      list("more", "More", [
        ...MORE_SURGICAL.map((entry) => entryNode(`more:${entry}`, cap(nameWords(entry)), eventBody(entry, "surgical"))),
        ...MORE_LINES.map((entry) => entryNode(`more:${entry}`, cap(nameWords(entry)), lineBody(entry))),
      ]),
    ]),
  ];
  return { v: 2, vocab_version: VOCAB_VERSION, ...(opts.demo ? { demo: true as const } : {}), caseId: opts.demo ? `${DEMO_PREFIX}${caseId}` : caseId, case: { label: caseLabel }, offsets: OFFSETS_MIN, ...(record.signed ? { signed: true as const } : {}), home };
}
