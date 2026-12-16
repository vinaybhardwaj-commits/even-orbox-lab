/**
 * Where the speech routes send their key. ELEVENLABS_BASE_URL exists so a local check can point them at a stand-in. It is honoured
 * only when it names 127.0.0.1 or when the server is not a production build; otherwise the real service is used, so a stray value
 * can never carry the key to another host.
 */
export function speechBase(): string {
  const real = "https://api.elevenlabs.io";
  const raw = process.env.ELEVENLABS_BASE_URL?.trim();
  if (!raw) return real;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return real;
    if (url.hostname === "127.0.0.1" || process.env.NODE_ENV !== "production") return raw.replace(/\/+$/, "");
  } catch {
    // not a URL: the real service
  }
  return real;
}
