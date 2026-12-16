import { notFound } from "next/navigation";
import { devRoutesOpen } from "@/lib/dev-only";
import { readCase } from "@/lib/read-case";
import { nowFor, withSample } from "@/lib/handover/overlay";
import HandoverDev from "./view";

export const dynamic = "force-dynamic";

/** Preview of the Handover surface: /dev/handover?case=<id>&t=<minutes from case start | end | after>[&draft=1][&discharged=1] */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const query = await searchParams;
  if (!devRoutesOpen()) notFound();
  if (!query.case) notFound();
  const raw = await readCase(query.case).catch(() => null);
  if (!raw) notFound();
  const pack = withSample(raw, query.discharged === "1");
  return <HandoverDev pack={pack} now={nowFor(pack, query.t)} draft={query.draft === "1"} />;
}
