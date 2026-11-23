// The signer a surgeon's own Surgeon line names (pure text rules; the table test .bc/scratch/signer-table.mjs loads this file alone).

/**
 * The signer a surgeon's own Surgeon line names: a leading label ("Surgeon:", "Operating surgeon:", "The surgeon was") and a trailing full stop come off, and what is left
 * counts only when it is a bare name: an optional title (Dr, Dr., Prof, Mr, Ms) and one to four name tokens, each starting with a capital letter or an initial; nothing else
 * (no comma, no "and", no "assisted", no verb). Otherwise null, and the note says "Signed at <time>".
 */
const TITLE = /^(?:dr|prof|mr|mrs|ms)\.?$/i;
const NOT_A_NAME = /^(?:and|with|by|assisted|assisting|assistant|assistants|was|were|is|the|surgeon|operating|performed|done|under|helped|along|plus|as|of|for|from|at|then|first|second)$/i;
const REPLY = /^(?:me|myself|i|self|mine|yes|no|ok|okay|same|unknown|none|nil|not|na|n\/a|not recorded|same as booked|as booked)$/i;
const TRAILER = /^(?:ms|mch|md|dnb|frcs|mbbs|da|dm|consultant|surgeon|registrar|resident|sir|madam|ma['\u2019]am|ji)$/i;
export function bareSigner(line: string | null | undefined): string | null {
  const text = (line ?? "").replace(/\s+/g, " ").trim()
    .replace(/^(?:the\s+)?(?:operating\s+)?surgeon(?:\s+(?:was|is))?\s*[:\-–]?\s*/i, "")
    .replace(/(\s|^)([^\s.]{2,})\.+$/, "$1$2").trim();
  if (!text || /[,;:()&+]/.test(text) || REPLY.test(text.replace(/\.$/, ""))) return null;
  const tokens = text.split(" ");
  while (tokens.length > 1 && TRAILER.test(tokens[tokens.length - 1].replace(/\./g, ""))) tokens.pop();
  const title = TITLE.test(tokens[0]) ? tokens.shift()! : null;
  if (tokens.length < 1 || tokens.length > 4) return null;
  if (!title && tokens.length === 1) return null;
  if (tokens.some((token) => REPLY.test(token))) return null;
  // Two people: a "/" with a name of two or more letters on both sides ("Rao/Dr", "Rao/Iyer"); "S/N" and "A/G" initials pass.
  const joined = tokens.some((token) => token.split("/").some((part, i, all) => i > 0 && part.length >= 2 && all[i - 1].length >= 2))
    || tokens.some((token, i) => token.endsWith("/") && tokens[i + 1] !== undefined) || tokens.some((token) => token.startsWith("/"));
  if (joined) return null;
  if (!tokens.every((token) => /^[A-Z][A-Za-z'\u2019.\-/]*$/.test(token) && !NOT_A_NAME.test(token.replace(/\.$/, "")) && !TITLE.test(token))) return null;
  return [title, ...tokens].filter(Boolean).join(" ");
}
