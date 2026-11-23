#!/usr/bin/env node
// Table test of src/lib/note-agent/numwords.ts (number words read as digits). Run: node scripts/test-numwords.mjs
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const { wordsToDigits } = await jiti.import(`${process.cwd()}/src/lib/note-agent/numwords.ts`);
const rows = [
  ["Blood loss three hundred ml.", "Blood loss 300 ml."],
  ["Blood loss five hundred", "Blood loss 500"],
  ["blood loss two hundred and fifty ml", "blood loss 250 ml"],
  ["blood loss a hundred ml", "blood loss 100 ml"],
  ["blood loss one hundred and five cc", "blood loss 105 cc"],
  ["blood loss one thousand two hundred ml", "blood loss 1200 ml"],
  ["blood loss a thousand ml", "blood loss 1000 ml"],
  ["blood loss one point five litres", "blood loss 1.5 litres"],
  ["blood loss one and a half litres", "blood loss 1.5 litres"],
  ["blood loss two and a half litres", "blood loss 2.5 litres"],
  ["blood loss half a litre", "blood loss 0.5 litre"],
  ["blood loss zero point five litres", "blood loss 0.5 litres"],
  ["blood loss nine thousand nine hundred ninety-nine ml", "blood loss 9999 ml"],
  ["blood loss twenty five ml", "blood loss 25 ml"],
  ["blood loss twenty-five ml", "blood loss 25 ml"],
  ["blood loss fifty ml", "blood loss 50 ml"],
  ["blood loss nine ml", "blood loss 9 ml"],
  ["blood loss ten ml.", "blood loss 10 ml."],
  ["blood loss eighty-eight ml", "blood loss 88 ml"],
  ["blood loss teen sau ml", "blood loss 300 ml"],
  ["blood loss do sau ml", "blood loss 200 ml"],
  ["blood loss paanch sau ml", "blood loss 500 ml"],
  ["blood loss ek sau pachas ml", "blood loss 150 ml"],
  ["blood loss sau ml", "blood loss 100 ml"],
  ["blood loss do hazaar ml", "blood loss 2000 ml"],
  ["blood loss ek hazaar paanch sau ml", "blood loss 1500 ml"],
  ["blood loss dedh sau ml", "blood loss 150 ml"],
  ["blood loss char sau ml", "blood loss 400 ml"],
  ["blood loss chhe sau ml", "blood loss 600 ml"],
  ["blood loss saat sau ml", "blood loss 700 ml"],
  ["blood loss aath sau ml", "blood loss 800 ml"],
  ["blood loss nau sau ml", "blood loss 900 ml"],
  ["blood loss das ml", "blood loss 10 ml"],
  ["a fourteen French drain", "a 14 French drain"],
  ["the drain is sixteen French", "the drain is 16 French"],
  ["four ports, ten and five mm", "4 ports, 10 and 5 mm"],
  ["tourniquet ninety minutes at three hundred mmHg", "tourniquet 90 minutes at 300 mmHg"],
  ["mesh fifteen by ten cm", "mesh 15 by 10 cm"],
  ["a four cm laceration", "a 4 cm laceration"],
  ["one second please", "one second please"],
  ["wait one moment", "wait one moment"],
  ["do not close yet", "do not close yet"],
  ["one of the ports", "one of the ports"],
  ["three layers", "3 layers"],
  ["skin closed with three-0 ethilon", "skin closed with three-0 ethilon"],
  ["Blood loss 300 ml.", "Blood loss 300 ml."],
  ["", ""],
];
let bad = 0;
for (const [input, want] of rows) { const got = wordsToDigits(input); if (got !== want) { bad += 1; console.log(`FAIL  ${JSON.stringify(input)}\n   got  ${JSON.stringify(got)}\n   want ${JSON.stringify(want)}`); } }
console.log(`${rows.length - bad}/${rows.length} rows pass`);
process.exit(bad ? 1 : 0);
