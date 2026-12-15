import OrBox from "@/components/or-box";
import { listCases, readCase } from "@/lib/read-case";

export const dynamic = "force-dynamic";

/** The case the demo opens on when the address names none. */
const DEFAULT_CASE = "open-maxfac-hyled";

export default async function Home({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const cases = await listCases();
  const asked = (await searchParams).case;
  const wanted = typeof asked === "string" ? asked : "";
  const first = cases.find((item) => item.id === wanted) ?? cases.find((item) => item.id === DEFAULT_CASE) ?? cases[0];
  const initialPack = await readCase(first.id);
  return <OrBox initialPack={initialPack} cases={cases} />;
}
