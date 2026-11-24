"use client";

import type { AnaesRecord } from "@/lib/anaes-record/model";
import type { RecCtx } from "./ui";

/** How much of the close-out is done: times, totals, score, orders, transfer. */
export function closeoutProgress(record: AnaesRecord): { done: number; total: number } {
  const c = record.closeout;
  const done = [
    (c.times && Object.keys(c.times).length >= 4) || false,
    (c.totals && Object.keys(c.totals).length >= 4) || false,
    Boolean(c.score && Object.keys(c.score).length >= 6),
    Boolean(c.orders && Object.keys(c.orders).length),
    Boolean(c.transfer),
  ].filter(Boolean).length;
  return { done, total: 5 };
}

export function CloseoutTab({ ctx }: { ctx: RecCtx }) {
  void ctx;
  return <p className="text-[12px] text-zinc-600" data-rec-closeout>The close-out is added in the next step.</p>;
}
