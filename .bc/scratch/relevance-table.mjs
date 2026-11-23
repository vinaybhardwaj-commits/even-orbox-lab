import { load } from "./tsload.mjs";
const { classifyRoom, fitsPostop } = await load("/home/eta/wt/demo-v2p1/src/lib/note-agent/relevance.ts");
// [text, expected class, accepted in a Post-operative instructions slot (not a question)]
const T = [
  // VERDICT-v2p1 P3
  ["Take down of adhesions done", "fact"],
  ["Stop bleeding was achieved with bipolar", "fact"],
  ["Has been extubated in theatre", "fact"],
  ["Do not remove the pack before 48 hours", "order"],
  ["Later the cystic artery was clipped", "fact"],
  // VERDICT-v2p1b R5: questions
  ["What is the pressure", "question"], ["Where is the clip", "question"], ["How is the bleeding", "question"],
  ["Is it done", "question"], ["Has the antibiotic been given", "question"], ["Do we need more suction", "question"],
  // orders
  ["Give me 2 units of blood", "order"], ["Put a 14F drain", "order"], ["Keep the patient nil by mouth until reviewed", "order"], ["Can you proceed", "order"],
  // plans
  ["The drain will be removed tomorrow", "plan"], ["Blood will be given later", "plan"], ["I'll give 1 g cefazolin now", "plan"],
  // the brief's own
  ["Start of closure at 10:05", "fact"], ["Is the drain in?", "question"],
  // more
  ["Please pass the suction", "order"], ["Let's start closing", "order"], ["Could you hold the retractor", "order"], ["Shall we irrigate now", "plan"],
  ["Going to close the fascia now", "plan"], ["We'll send the specimen later", "plan"], ["Later we will check the count", "plan"],
  ["Was the swab count correct", "question"], ["When did the tourniquet go up", "question"], ["Who is scrubbed in", "question"],
  ["The gallbladder was dissected off the liver bed", "fact"], ["Blood loss about 300 mL", "fact"], ["Cefuroxime 1.5 g given at 07:10", "fact"],
  ["Tourniquet released at 45 minutes", "fact"], ["Left side marked before induction", "fact"], ["Speed of closure is fine", "fact"],
  ["Needs more suction here", "fact"], ["Okay", "short"], ["Drain in situ", "short"],
];
let bad = 0;
for (const [text, want] of T) {
  const got = classifyRoom(text);
  const postop = fitsPostop(text);
  const ok = got === want;
  if (!ok) bad += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  [${got.padEnd(8)}] postop-slot:${postop ? "accepted" : "refused "}  ${JSON.stringify(text)}${ok ? "" : ` (want ${want})`}`);
}
// Post-operative slot: plans and orders accepted, questions refused.
const postopWant = { "Do not remove the pack before 48 hours": true, "Blood will be given later": true, "The drain will be removed tomorrow": true, "Can you proceed": true, "Is the drain in?": false, "Has the antibiotic been given": false };
for (const [text, want] of Object.entries(postopWant)) {
  const got = fitsPostop(text);
  const ok = got === want;
  if (!ok) bad += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  post-op slot ${got ? "accepts" : "refuses"}  ${JSON.stringify(text)}`);
}
console.log(bad ? `${bad} FAILED` : `ALL PASS (${T.length + Object.keys(postopWant).length} checks)`);
process.exit(bad ? 1 : 0);
