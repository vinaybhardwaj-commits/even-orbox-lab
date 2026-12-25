// Is the late rule in model.h the same as late-rule.ts of the app? usage: node --experimental-strip-types rule-diff.mjs <late-rule.ts> <cases> > file ; then rule-diff.cpp reads it
const { wasActive } = await import(process.argv[2]);
let s = 12345; const r = (n) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % n; };
const ids = ["", "c1", "c2", "c3"], out = [];
for (let k = 0; k < Number(process.argv[3]); k++) {
  let at = 1000000, was = ids[r(4)]; const steps = [];
  for (let n = r(9); n > 0; n--) { let is = ids[r(4)]; if (is === was) is = ids[(ids.indexOf(is) + 1) % 4]; at += r(6) ? r(4) * r(9000) : -r(60000); steps.push({ ot: "o", old: was || null, new: is || null, at }); was = is; }
  const now = at + (r(5) ? r(30000) : -r(20000)), id = ids[1 + r(3)], made = r(3) && steps.length ? steps[r(steps.length)].at - 18000 + r(36000) : now - r(60000);
  const ans = wasActive(steps, id, was === id, made, made, now);
  out.push([id, was || "-", now, made, ans ? 1 : 0, steps.length, ...steps.flatMap((x) => [x.old ?? "-", x.new ?? "-", x.at])].join(" "));
}
console.log(out.join("\n"));
