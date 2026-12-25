// Every item of the knob's menu, sent the way the gateway sends it, must be stored as the page itself would store it. Run: node --test src/lib/knob/every-item.test.mjs
// Two faults lived in the preview for a month because nothing did this: the route refused every pair (neostigmine with glycopyrrolate), and the gateway dropped the route ("iv") of every drug.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "knob-items-"));
process.env.ORBOX_NOTE_STORE_DIR = root;
process.env.ORBOX_PRIVATE_CASES_DIR ??= `${process.env.HOME}/eta-data/orbox-private-cases`;
process.env.ORBOX_ALLOWED_HOSTS = "localhost,127.0.0.1";
process.env.ORBOX_KNOBS = JSON.stringify({ OT3: "k1" });
const stub = join(root, "empty.mjs");
writeFileSync(stub, "export {};");
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src`, "server-only": stub }, interopDefault: true });
const load = (path) => jiti.import(`${process.cwd()}/src/${path}`);
const rec = await load("app/api/anaes-record/route.ts");
const S = await load("lib/anaes-record/store.ts");
const M = await load("lib/anaes-record/model.ts");
const V = await load("lib/anaes-record/vocab.ts");
const { buildMenu } = await load("lib/knob/menu.ts");
const { listCases } = await load("lib/read-case.ts");
const X = (await listCases())[0].id;

// The fields the gateway passes on, read from its own code.
const gateway = readFileSync(`${process.cwd()}/knob-gateway/src/gateway.ts`, "utf8");
const COPIED = JSON.parse(`[${/const COPIED = \[([^\]]+)\] as const;/.exec(gateway)[1]}]`);
const pick = (item) => Object.fromEntries(COPIED.filter((key) => item[key] !== undefined).map((key) => [key, item[key]]));

const post = async (body) => {
  const r = await rec.POST(new Request("http://127.0.0.1:43145/api/anaes-record", { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:43145" }, body: JSON.stringify({ caseId: X, action: "add", ...body }) }));
  return { status: r.status, ...(await r.json()) };
};
const start = Date.now() - 60000;
writeFileSync(join(root, "knob-active-cases.json"), JSON.stringify({ OT3: X }));
writeFileSync(join(root, "knob-active-audit.jsonl"), `${JSON.stringify({ ev: "active-set", ot: "OT3", old: null, new: X, at: new Date(start).toISOString() })}\n`);

const menuFor = (technique) => buildMenu(X, "A case", { ...M.emptyRecord(X), setup: { technique: { data: { techniques: [technique] }, confirmed: true, by: "x", at: new Date(start).toISOString() } } });
const itemsOf = (body) => (body.entries ? body.entries : [body.entry]);
/** Every body the knob can send from this menu: each entry row, and each amount of each row with amounts (the first and the last one when there are many). */
function bodiesOf(menu) {
  const out = [];
  const walk = (nodes, path) => {
    for (const node of nodes) {
      if (node.children) walk(node.children, [...path, node.label]);
      else if (node.kind === "entry") out.push({ what: [...path, node.label].join(" > "), body: node.body });
      else if (node.kind === "adjust") {
        const options = node.options.length > 12 ? [node.options[0], node.options.at(-1)] : node.options;
        for (const value of options) {
          const items = itemsOf(node.body).map((item, i) => (i === 0 ? { ...item, [node.field]: value } : item));
          out.push({ what: `${[...path, node.label].join(" > ")} = ${value}`, body: node.body.entries ? { entries: items } : { entry: items[0] } });
        }
      }
    }
  };
  walk(menu.home, []);
  return out;
}

test("the gateway passes on every field that a menu item can hold", () => {
  for (const technique of V.TECHNIQUES) for (const { what, body } of bodiesOf(menuFor(technique))) for (const item of itemsOf(body)) {
    for (const key of Object.keys(item)) assert.ok(COPIED.includes(key), `${technique}: ${what}: the gateway drops "${key}"`);
  }
});

test("every item, sent as the gateway sends it, is stored as the page's own entry of the same thing", async () => {
  const done = new Set();
  let seq = 0, pairs = 0;
  const bare = (entry) => { const { id, made_at, by, from, ...rest } = entry; assert.ok(id && made_at && by); return rest; };
  for (const technique of V.TECHNIQUES) for (const { what, body } of bodiesOf(menuFor(technique))) {
    const key = JSON.stringify(body);
    if (done.has(key)) continue;
    done.add(key);
    const now = new Date();
    const t = now.toISOString();
    seq++; // one press, one number, also for a pair
    const items = itemsOf(body).map((item) => ({ ...pick(item), t, from: `knob:k1:${seq}` }));
    const sent = await post({ by: "Knob k1", ot: "OT3", made: t, ...(body.entries ? { entries: items } : { entry: items[0] }) });
    assert.equal(sent.status, 200, `${technique}: ${what}: ${sent.error}`);
    assert.equal(sent.ids.length, items.length, what);
    const page = itemsOf(body).map((item) => ({ ...item, t }));
    const own = await post({ by: "Dr A", ...(body.entries ? { entries: page } : { entry: page[0] }) });
    assert.equal(own.status, 200, `the page: ${what}: ${own.error}`);
    const entries = (await S.readRecord(X)).entries;
    const byId = (ids) => ids.map((id) => bare(entries.find((entry) => entry.id === id)));
    assert.deepEqual(byId(sent.ids), byId(own.ids), what);
    if (items.length > 1) pairs++;
    if (done.size % 40 === 0) writeFileSync(join(root, `anaes-record-${X}.json`), JSON.stringify(M.emptyRecord(X))); // keep it short
  }
  assert.ok(pairs >= 1, "at least one item is a pair");
  assert.ok(done.size > 100, `${done.size} items`);
});

test("a pair is stored once: its resend is refused, and so is the same drug twice in one press", async () => {
  writeFileSync(join(root, `anaes-record-${X}.json`), JSON.stringify(M.emptyRecord(X)));
  const t = new Date().toISOString();
  const drug = (from, name, dose, extra = {}) => ({ group: "drug", entry: "reversal", name, dose, unit: "mg", route: "iv", mode: "bolus", t, from, ...extra });
  const send = (entries) => post({ by: "Knob k1", ot: "OT3", made: t, entries });
  const pair = [drug("knob:k1:9001", "neostigmine", 2.5), drug("knob:k1:9001", "glycopyrrolate", 0.5, { entry: "anticholinergic" })];
  assert.equal((await send(pair)).status, 200);
  assert.deepEqual([(await send(pair)).status, (await S.readRecord(X)).entries.length], [409, 2]);
  const first = drug("knob:k1:9002", "neostigmine", 2.5);
  for (const second of [first, { ...first, dose: 5 }, { ...first, name: " Neostigmine " }, { ...first, from: " KNOB:K1:9002 " }]) assert.equal((await send([first, second])).status, 409, JSON.stringify(second));
  assert.equal((await S.readRecord(X)).entries.length, 2);
});
