import type { AlarmSpan, CasePack } from "@/lib/case-types";
import { hasKinds, isClinical, speakerLabel } from "@/lib/transcript";
import { isAlarmEcho } from "@/lib/vent";
import { isMilestoneEcho } from "@/lib/milestones";

export type Lane = {
  label: string;
  color: string;
  hatched?: boolean;
  /** A quieter lane (technical notices and device states). */
  dim?: boolean;
  /** Set on the ALARMS lane when the pack has device-log alarms: marks are coloured by priority and merged into count chips. */
  alarms?: AlarmSpan[];
  items: { id: string; t_start: number; t_end: number; label: string; clinical?: boolean; title?: string }[];
};

export const LANE_BY_KIND: Record<string, { label: string; color: string; hatched?: boolean }> = {
  field: { label: "FIELD", color: "bg-cyan-300" },
  documentation: { label: "DOCUMENTATION", color: "bg-sky-300" },
  physio: { label: "VITALS EVENT", color: "bg-red-300" },
  phase: { label: "PHASE", color: "bg-zinc-300" },
};
// The time line shows clinical lanes only: roof-camera signals, the capture and the device records are not lanes.
export const HIDDEN_KINDS = new Set(["door", "swap", "process", "device", "gap", "capture_gap", "obstructed"]);
export const NONE_LANES: { label: string; kinds: string[]; color: string; hatched?: boolean }[] = [
  { label: "ALARMS", kinds: ["device"], color: "bg-rose-300" },
  { label: "SPEECH", kinds: [], color: "bg-emerald-300" },
];

export function speechItems(pack: CasePack) {
  return (pack.transcript ?? []).map((line) => ({
    id: line.id,
    t_start: line.t_rel_ms,
    t_end: Math.max(line.t_rel_ms, line.t_end_ms ?? line.t_rel_ms),
    label: speakerLabel(line.role),
    clinical: hasKinds(pack.transcript ?? []) ? isClinical(line) : undefined,
  }));
}

export const milestoneItems = (pack: CasePack) => pack.milestones.map((item) => ({ id: item.id, t_start: item.t_rel_ms, t_end: item.t_rel_ms, label: item.label }));

/** Room-clock milestones (patient on the table, table empty) ride on their own lane. */
export function buildLanes(pack: CasePack): Lane[] {
  const lanes = buildEventLanes(pack);
  const marks = milestoneItems(pack);
  if (!marks.length) return lanes;
  return [...lanes, { label: "THEATRE", color: "bg-emerald-300", items: marks }];
}

export function buildEventLanes(full: CasePack): Lane[] {
  // A process event that milestones.json already draws is not drawn twice; nor is an alarm episode the ALARMS lane holds.
  const pack: CasePack = { ...full, events: full.events.filter((item) => !isMilestoneEcho(full, item) && !isAlarmEcho(full.alarms ?? [], item)) };
  if (pack.video.kind === "none") {
    return NONE_LANES.map((lane) => ({
      label: lane.label,
      color: lane.color,
      hatched: lane.hatched,
      alarms: lane.label === "ALARMS" && pack.alarms?.length ? pack.alarms : undefined,
      items: lane.label === "SPEECH"
        ? speechItems(pack)
        : lane.label === "ALARMS" && pack.alarms?.length
          ? pack.alarms
          : pack.events.filter((item) => lane.kinds.includes(item.kind)),
    }));
  }
  const order: string[] = [];
  for (const item of pack.events) {
    if (HIDDEN_KINDS.has(item.kind)) continue;
    const spec = LANE_BY_KIND[item.kind] ?? { label: item.kind.toUpperCase(), color: "bg-zinc-300" };
    if (!order.includes(spec.label)) order.push(spec.label);
  }
  const lanes: Lane[] = order.map((label) => {
    const kinds = pack.events
      .filter((item) => !HIDDEN_KINDS.has(item.kind) && (LANE_BY_KIND[item.kind]?.label ?? item.kind.toUpperCase()) === label)
      .map((item) => item.kind);
    const spec = LANE_BY_KIND[kinds[0]] ?? { label, color: "bg-zinc-300" };
    return { label, color: spec.color, hatched: spec.hatched, items: pack.events.filter((item) => kinds.includes(item.kind)) };
  });
  if (pack.alarms?.length) lanes.push({ label: "ALARMS", color: "bg-rose-300", alarms: pack.alarms, items: pack.alarms });
  return lanes;
}

/** Speech lane marks: clinical lines bright, the rest dim, on packs whose lines are tagged. */
export function laneMarkColour(lane: Lane, item: Lane["items"][number]) {
  if (item.id.startsWith("milestone-")) return "bg-amber-300";
  if (lane.hatched) return "hatched-dark border-zinc-500";
  if (lane.label === "SPEECH" && item.clinical === true) return "bg-emerald-200";
  if (lane.label === "SPEECH" && item.clinical === false) return "bg-emerald-900";
  return lane.color;
}
