import OrBox from "@/components/or-box";
import { listCases, readCase } from "@/lib/read-case";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [initialPack, cases] = await Promise.all([readCase("sim-lap-chole"), listCases()]);
  return <OrBox initialPack={initialPack} cases={cases} />;
}
