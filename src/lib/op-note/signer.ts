// The signer a surgeon's own Surgeon line names (pure text rules; the table test .bc/scratch/signer-table.mjs loads this file alone).

/**
 * The signer a surgeon's own Surgeon line names: a leading label ("Surgeon:", "Operating surgeon:", "The surgeon was") and a trailing full stop come off, and what is left
 * counts only when it is a bare name: an optional title (Dr, Dr., Prof, Mr, Ms) and one to four name tokens, each starting with a capital letter or an initial; nothing else
 * (no comma, no "and", no "assisted", no verb). Otherwise null, and the note says "Signed at <time>".
 */
const TITLE = /^(?:dr|prof|mr|mrs|ms)\.?$/i;
const NOT_A_NAME = /^(?:and|with|by|assisted|assisting|assistant|assistants|was|were|is|the|surgeon|operating|performed|done|under|helped|along|plus|as|of|for|from|at|then|first|second)$/i;
export function bareSigner(line: string | null | undefined): string | null {
  const text = (line ?? "").replace(/\s+/g, " ").trim()
    .replace(/^(?:the\s+)?(?:operating\s+)?surgeon(?:\s+(?:was|is))?\s*[:\-–]?\s*/i, "")
    .replace(/(\s|^)([^\s.]{2,})\.+$/, "$1$2").trim();
  if (!text || /[,;:()&+]/.test(text)) return null;
  const tokens = text.split(" ");
  const title = TITLE.test(tokens[0]) ? tokens.shift()! : null;
  if (tokens.length < 1 || tokens.length > 4) return null;
  if (!tokens.every((token) => /^[A-Z][A-Za-z'\u2019.\-/]*$/.test(token) && !NOT_A_NAME.test(token.replace(/\.$/, "")) && !TITLE.test(token))) return null;
  return [title, ...tokens].filter(Boolean).join(" ");
}
