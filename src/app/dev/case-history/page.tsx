import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { notFound } from "next/navigation";
import { devRoutesOpen } from "@/lib/dev-only";
import { withSampleRecord } from "@/lib/case-history/record";
import { caseEndMs, recordV2 } from "@/lib/record-v2";
import { readCase } from "@/lib/read-case";
import { Preview } from "./preview";

export const dynamic = "force-dynamic";

/** /dev/case-history?case=<id>&t=<end | after>. The sample record fills only the fields the pack lacks, here and nowhere else. */
export default async function Page({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const query = await searchParams;
  if (!devRoutesOpen()) notFound();
  const id = typeof query.case === "string" ? query.case : "";
  if (!id) notFound();
  let pack = await readCase(id).catch(() => null);
  if (!pack) notFound();
  const sample = JSON.parse(await readFile(join(process.cwd(), "scripts/fixtures/history-record-sample.json"), "utf8")) as Record<string, unknown>;
  pack = withSampleRecord(pack, sample);
  const end = caseEndMs(pack);
  const last = recordV2(pack).course.reduce((latest, row) => Math.max(latest, row.ms), end);
  const now = query.t === "after" ? last + 30 * 60000 : end;
  return <Preview pack={pack} now={now} />;
}
