import type { NoteSeedSource } from "@/lib/case-types";

const SOURCE_WORDS: Record<NoteSeedSource | "anaesthesia" | "pac" | "record", string> = { record: "Record", ot_note: "Hospital OT note", heard: "Heard", film: "Film", monitor: "Monitor", anaesthesia: "Anaesthesia", pac: "PAC", none: "", surgeon: "Surgeon" };

/** The small word that says where a sentence came from. Nothing for typed words. */
export function SourceMark({ source, who }: { source: NoteSeedSource | "anaesthesia" | "pac" | "record"; who?: string }) {
  if (!SOURCE_WORDS[source]) return null;
  return (
    <span data-source-mark={source} title={who ? `${SOURCE_WORDS[source]} · ${who}` : undefined} className="ml-1.5 inline-block rounded-sm border border-zinc-300 bg-zinc-100 px-1 py-px align-middle font-mono text-[9px] font-semibold uppercase tracking-wide text-zinc-600">
      {SOURCE_WORDS[source]}
    </span>
  );
}
