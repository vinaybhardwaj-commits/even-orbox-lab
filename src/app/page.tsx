import OrBox from "@/components/or-box";
import { readCase } from "@/lib/read-case";

export default async function Home() {
  const initialPack = await readCase("sim-lap-chole");
  return <OrBox initialPack={initialPack} />;
}
