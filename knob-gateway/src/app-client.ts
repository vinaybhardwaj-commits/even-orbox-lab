// The only calls the gateway makes to the app: four GETs (cases, active, knob-menu, record) and two POST actions (add, void).

export class AppError extends Error {
  constructor(message: string, readonly status: number, readonly transient: boolean) { super(message); }
}

export type AppEntry = { id: string; t: string; group: string; entry: string; name?: string; dose?: number; unit?: string; volume_ml?: number; units?: number; text?: string; from?: string; voids?: string };
export type AppRecord = { entries: AppEntry[] };

export function createAppClient(baseUrl: string, timeoutMs = 10000) {
  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(baseUrl + path, {
        method,
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch { throw new AppError("The record could not be reached just now. Try again.", 0, true); }
    let json: unknown = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const line = (json as { error?: unknown } | null)?.error;
      throw new AppError(typeof line === "string" && line ? line.slice(0, 300) : "The record could not be changed just now.", res.status, res.status >= 500);
    }
    return json;
  }
  const q = encodeURIComponent;
  return {
    cases: () => call("GET", "/api/anaes-record/cases"),
    /** The active case of an OT: its case id, or null (no active case). */
    async active(ot: string): Promise<string | null> {
      const json = (await call("GET", `/api/anaes-record/active?ot=${q(ot)}`)) as { caseId?: unknown } | null;
      if (!json || !("caseId" in json)) throw new AppError("The active case could not be read just now. Try again.", 502, true);
      return typeof json.caseId === "string" && json.caseId ? json.caseId : null;
    },
    menu: (caseId: string) => call("GET", `/api/anaes-record/knob-menu?caseId=${q(caseId)}`),
    async record(caseId: string): Promise<AppRecord> {
      const json = (await call("GET", `/api/anaes-record?caseId=${q(caseId)}`)) as { record?: AppRecord } | null;
      if (!json?.record || !Array.isArray(json.record.entries)) throw new AppError("The record could not be read just now. Try again.", 502, true);
      return json.record;
    },
    /** `made` is the moment of the press (ISO), when the knob said it: the app checks it against the time the case was active, and does not store it. */
    async add(caseId: string, by: string, shape: { entry: unknown } | { entries: unknown[] }, ot?: string | null, made?: string): Promise<{ ids: string[]; entries: AppEntry[] }> {
      const json = (await call("POST", "/api/anaes-record", { caseId, action: "add", by, ...(ot ? { ot } : {}), ...(made ? { made } : {}), ...shape })) as { ids?: unknown; record?: AppRecord } | null;
      const ids = Array.isArray(json?.ids) ? (json.ids as unknown[]).filter((id): id is string => typeof id === "string") : [];
      const entries = (json?.record?.entries ?? []).filter((item) => ids.includes(item.id));
      return { ids, entries };
    },
    /** The knob's cursor, for display only: one POST, no retry, a short timeout. Resolves true when the app took it; never throws. */
    async cursor(json: string): Promise<{ ok: boolean; status: number }> {
      try {
        const res = await fetch(baseUrl + "/api/anaes-record/knob-cursor", { method: "POST", headers: { "content-type": "application/json" }, body: json, signal: AbortSignal.timeout(Math.min(timeoutMs, 1000)), cache: "no-store" });
        void res.body?.cancel().catch(() => undefined);
        return { ok: res.ok, status: res.status };
      } catch { return { ok: false, status: 0 }; }
    },
    async voidIds(caseId: string, by: string, ids: string[], ot?: string | null): Promise<void> { await call("POST", "/api/anaes-record", { caseId, action: "void", by, ...(ot ? { ot } : {}), ids }); },
  };
}
export type AppClient = ReturnType<typeof createAppClient>;
