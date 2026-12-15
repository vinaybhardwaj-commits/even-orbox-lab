import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notFound } from "next/navigation";
import { SurgeonNote } from "@/components/note-surgeon";
import { listCases, readCase } from "@/lib/read-case";
import { withOverlay, type Overlay } from "@/lib/note-agent/surgeon";

export const dynamic = "force-dynamic";

/** Preview of the surgeon's note: /dev/surgeon-note?case=<id>&mode=<voice|type>. The made-up record in scripts/fixtures/surgeon-record-sample.json is laid over the case here and nowhere else. */
export default async function Page({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const cases = await listCases();
  const id = one(query.case) ?? cases[0]?.id;
  if (!id || !cases.some((item) => item.id === id)) notFound();
  const mode = one(query.mode) === "type" ? "type" : "voice";
  const open = process.env.NODE_ENV !== "production" || process.env.ORBOX_SURGEON_DEV === "1";
  if (!open) notFound();
  const pack = await readCase(id);
  let overlay: Overlay | null = null;
  try {
    overlay = JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/surgeon-record-sample.json"), "utf8")) as Overlay;
  } catch {
    overlay = null;
  }
  const laid = { ...pack, meta: withOverlay(pack.meta, id, overlay) };
  return (
    <main className="mx-auto w-full max-w-[1180px] p-4">
      <SurgeonNote pack={laid} mode={mode} overlay={Boolean(overlay)} />
    </main>
  );
}
