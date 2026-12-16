// Full films: manifest film.full (one object or a list), read-case fieldFull, filmBars, filmHighlights, filmPictureAt, full-film captions.
// Run: node --test src/lib/handover/film-full.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const dir = mkdtempSync(join(tmpdir(), "fullfilm-"));
writeFileSync(join(dir, "empty.mjs"), "export {};\n");
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src`, "server-only": join(dir, "empty.mjs") }, interopDefault: true });
const F = await jiti.import(`${process.cwd()}/src/lib/film-full.ts`);
const T = await jiti.import(`${process.cwd()}/src/lib/handover/timeline.ts`);
const P = await jiti.import(`${process.cwd()}/src/lib/handover/film.ts`);

const START = 600000;
const LEN = 1200000;
const full = (extra = {}) => ({ media: "media/field/full.mp4", camera: "Cam", available: true, url: "/api/cases/x/media/field/full.mp4", t_start: START, t_end: START + LEN, ...extra });
const mkPack = ({ fieldFull, kind = "open", clips = [], captions = null } = {}) => ({
  manifest: { case_id: "x", clock: { t0: "2022-08-15T20:00:00+05:30", duration_ms: 3600000 }, flag: "simulated", procedure: "p", sources: [], offsets: {} },
  video: { kind, label: "Open field", camera: "" },
  clips: clips.map((c) => ({ id: c.id, title: c.title, t_start: c.t_start, t_end: c.t_end, source: "", note: "", media_filename: `${c.id}.mp4` })),
  phases: [], captions,
  media: { fieldProxy: null, fieldClips: clips.map((c) => ({ filename: `${c.id}.mp4`, t_start: c.t_start, t_end: c.t_end, available: true, url: `/clip/${c.id}.mp4` })), ...(fieldFull ? { fieldFull } : {}) },
});
const clips = [{ id: "c1", title: "Drilling", t_start: 700000, t_end: 750000 }, { id: "c2", title: "Closure", t_start: 1500000, t_end: 1560000 }];

test("parseFullDecls: object, list, invalid entries dropped", () => {
  const one = { media: "media/field/full.mp4", t_start_ms: 5, duration_ms: 10 };
  assert.equal(F.parseFullDecls({ full: one }).length, 1);
  assert.equal(F.parseFullDecls({ full: [one, { ...one, camera: "B" }] }).length, 2);
  assert.equal(F.parseFullDecls({ full: [{ ...one, media: "../x.mp4" }, { ...one, media: "/etc/x" }, { ...one, duration_ms: 0 }, { ...one, t_start_ms: -1 }, null] }).length, 0);
  assert.equal(F.parseFullDecls(undefined).length, 0);
  assert.equal(F.parseFullDecls({ at_rel_ms: 1 }).length, 0);
});

test("filmBars: full film is one bar at its true span; clips only without it", () => {
  const withFull = mkPack({ fieldFull: [full()], clips });
  assert.deepEqual(T.filmBars(withFull).map((b) => [b.t_start, b.t_end]), [[START, START + LEN]]);
  const without = mkPack({ clips });
  assert.equal(T.filmBars(without).length, 2);
  assert.equal(T.filmBars(mkPack({ fieldFull: [], clips })).length, 2);
  assert.equal(T.filmBars(mkPack({ fieldFull: [full({ available: false })], clips })).length, 2);
  assert.equal(T.filmBars(mkPack({ fieldFull: [full()], kind: "none" })).length, 0);
});

test("two full films: two bars, the first in the list wins where they overlap", () => {
  const a = full(); const b = full({ media: "media/field/b.mp4", url: "/b", t_start: START + 600000, t_end: START + 1800000 });
  const pack = mkPack({ fieldFull: [a, b] });
  assert.equal(T.filmBars(pack).length, 2);
  assert.equal(P.filmPictureAt(pack, START + 700000).url, a.url);
  assert.equal(P.filmPictureAt(pack, START + LEN + 1000).url, b.url);
});

test("filmHighlights: clips are highlights only under a full film", () => {
  assert.deepEqual(T.filmHighlights(mkPack({ fieldFull: [full()], clips })).map((m) => [m.title, m.t_start]), [["Drilling", 700000], ["Closure", 1500000]]);
  const late = [...clips, { id: "c3", title: "Late", t_start: 3000000, t_end: 3050000 }]; // outside the tape: not covered, not a highlight
  assert.equal(T.filmHighlights(mkPack({ fieldFull: [full()], clips: late })).length, 2);
  assert.deepEqual(T.filmHighlights(mkPack({ clips })), []);
});

test("filmPictureAt: before, inside at three points, after, absent", () => {
  const pack = mkPack({ fieldFull: [full()], clips });
  const before = P.filmPictureAt(pack, 100000);
  assert.equal(before.state, "before"); assert.equal(before.startsAt, START);
  for (const [at, s] of [[START, 0], [START + 600000, 600], [START + LEN - 1, (LEN - 1) / 1000]]) {
    const p = P.filmPictureAt(pack, at);
    assert.equal(p.state, "fresh"); assert.equal(p.seconds, s); assert.equal(p.url, full().url);
  }
  const after = P.filmPictureAt(pack, START + LEN + 30000);
  assert.equal(after.state, "old"); assert.equal(after.ageMs, 30500); assert.equal(after.url, full().url);
  assert.equal(P.filmPictureAt(mkPack({}), 5).state, "none"); // no clips, no full film
  assert.equal(P.filmPictureAt(mkPack({ clips }), 5).state, "none"); // clips only: unchanged
  assert.equal(P.filmPictureAt(mkPack({ clips }), 710000).state, "fresh");
});

test("captions: full cues in case time, clip cue wins where both cover an instant", () => {
  const cues = F.parseFullCaptions({ full: [{ media: "media/field/full.mp4", captions: [{ t_start_s: 0, t_end_s: 10, text: "a" }, { t_start_s: 100, t_end_s: 110, text: "full 100" }, { t_start_s: 5, t_end_s: 3, text: "bad" }] }, { media: "media/other.mp4", captions: [{ t_start_s: 0, t_end_s: 1, text: "z" }] }] }, [full()]);
  assert.deepEqual(cues.map((c) => [c.t_start, c.t_end, c.text]), [[START, START + 10000, "a"], [START + 100000, START + 110000, "full 100"]]);
  const pack = mkPack({ fieldFull: [full()], captions: { caseId: "x", source: "s", model: null, cues: [{ clip_id: "c1", t_start: START + 100000, t_end: START + 105000, text: "clip" }], full: cues } });
  assert.equal(F.captionAt(pack, START + 102000), "clip");
  assert.equal(F.captionAt(pack, START + 107000), "full 100");
  assert.equal(F.captionAt(pack, START + 5000), "a");
  assert.equal(F.captionAt(pack, START + 50000), null);
  assert.equal(P.filmPictureAt(pack, START + 107000).caption, "full 100");
});

test("read-case: fieldFull present and absent", async () => {
  const src = join(process.env.HOME, "eta-data/orbox-private-cases-preview/open-maxfac-hyled");
  const root = join(dir, "cases");
  const pack = join(root, "full-case");
  cpSync(src, pack, { recursive: true, filter: (p) => !p.includes("/media/") });
  mkdirSync(join(pack, "media/field"), { recursive: true });
  writeFileSync(join(pack, "media/field/full.mp4"), "x");
  const manifest = JSON.parse(readFileSync(join(pack, "manifest.json"), "utf8"));
  manifest.case_id = "full-case";
  const write = (film) => writeFileSync(join(pack, "manifest.json"), JSON.stringify({ ...manifest, film }));
  process.env.ORBOX_PRIVATE_CASES_DIR = root;
  const R = await jiti.import(`${process.cwd()}/src/lib/read-case.ts`);
  write({ at_rel_ms: 10641000, full: { media: "media/field/full.mp4", t_start_ms: 10641000, duration_ms: 2057270 } });
  let read = await R.readCase("full-case");
  assert.equal(read.media.fieldFull.length, 1);
  assert.deepEqual([read.media.fieldFull[0].available, read.media.fieldFull[0].t_start, read.media.fieldFull[0].t_end], [true, 10641000, 12698270]);
  assert.equal(read.media.fieldFull[0].url, "/api/cases/full-case/media/field/full.mp4");
  write({ at_rel_ms: 10641000, full: [{ media: "media/field/full.mp4", t_start_ms: 10641000, duration_ms: 2057270 }, { media: "media/field/missing.mp4", t_start_ms: 0, duration_ms: 1000, camera: "B" }] });
  read = await R.readCase("full-case");
  assert.deepEqual(read.media.fieldFull.map((f) => f.available), [true, false]);
  write({ at_rel_ms: 10641000 });
  read = await R.readCase("full-case");
  assert.deepEqual(read.media.fieldFull, []);
  assert.equal(read.media.fieldClips.length > 0, true); // clips stay
  // full-film cues from captions.json
  write({ full: { media: "media/field/full.mp4", t_start_ms: 10641000, duration_ms: 2057270 } });
  const caps = JSON.parse(readFileSync(join(pack, "captions.json"), "utf8"));
  writeFileSync(join(pack, "captions.json"), JSON.stringify({ ...caps, full: [{ media: "media/field/full.mp4", captions: [{ t_start_s: 1, t_end_s: 4, text: "fixture cue" }] }] }));
  read = await R.readCase("full-case");
  assert.deepEqual(read.captions.full.map((c) => [c.t_start, c.t_end, c.text]), [[10642000, 10645000, "fixture cue"]]);
  assert.equal(read.captions.cues.length > 0, true);
});
