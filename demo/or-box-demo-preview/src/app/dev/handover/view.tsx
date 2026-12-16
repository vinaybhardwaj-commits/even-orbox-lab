"use client";

import { useState } from "react";
import type { CasePack } from "@/lib/case-types";
import { HandoverSurface } from "@/components/handover/handover-surface";

export default function HandoverDev({ pack, now, draft }: { pack: CasePack; now: number; draft: boolean }) {
  const [at, setAt] = useState(now);
  return <div className="h-dvh min-h-[820px]"><HandoverSurface pack={pack} now={at} onSeek={setAt} showDraft={draft} /></div>;
}
