import { load } from "./tsload.mjs";
const { bareSigner } = await load("/home/eta/wt/demo-v2p1/src/lib/op-note/signer.ts");
const T = [
  // the reviewer's three
  ["The surgeon was Dr Rao.", "Dr Rao"],
  ["Surgeon Dr Rao, assisted by Dr Iyer.", null],
  ["Dr Rao", "Dr Rao"],
  // ten more
  ["Surgeon: Dr. A.G. Rao", "Dr. A.G. Rao"],
  ["Operating surgeon: Prof S/N Iyer", "Prof S/N Iyer"],
  ["Dr Anil Kumar-Sharma.", "Dr Anil Kumar-Sharma"],
  ["Mr K S Menon", "Mr K S Menon"],
  ["Ms Priya Nair.", "Ms Priya Nair"],
  ["Dr Rao and Dr Iyer", null],
  ["Dr Rao assisted by Dr Iyer", null],
  ["Dr Rao performed the operation", null],
  ["Surgeon: Dr Rao; Assistant: Dr Iyer", null],
  ["Dr Rao, Dr Iyer", null],
  ["the surgeon is Dr O'Brien", "Dr O'Brien"],
  ["Surgeon with two assistants", null],
  ["", null],
  // v2p1d T1/T4
  ["Me", null], ["Myself", null], ["Yes", null], ["Unknown", null], ["Same as booked", null], ["Not Recorded", null], ["i", null], ["N/A", null],
  ["Dr Rao/Dr Iyer", null], ["Dr Rao/Iyer", null], ["S/N Iyer", "S/N Iyer"], ["Dr A.G. Rao", "Dr A.G. Rao"],
  ["Rao", null], ["Dr Rao MS", "Dr Rao"], ["Dr Rao Consultant", "Dr Rao"], ["Dr Rao MS Consultant", "Dr Rao"], ["Dr Rao MCh", "Dr Rao"],
];
let bad = 0;
for (const [input, want] of T) {
  const got = bareSigner(input);
  const ok = got === want;
  if (!ok) bad += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${JSON.stringify(input)} -> ${JSON.stringify(got)}${ok ? "" : ` (want ${JSON.stringify(want)})`}`);
}
console.log(bad ? `${bad} FAILED` : `ALL ${T.length} PASS`);
process.exit(bad ? 1 : 0);
