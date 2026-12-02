import type { Metadata, Viewport } from "next";
import { TabletPage } from "@/components/tablet/tablet-page";
import { OT_SHAPE } from "@/lib/tablet/entries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "OR Box tablet",
  manifest: "/tablet.webmanifest",
  icons: { apple: "/tablet-icon-180.png", icon: "/tablet-icon-180.png" },
  // capable:false stops Next emitting only the deprecated tag; the explicit apple-mobile-web-app-capable below is the one iOS reads.
  appleWebApp: { capable: false, title: "OR Box", statusBarStyle: "black-translucent" },
  other: { "apple-mobile-web-app-capable": "yes", "mobile-web-app-capable": "yes" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#000000" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** /tablet?ot=OT3[&device=tab1]: the one-screen entry page for the tablet at the anaesthesia machine. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const ot = one(q.ot) ?? "";
  if (!OT_SHAPE.test(ot)) return <main className="fixed inset-0 flex items-center justify-center bg-black p-6 text-center text-4xl font-black text-white">Give the OT, for example /tablet?ot=OT3</main>;
  return <TabletPage ot={ot} device={one(q.device)} />;
}
