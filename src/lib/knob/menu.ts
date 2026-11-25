// The knob menu of one case, built from the vocabulary (vocab.ts) and the case's record at request time. Every body comes from the page's own builders (bodies.ts).
// No vocabulary word is written here: names, units, rates, presets and chips are read from vocab.ts.

import type { AnaesRecord } from "@/lib/anaes-record/model";
import { airwayButtons, airwayChoices, bloodBody, entryLine, eventBody, fluidBody, lastStanding, lineBody, lossBody, problemBody, tourniquetIsUp, trayBodies, trayOf, drugEntry, type Body } from "@/lib/anaes-record/bodies";
import { ENTRIES, FLUID_QUICK, INFUSION_RATES, MORE_LINES, MORE_SURGICAL, nameCap, nameWords, OFFSETS_MIN, POSITIONS, PROBLEMS, trayLine, unitLabel, VOCAB_VERSION, type TrayItem } from "@/lib/anaes-record/vocab";
import type { AdjustNode, EntryNode, KnobBody, ListNode, Menu, Node } from "./types";

const T0 = "2000-01-01T00:00:00Z";
const SENTINEL = 987654321;
const bodyOf = (list: Body[]): KnobBody => (list.length === 1 ? { entry: list[0] } : { entries: list });
const listOf = (body: KnobBody): Body[] => ("entries" in body ? body.entries : [body.entry]);
/** The stored line of a body, as the page words it ("Fentanyl 50 mcg"); a pair reads "A + B". */
export const lineOfBody = (body: KnobBody): string => listOf(body).map((entry) => entryLine({ id: "k", t: T0, made_at: T0, by: "knob", ...(entry as object) } as never, T0)).join(" + ");
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const entryNode = (id: string, label: string, body: Body | Body[]): EntryNode => { const b = bodyOf(Array.isArray(body) ? body : [body]); return { kind: "entry", id, label, line: lineOfBody(b), body: b }; };

/** 0.25x, 0.5x, 0.75x, 1x, 1.5x and 2x of the tray dose, two significant figures, unique, ascending. */
export function doseOptions(dose: number): { options: number[]; index: number } {
  const round = (value: number) => Number(value.toPrecision(2));
  const options = [...new Set([0.25, 0.5, 0.75, 1, 1.5, 2].map((k) => (k === 1 ? dose : round(dose * k))).filter((v) => v > 0))].sort((a, b) => a - b);
  return { options, index: options.indexOf(dose) };
}

const adjustNode = (id: string, label: string, body: Body[], field: AdjustNode["field"], options: number[], index: number, unit_label: string): AdjustNode => {
  const sentinel = body.map((entry, i) => (i === 0 ? { ...entry, [field]: SENTINEL } : entry));
  return { kind: "adjust", id, label, body: bodyOf(body), field, options, index, unit_label, line_template: lineOfBody(bodyOf(sentinel)).replace(String(SENTINEL), "{v}") };
};

function drugNode(item: TrayItem): Node {
  if (item.infusion) {
    const rates = INFUSION_RATES[item.name] ?? [item.dose];
    const u = unitLabel(item.unit);
    return {
      kind: "list", id: `drug:${item.name}`, label: `${nameCap(item.name)} infusion`,
      // Stop first: after "‹ Back" the first item is the most common one, and a running infusion is stopped as often as it is started.
      children: [
        entryNode(`drug:${item.name}:stop`, "Stop", drugEntry(item, "stop")),
        ...rates.map((rate) => entryNode(`drug:${item.name}:start:${rate}`, `Start at ${rate} ${u}`, drugEntry(item, "infusion_start", rate))),
        ...rates.map((rate) => entryNode(`drug:${item.name}:rate:${rate}`, `Change rate to ${rate} ${u}`, drugEntry(item, "rate_change", rate))),
      ],
    };
  }
  const { options, index } = doseOptions(item.dose);
  return adjustNode(`drug:${item.name}`, trayLine(item), trayBodies(item), "dose", options, index, unitLabel(item.unit));
}

/** The running total of a loss entry: the last one that stands (0 when none). */
const lastTotal = (record: AnaesRecord, entry: string) => lastStanding(record, (e) => e.entry === entry)?.volume_ml ?? 0;

function totalNode(record: AnaesRecord, entry: "estimated_blood_loss" | "urine_output", label: string): AdjustNode {
  const from = lastTotal(record, entry);
  const options = Array.from({ length: 61 }, (_, i) => from + i * 50);
  return adjustNode(`loss:${entry}`, label, [lossBody(entry, from)], "volume_ml", options, 0, unitLabel("ml"));
}

const list = (id: string, label: string, children: Node[]): ListNode => ({ kind: "list", id, label, children });

export function buildMenu(caseId: string, caseLabel: string, record: AnaesRecord): Menu {
  const airway = airwayButtons(record);
  const airwayNode = (dir: "in" | "out", button: { label: string; entry: string | null }): Node =>
    button.entry
      ? entryNode(`event:airway-${dir}`, button.label, eventBody(button.entry, "airway"))
      : list(`event:airway-${dir}`, button.label, airwayChoices(dir).map(([entry, label]) => entryNode(`event:${entry}`, label, eventBody(entry, "airway"))));
  const up = tourniquetIsUp(record);
  // Events, most common first: Induction, Airway in, Incision, Airway out (Extubation), then the rest in the page's order (Tourniquet).
  const events: Node[] = [
    entryNode("event:induction", "Induction", eventBody("induction")),
    ...(airway.in ? [airwayNode("in", airway.in)] : []),
    entryNode("event:incision", "Incision", eventBody("incision", "surgical")),
    ...(airway.out ? [airwayNode("out", airway.out)] : []),
    entryNode("event:tourniquet", up ? "Tourniquet down" : "Tourniquet up", eventBody(up ? "tourniquet_down" : "tourniquet_up", "surgical")),
  ];
  // HOME ORDER (the ring wraps; index 0 is the start, and the cursor returns to it after a store, an undo or the Result timing out).
  // Going right from 0: the tray drugs in tray order. Going left from 0: Events (-1), Blood loss total (-2), Urine total (-3), Fluids (-4),
  // Position (-5), Problem (-6), Blood (-7), More (-8), Last 5 (-9), Case (-10). The array below is that ring read from index 0 to the right.
  // This is the only place the order is set; nav.ts shows the menu as it comes.
  const home: Node[] = [
    ...trayOf({ record }).items.map(drugNode),
    { kind: "case" },
    { kind: "last" },
    list("more", "More", [
      ...MORE_SURGICAL.map((entry) => entryNode(`more:${entry}`, cap(nameWords(entry)), eventBody(entry, "surgical"))),
      ...MORE_LINES.map((entry) => entryNode(`more:${entry}`, cap(nameWords(entry)), lineBody(entry))),
    ]),
    list("blood", "Blood", ENTRIES.blood.map((entry) => entryNode(`blood:${entry}`, `${cap(nameWords(entry))} 1 unit`, bloodBody(entry, 1)))),
    list("problem", "Problem", PROBLEMS.map((pick) => entryNode(`problem:${pick}`, cap(pick), problemBody(pick)))),
    list("position", "Position", POSITIONS.map((entry) => entryNode(`position:${entry}`, cap(nameWords(entry)), eventBody(entry, "position")))),
    list("fluids", "Fluids", FLUID_QUICK.map((q, i) => entryNode(`fluid:${i}`, `${nameCap(q.name)} ${q.volume_ml} mL ${q.status}`, fluidBody(q)))),
    totalNode(record, "urine_output", "Urine total"),
    totalNode(record, "estimated_blood_loss", "Blood loss total"),
    list("events", "Events", events),
  ];
  return { v: 1, vocab_version: VOCAB_VERSION, caseId, case: { label: caseLabel }, offsets: OFFSETS_MIN, home };
}
