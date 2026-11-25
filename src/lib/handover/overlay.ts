import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CasePack } from "@/lib/case-types";
import { momentOf } from "./asof";
import type { CaseRecord, RecordCourseEntry } from "@/lib/case-types";
import { afterTheatreMs, recordV2 } from "@/lib/record-v2";
import { pacOrSample } from "@/lib/pac";

// The sample record for the /dev route: fills record v2 fields a pack lacks. Never used by the surface itself.

type Sample = Pick<CaseRecord, "pac" | "ot_note"> & { course?: (Omit<RecordCourseEntry, "at"> & { after_min: number })[]; discharged_after_min?: number };

export function readSample(): Sample {
  return JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/handover-record-sample.json"), "utf8")) as Sample;
}

/** The pack with the sample's pac, ot_note and course where the pack has none. `discharged` also sets discharged_at. */
export function withSample(pack: CasePack, discharged = false): CasePack {
  const sample = readSample();
  const own = pack.meta.record ?? {};
  const left = momentOf(pack, 0).left;
  const at = (minutes: number) => new Date(Date.parse(pack.manifest.clock.t0) + left + minutes * 60000).toISOString();
  const course = own.course?.length ? own.course : (sample.course ?? []).map(({ after_min, ...entry }) => ({ ...entry, at: at(after_min) }));
  const record: CaseRecord = {
    ...own,
    pac: pacOrSample(pack.meta, sample.pac),
    ot_note: own.ot_note ?? sample.ot_note,
    course,
    discharged_at: own.discharged_at ?? (discharged && sample.discharged_after_min != null ? at(sample.discharged_after_min) : null),
  };
  return { ...pack, meta: { ...pack.meta, record } };
}

/** `t` of the dev route in case ms: minutes from case start, "end", or "after". */
export function nowFor(pack: CasePack, t: string | undefined): number {
  const moment = momentOf(pack, 0);
  if (t === "end") return moment.left;
  if (t === "after") {
    const closed = recordV2(pack).dischargedAt;
    if (closed !== null) return closed - Date.parse(pack.manifest.clock.t0) + 5 * 60000;
    return Math.max(moment.left + 60000, afterTheatreMs(pack));
  }
  const minutes = Number(t);
  return Number.isFinite(minutes) && minutes >= 0 ? Math.round(minutes * 60000) : 30 * 60000;
}
