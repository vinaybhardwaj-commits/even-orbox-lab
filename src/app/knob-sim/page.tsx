import KnobSim from "./sim";

export const dynamic = "force-dynamic";

/** /knob-sim?ot=<OT>&transport=direct (follows the OT's active case, every 5 s) or ?caseId=<id>&transport=direct (one fixed case)[&now=<ISO>][&refresh=<ms>: the idle menu refresh, 30000 by default; a test flag]: a simulator of the OR Box Knob (round screen, wheel, press, hold, touch). Not linked from any page. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const query = await searchParams;
  return <KnobSim caseId={query.caseId ?? ""} ot={query.ot ?? ""} transport={query.transport ?? ""} now={query.now ?? ""} refreshMs={query.refresh ?? ""} />;
}
