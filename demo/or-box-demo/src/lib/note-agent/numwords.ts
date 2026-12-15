// Numbers said in words, read as digits before any figure is parsed (BRIEF-v2p3d Y1): English "three hundred", "a hundred", "one and a half", "one point five", "half a litre", and
// Hindi-English "teen sau", "do hazaar". Pure text in, text out. A number word becomes digits only where it clearly is a figure (`figure` below): "one second" stays as said.

const ONES: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS: Record<string, number> = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** Hindi digits (a lone one needs a unit after it: "do" is also an English word) and a few round numbers. */
const HI_ONES: Record<string, number> = { ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, che: 6, saat: 7, aath: 8, nau: 9 };
const HI_ROUND: Record<string, number> = { das: 10, pandrah: 15, bees: 20, pachees: 25, tees: 30, chalis: 40, pachas: 50, sattar: 70, assi: 80, nabbe: 90, dedh: 1.5, dhai: 2.5, adhai: 2.5 };
const UNITS = new Set(["ml", "mls", "millilitre", "millilitres", "milliliter", "milliliters", "cc", "l", "litre", "litres", "liter", "liters", "mm", "cm", "centimetre", "centimetres", "centimeter", "centimeters", "millimetre", "millimetres", "millimeter", "millimeters", "stitch", "stitches", "tacker", "tackers", "g", "mmhg", "french", "fr", "min", "mins", "minute", "minutes", "hour", "hours", "hr", "hrs", "kg", "gm", "gms", "gram", "grams", "mg", "units", "unit", "ports", "port", "layers", "layer", "drains", "drain", "sutures", "suture", "swabs", "packs", "pack", "pint", "pints", "bags", "bag", "percent", "mcg", "iu"]);

/** Words that may stand beside the figure in a reply that settles a pick. */
const PAIR_FILLER = new Set(["use", "go", "with", "is", "right", "the", "one", "it", "was", "mine", "that", "take", "ok", "okay", "please", "yes", "its", "final", "figure", "i", "say", "choose", "pick", "keep", "blood", "loss", "ebl", "this", "correct", "be", "a", "of", "so"]);

type Token = { word: string; start: number; end: number };

/** How many tokens from `at` are joined to the one before by spaces or a hyphen only (a comma or stop ends a number). */
function reach(text: string, tokens: Token[], at: number): number {
  let n = 1;
  while (at + n < tokens.length && /^[\s-]+$/.test(text.slice(tokens[at + n - 1].end, tokens[at + n].start))) n += 1;
  return n;
}

type Parsed = { value: number; used: number };

/** English number words at the start of `words`: value and tokens used, or null. */
function english(words: string[]): Parsed | null {
  type Last = "ones" | "teen" | "tens" | "hundred" | "thousand" | "and" | null;
  let last: Last = null;
  let total = 0;
  let current = 0;
  let used = 0;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const open = last === null || last === "hundred" || last === "and" || last === "thousand";
    if (word === "a" && i === 0 && (words[1] === "hundred" || words[1] === "thousand")) { current = 1; last = "ones"; continue; }
    if (word in ONES && (open || last === "tens")) { current += ONES[word]; last = "ones"; used = i + 1; continue; }
    if (word in TEENS && open) { current += TEENS[word]; last = "teen"; used = i + 1; continue; }
    if (word in TENS && open) { current += TENS[word]; last = "tens"; used = i + 1; continue; }
    if (word === "hundred" && (last === "ones" || last === "teen" || last === "tens" || last === null) && current < 100) { current = (current || 1) * 100; last = "hundred"; used = i + 1; continue; }
    if (word === "thousand" && last !== "and" && last !== "thousand") { total += (current || 1) * 1000; current = 0; last = "thousand"; used = i + 1; continue; }
    if (word === "and" && (last === "hundred" || last === "thousand") && (words[i + 1] in ONES || words[i + 1] in TEENS || words[i + 1] in TENS)) { last = "and"; continue; }
    break;
  }
  return used ? { value: total + current, used } : null;
}

/** Hindi-English: "[n] hazaar [n] sau [tens]", "sau", "dedh sau", or a lone Hindi digit or round number. */
function hindi(words: string[]): (Parsed & { lone: boolean }) | null {
  let i = 0;
  let total = 0;
  let big = false;
  const digit = (word: string | undefined) => (word === undefined ? null : word in HI_ONES ? HI_ONES[word] : word in HI_ROUND ? HI_ROUND[word] : word in ONES ? ONES[word] : null);
  const thousand = (word: string | undefined) => word === "hazaar" || word === "hazar";
  const n1 = digit(words[0]);
  if (n1 !== null && thousand(words[1])) { total += n1 * 1000; i = 2; big = true; }
  else if (thousand(words[0])) { total += 1000; i = 1; big = true; }
  const n2 = digit(words[i]);
  if (n2 !== null && words[i + 1] === "sau") { total += n2 * 100; i += 2; big = true; }
  else if (words[i] === "sau") { total += 100; i += 1; big = true; }
  if (big) {
    const tail = words[i];
    if (tail !== undefined && (tail in HI_ROUND && HI_ROUND[tail] >= 10 && Number.isInteger(HI_ROUND[tail]) || tail in TENS)) { total += HI_ROUND[tail] ?? TENS[tail]; i += 1; }
    return { value: total, used: i, lone: false };
  }
  const lone = words[0] in HI_ONES ? HI_ONES[words[0]] : words[0] in HI_ROUND ? HI_ROUND[words[0]] : null;
  return lone !== null ? { value: lone, used: 1, lone: true } : null;
}

const NUMBER_START = (word: string | undefined) => word !== undefined && (word in ONES || word in TEENS || word in TENS);
/** A word that follows a clock hour ("past", "to") or opens one ("quarter", "half"). */
const CLOCK_BEFORE = new Set(["past", "quarter", "half"]);

/** Text with its number words read as digits ("blood loss three hundred ml" gives "blood loss 300 ml"). Everything else stays as said. */
export function wordsToDigits(text: string, options: { pairs?: boolean } = {}): string {
  if (!text || !/[a-z]/i.test(text)) return text;
  const tokens: Token[] = [...text.matchAll(/[A-Za-z]+|\d+(?:\.\d+)?/g)].map((hit) => ({ word: hit[0].toLowerCase(), start: hit.index!, end: hit.index! + hit[0].length }));
  const edits: { start: number; end: number; to: string }[] = [];
  const unitAt = (index: number) => index < tokens.length && UNITS.has(tokens[index].word);
  // A reply made only of number words and pick filler ("go with two fifty", "the one, two fifty") is one figure when a pick is open (v2p3g V2).
  const numberWord = (word: string) => word in ONES || word in TEENS || word in TENS || word === "hundred" || word === "and" || /^\d/.test(word);
  const figureReply = Boolean(options.pairs) && tokens.every((token) => numberWord(token.word) || PAIR_FILLER.has(token.word));
  for (let at = 0; at < tokens.length;) {
    const window = tokens.slice(at, at + reach(text, tokens, at)).map((token) => token.word);
    let made: { value: number; used: number; text: string } | null = null;
    const before = tokens[at - 1]?.word;
    const before2 = tokens[at - 2]?.word;
    // "a litre and a half" is 1.5 litres (the unit as said).
    if (window[0] === "a" && /^(?:litre|liter)$/.test(window[1] ?? "") && window[2] === "and" && window[3] === "a" && window[4] === "half") made = { value: 1.5, used: 5, text: `1.5 ${window[1]}` };
    // "half a litre".
    else if (window[0] === "half" && window[1] === "a" && UNITS.has(window[2] ?? "")) made = { value: 0.5, used: 2, text: "0.5" };
    else if (window[0] === "zero" && window[1] === "point" && window[2] in ONES) {
      let digits = "";
      let j = 2;
      while (window[j] in ONES) { digits += ONES[window[j]]; j += 1; }
      made = { value: Number(`0.${digits}`), used: j, text: `0.${digits}` };
    } else {
      const hi = hindi(window);
      const en = english(window);
      const useHindi = hi !== null && (en === null || hi.used > en.used);
      const base = useHindi ? hi : en;
      if (base) {
        let { value, used } = base;
        let spoken = String(value);
        const after = window[used];
        if (!useHindi && after === "point" && window[used + 1] in ONES) {
          let digits = "";
          let j = used + 1;
          while (window[j] in ONES) { digits += ONES[window[j]]; j += 1; }
          spoken = `${value}.${digits}`;
          value = Number(spoken);
          used = j;
        } else if (!useHindi && after === "and" && window[used + 1] === "a" && window[used + 2] === "half") {
          value += 0.5;
          spoken = String(value);
          used += 3;
        }
        // Small whole numbers need a unit after them; anything else that is a figure is turned.
        let figure = value >= 10 || !Number.isInteger(value) || unitAt(at + used);
        // A clock phrase stays as said: "ten past nine", "half past ten", "quarter to nine", "ten to nine".
        const next = window[used];
        const clock = !useHindi && (next === "past" || (next === "to" && (NUMBER_START(window[used + 1]) || window[used + 1] === "midnight" || window[used + 1] === "noon")) || (before !== undefined && CLOCK_BEFORE.has(before)) || (before === "to" && (CLOCK_BEFORE.has(before2 ?? "") || NUMBER_START(before2) || before2 === "quarter")));
        if (clock) figure = false;
        // Two numbers side by side ("three fifty", "ten fifteen"): while a pick is open, or in a blood-loss clause with a millilitre unit after them one figure (three fifty ml = 350, ten fifteen ml = 1015); anywhere else both stay as said.
        if (!useHindi && !clock && NUMBER_START(next)) {
          const second = english(window.slice(used));
          if (second) {
            const lead = text.slice(0, tokens[at].start).split(/[.,;!?]|\s(?:and|aur|then)\s/i).pop() ?? "";
            const unitWord = tokens[at + used + second.used]?.word ?? "";
            // One figure only (a) in a reply of just the figure and pick filler ("go with two fifty" is 250), or (b) right after the blood-loss words (with is/was/about/around/of between), when no unit other than ml or litres follows it. Anywhere else both numbers stay as said.
            const bloodClause = /\b(?:blood|ebl|bleeding|loss|khoon)(?:\s+(?:is|was|of|about|around|approximately|approx|roughly|estimated|nearly|almost))*\s*$/i.test(lead) && (!UNITS.has(unitWord) || /^(?:ml|mls|cc|millilitres?|milliliters?|litres?|liters?|l)$/.test(unitWord));
            if (Number.isInteger(value) && value >= 1 && value <= 19 && second.value >= 10 && second.value <= 99 && (figureReply || bloodClause)) {
              made = { value: value * 100 + second.value, used: used + second.used, text: String(value * 100 + second.value) };
              figure = false;
            } else {
              at += used + second.used;
              continue;
            }
          }
        }
        if (figure) made = { value, used, text: spoken };
      }
    }
    if (made) {
      edits.push({ start: tokens[at].start, end: tokens[at + made.used - 1].end, to: made.text });
      at += made.used;
    } else at += 1;
  }
  let out = text;
  for (const edit of edits.reverse()) out = `${out.slice(0, edit.start)}${edit.to}${out.slice(edit.end)}`;
  return out;
}
