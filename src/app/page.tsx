import OrBox from "@/components/or-box";
import { listCases, readCase } from "@/lib/read-case";

export const dynamic = "force-dynamic";

export default async function Home() {
  const cases = await listCases();
  const initialPack = await readCase(cases[0].id);
  return <OrBox initialPack={initialPack} cases={cases} />;
}
