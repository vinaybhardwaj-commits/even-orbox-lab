"use client";

import type { CasePack } from "@/lib/case-types";
import { CaseHistorySurface } from "@/components/case-history/case-history-surface";
import { useState } from "react";

/** Preview wrapper: a theatre moment shows as a line under the page, no film here. */
export function Preview({ pack, now }: { pack: CasePack; now: number }) {
  const [moment, setMoment] = useState<string>("");
  return (
    <>
      <CaseHistorySurface pack={pack} now={now} onOpenClip={(m) => setMoment(`${m.artefact_id}:${m.t_start}`)} recommendations={[]} />
      <p data-opened-clip className="px-4 pb-2 font-mono text-[10px] text-zinc-400">{moment}</p>
    </>
  );
}
