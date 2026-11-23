// Item 5: every line of a note stored before P2 is in the working note (by section), and the Case history reads it the same.
import fs from "node:fs";
const dir = process.argv[2];
const ids = { "open-maxfac-hyled": 1, "ot3-20261111-case1": 1, "ot3-20261111-case2": 1, "track-a": 1, "x7TDbyB4H9FOgRwUZDWl": 1 };
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
  const stored = JSON.parse(fs.readFileSync(`${dir}/${f}`, "utf8")); const st = stored.state ?? stored;
  const id = Object.keys(ids).find((k) => f.startsWith(k)); if (!id) continue;
  const w = (await (await fetch(`http://127.0.0.1:43144/api/note-agent?sessionId=zz&caseId=${id}&surgeon=1`)).json());
  const lines = w.working.sections.flatMap((s) => s.lines.filter((l) => l.origin === "store").map((l) => ({ id: l.id, key: s.key, text: l.text })));
  const ids2 = new Set(lines.map((l) => l.id));
  const missing = st.lines.filter((l) => l.id && !ids2.has(l.id));
  const hidden = missing.map((l) => `${l.slot}:${(l.value ? "valued" : "")}`);
  console.log(id, "signed", st.signed, "stored", st.lines.length, "shown", lines.length, "missing", missing.length, hidden.join(","), "state", w.working.state, w.working.stateLine, "canSign", w.working.canSign);
}
