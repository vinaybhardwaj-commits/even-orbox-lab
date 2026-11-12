import "server-only";
import type { CasePack } from "../case-types";
import { statementUnits } from "../wanderer";
import { cacheKey, readCache, writeCache, type CacheEntry } from "./cache";
import { classify } from "./classify";
import { givenConfig } from "./config";
import { jevAvailable } from "./jev";
import { CATEGORIES, isCandidate } from "./rules";
import { givenKey, type GivenCategory, type GivenMap } from "./types";

// The given decisions of one case: cache first, then Jev for what is missing (batches of 8, 6 s in all), then the rules for what is left.

export type GivenStats = Record<GivenCategory, { candidates: number; sent: number; passed: number }>;
export type GivenForCase = { map: GivenMap; stats: GivenStats; timedOut: boolean; cached: number };

const empty = (): GivenStats => ({ drug: { candidates: 0, sent: 0, passed: 0 }, blood: { candidates: 0, sent: 0, passed: 0 }, lab: { candidates: 0, sent: 0, passed: 0 } });
const inFlight = new Map<string, Promise<GivenForCase>>();

async function work(pack: CasePack, caseId: string): Promise<GivenForCase> {
  const stats = empty();
  const map: GivenMap = {};
  if (givenConfig.classifier() === "rules" || !jevAvailable()) return { map, stats, timedOut: false, cached: 0 };

  // The spoken sentences, once each per category, that carry a word of the category.
  const spoken = [...new Set(statementUnits(pack, {}).filter((unit) => unit.source === "heard").map((unit) => unit.text))];
  const jobs: { sentence: string; category: GivenCategory; key: string }[] = [];
  for (const category of CATEGORIES) for (const sentence of spoken) if (isCandidate(sentence, category)) { stats[category].candidates += 1; jobs.push({ sentence, category, key: cacheKey(sentence, category) }); }

  const cache = await readCache(caseId);
  const take = (job: (typeof jobs)[number], entry: CacheEntry) => {
    map[givenKey(job.category, job.sentence)] = { given: entry.given, ...(entry.count !== undefined ? { count: entry.count } : {}) };
    if (entry.given) stats[job.category].passed += 1;
  };
  const missing: typeof jobs = [];
  let cached = 0;
  for (const job of jobs) {
    const entry = cache[job.key];
    if (entry) { take(job, entry); cached += 1; } else missing.push(job);
  }
  if (!missing.length) return { map, stats, timedOut: false, cached };

  // Cold: Jev for the missing ones, in batches of 8, the whole wait capped. Only Jev's own answers are kept and cached.
  const controller = new AbortController();
  let timedOut = false;
  const fresh: Record<string, CacheEntry> = {};
  const run = (async () => {
    for (let i = 0; i < missing.length && !controller.signal.aborted; i += givenConfig.batch) {
      await Promise.all(missing.slice(i, i + givenConfig.batch).map(async (job) => {
        stats[job.category].sent += 1;
        const result = await classify(job.sentence, job.category, controller.signal);
        if (result.source === "rules-fallback" || controller.signal.aborted) return;
        const entry: CacheEntry = { given: result.given, p: result.p, ruleYes: result.ruleYes, source: result.source, ...(result.count !== undefined ? { count: result.count } : {}) };
        fresh[job.key] = entry;
        take(job, entry);
      }));
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([run, new Promise<void>((resolve) => { timer = setTimeout(() => { timedOut = true; controller.abort(); resolve(); }, givenConfig.waitMs()); })]);
  clearTimeout(timer);
  if (Object.keys(fresh).length) await writeCache(caseId, { ...cache, ...fresh });
  return { map, stats, timedOut, cached };
}

/** Decisions for a case's spoken sentences. Two requests for the same case share one run. Never throws: on any failure the rules decide. */
export function givenForCase(pack: CasePack, caseId: string = pack.manifest.case_id): Promise<GivenForCase> {
  const running = inFlight.get(caseId);
  if (running) return running;
  const promise = work(pack, caseId).catch((): GivenForCase => ({ map: {}, stats: empty(), timedOut: false, cached: 0 })).finally(() => { inFlight.delete(caseId); });
  inFlight.set(caseId, promise);
  return promise;
}

/** The pack with its `given` map, for a recorded case that shows the risk block. Other packs are returned as they are. */
export async function withGiven(pack: CasePack): Promise<CasePack> {
  if (pack.manifest.flag !== "real" || !pack.physio.length || !pack.transcript?.length) return pack;
  const { map } = await givenForCase(pack);
  return Object.keys(map).length ? { ...pack, given: map } : pack;
}
