import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CasePack } from "@/lib/case-types";
import { momentOf } from "./asof";
import { recordV2, type CourseEntry, type RecordV2 } from "./record";

// The sample record for the /dev route: fills record v2 fields a pack lacks. Never used by the surface itself.

type Sample = Pick<RecordV2, "pac" | "ot_note"> & { course?: (Omit<CourseEntry, "at"> & { after_min: number })[]; discharged_after_min?: number };

export function readSample(): Sample {
  return JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/handover-record-sample.json"), "utf8")) as Sample;
}

/** The pack with the sample's pac, ot_note and course where the pack has none. `discharged` also sets discharged_at. */
export function withSample(pack: CasePack, discharged = false): CasePack {
  const sample = readSample();
  const own = recordV2(pack);
  const left = momentOf(pack, 0).left;
  const at = (minutes: number) => new Date(Date.parse(pack.manifest.clock.t0) + left + minutes * 60000).toISOString();
  const course = own.course?.length ? own.course : (sample.course ?? []).map(({ after_min, ...entry }) => ({ ...entry, at: at(after_min) }));
  const record = {
    ...(pack.meta.record ?? {}),
    pac: own.pac ?? sample.pac,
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
    const closed = Date.parse(recordV2(pack).discharged_at ?? "") - Date.parse(pack.manifest.clock.t0);
    if (Number.isFinite(closed)) return closed + 5 * 60000;
    const last = recordV2(pack).course?.map((entry) => Date.parse(entry.at) - Date.parse(pack.manifest.clock.t0)).filter(Number.isFinite).sort((a, b) => a - b).pop();
    return Math.max(moment.left + 60000, last ?? 0);
  }
  const minutes = Number(t);
  return Number.isFinite(minutes) && minutes >= 0 ? Math.round(minutes * 60000) : 30 * 60000;
}
