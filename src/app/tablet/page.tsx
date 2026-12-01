import { TabletPage } from "@/components/tablet/tablet-page";
import { OT_SHAPE } from "@/lib/tablet/entries";

export const dynamic = "force-dynamic";
export const metadata = { title: "OR Box tablet" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** /tablet?ot=OT3[&device=tab1]: the one-screen entry page for the tablet at the anaesthesia machine. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const ot = one(q.ot) ?? "";
  if (!OT_SHAPE.test(ot)) return <main className="fixed inset-0 flex items-center justify-center bg-black p-6 text-center text-4xl font-black text-white">Give the OT, for example /tablet?ot=OT3</main>;
  return <TabletPage ot={ot} device={one(q.device)} />;
}
