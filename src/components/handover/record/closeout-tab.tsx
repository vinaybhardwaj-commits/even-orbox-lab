"use client";

import { useState, type ReactNode } from "react";
import { activeEntries, clockToMs, isoAt, SCORE_KEYS, TIME_KEYS, TOTAL_KEYS, type AnaesRecord, type CloseBlock } from "@/lib/anaes-record/model";
import { BROMAGE_WORDS, DERMATOMES, HEIGHT_METHODS, limbBlock, NUMB_LIMB_ORDER } from "@/lib/anaes-record/technique";
import { DISCHARGE_RULE, DRUG_ORDER_KEYS, SCORE_WORDS, scoreTotal, TIME_LABEL, TOTAL_LABEL, TOTAL_UNIT, type DrugOrder, type TimeKey, type TotalKey } from "@/lib/anaes-record/close";
import { Btn, Field, fieldStyle, inputClass, selectStyle, textStyle, localClock, Say, type RecCtx } from "./ui";

/** How much of the close-out is done: times, totals, score, orders, transfer. */
export function closeoutProgress(record: AnaesRecord): { done: number; total: number } {
  const c = record.closeout;
  const done = [
    Boolean(c.times && TIME_KEYS.every((key) => c.times?.[key])),
    Boolean(c.totals && TOTAL_KEYS.every((key) => c.totals?.[key])),
    scoreTotal(c.score) !== null,
    Boolean(c.orders && Object.keys(c.orders).length),
    Boolean(c.transfer),
  ].filter(Boolean).length;
  return { done, total: 5 };
}

const hours = (ms: number) => { const min = Math.round(ms / 60000); return min < 0 ? "" : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`; };

const Section = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section data-rec-section={id} className="rounded-sm border border-zinc-300 bg-white px-2 py-1">
    <h3 className="mb-1 text-[12px] font-bold text-zinc-900">{title}</h3>
    {children}
  </section>
);

const ROUTES = ["IV", "IM", "oral", "SC", "rectal"];

export function CloseoutTab({ ctx }: { ctx: RecCtx }) {
  const { record, api, touch, t0, proposals } = ctx;
  const c = record.closeout;
  const locked = Boolean(record.signed);
  const [signer, setSigner] = useState(() => { try { return window.localStorage.getItem("orbox-signer") ?? ""; } catch { return ""; } });
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [say, setSay] = useState("");
  // The orders and the transfer follow the stored record (a second device may have saved newer ones); only what this device typed since its last save is kept over them.
  const [orderEdits, setOrderEdits] = useState<Record<string, unknown>>({});
  const [transferEdit, setTransferEdit] = useState<"Recovery" | "ICU" | null>(null);
  const orders: Record<string, unknown> = { ...(c.orders ?? {}), ...orderEdits };
  // A limb block was given: "Protect the numb limb" is the order unless the anaesthetist changed or cleared it.
  const nerveName = String(record.setup.technique?.data["nerve block.name"] ?? "");
  if (ctx.tech.block && limbBlock(nerveName) && orders.other === undefined) orders.other = NUMB_LIMB_ORDER;
  const transferTo: "Recovery" | "ICU" | "" = transferEdit ?? c.transfer?.to ?? "";
  const [sure, setSure] = useState(false);
  const rememberSigner = (name: string) => { setSigner(name); try { window.localStorage.setItem("orbox-signer", name); } catch { /* not kept */ } };
  const clockOf = (iso: string) => ctx.clock(Date.parse(iso) - Date.parse(t0));
  const input = (key: string, props: { label: string; w?: string; placeholder?: string }) => (
    <Field label={props.label}><input aria-label={props.label} placeholder={props.placeholder} value={typed[key] ?? ""} onChange={(event) => setTyped({ ...typed, [key]: event.target.value })} style={fieldStyle(touch)} className={`${inputClass(touch)} ${props.w ?? "w-20"}`} /></Field>
  );

  // ---- 1 times
  const setTime = async (key: TimeKey, ms: number, source: string) => { await api.post({ action: "closeout", part: "times", data: { [key]: { t: isoAt(t0, ms), source } } }); };
  const typedTime = (key: TimeKey) => {
    const near = proposals.times[key]?.ms ?? ctx.cursor;
    const ms = clockToMs(t0, typed[`time-${key}`] ?? "", near);
    if (ms === null) { setSay(`"${typed[`time-${key}`] ?? ""}" is not a clock time. Type it as 14:30.`); return; }
    setSay("");
    void setTime(key, ms, "Typed by the anaesthetist");
  };
  const shown = (key: TimeKey): number | null => (c.times?.[key] ? Date.parse(c.times[key]!.t) - Date.parse(t0) : proposals.times[key]?.ms ?? null);
  const span = (a: TimeKey, b: TimeKey) => { const x = shown(a); const y = shown(b); return x !== null && y !== null ? hours(y - x) : ""; };

  // ---- 2 totals
  const setTotal = async (key: TotalKey, value: number | null, measured: boolean, source: string) => { await api.post({ action: "closeout", part: "totals", data: { [key]: { value, measured, source, t: isoAt(t0, ctx.cursor) } } }); };
  const typedTotal = (key: TotalKey) => {
    const n = Number((typed[`total-${key}`] ?? "").replace(",", "."));
    if (!(typed[`total-${key}`] ?? "").trim() || !Number.isFinite(n) || n < 0) { setSay("Type the figure as a number."); return; }
    setSay("");
    void setTotal(key, n, true, "Typed by the anaesthetist");
  };

  // ---- 3 score
  const score = c.score ?? {};
  const putScore = (next: Record<string, number>) => { void api.post({ action: "closeout", part: "score", data: next }); };
  const total = scoreTotal(c.score);

  // ---- 3b block at handover (a neuraxial case): values, no pass or fail rule
  const block: CloseBlock = c.block ?? {};
  const putBlock = (next: CloseBlock) => { void api.post({ action: "closeout", part: "block", data: next }); };
  const lastOf = (entry: string) => [...activeEntries(record)].filter((item) => item.entry === entry).sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
  const lastHeight = lastOf("block_height");
  const lastBromage = lastOf("bromage");
  const proposedBlock: CloseBlock = {
    ...(lastHeight?.left && lastHeight.right ? { left: lastHeight.left, right: lastHeight.right, ...(lastHeight.method ? { method: lastHeight.method } : {}) } : {}),
    ...(lastBromage?.score !== undefined ? { bromage: lastBromage.score } : {}),
    ...(lastHeight ? { sensory_t: lastHeight.t } : {}),
  };
  const blockCan = Object.keys(proposedBlock).some((key) => block[key as keyof CloseBlock] === undefined);
  const typedSensory = () => {
    const ms = clockToMs(t0, typed["block-sensory"] ?? "", ctx.cursor);
    if (ms === null) { setSay(`"${typed["block-sensory"] ?? ""}" is not a clock time. Type it as 14:30.`); return; }
    setSay("");
    putBlock({ ...block, sensory_t: isoAt(t0, ms) });
  };

  // ---- 4 orders
  const setOrder = (key: string, value: unknown) => setOrderEdits((held) => ({ ...held, [key]: value }));
  const drugRow = (key: string): DrugOrder => (orders[key] && typeof orders[key] === "object" && !Array.isArray(orders[key]) ? (orders[key] as DrugOrder) : {});
  const usual = async () => {
    if (!signer.trim()) { setSay("Type the name of the anaesthetist first."); return; }
    try {
      const response = await fetch(`/api/anaes-record?usual=${encodeURIComponent(signer.trim())}`, { cache: "no-store" });
      const body = (await response.json()) as { usual?: Record<string, unknown> | null };
      if (!body.usual) { setSay(`No usual set is stored under ${signer.trim()} yet. Fill the orders and press "Keep as my usual".`); return; }
      setOrderEdits({ ...Object.fromEntries(Object.keys(c.orders ?? {}).map((key) => [key, ""])), ...body.usual }); setSay("Filled with your usual set. Check it and save the orders.");
    } catch { setSay("The usual set could not be read. Please try again."); }
  };
  // The numb-limb default is kept in "my usual" only when the anaesthetist edited or retyped it.
  const usualOrders = orders.other === NUMB_LIMB_ORDER && orderEdits.other === undefined ? Object.fromEntries(Object.entries(orders).filter(([key]) => key !== "other")) : orders;
  const keepUsual = async () => {
    if (!signer.trim()) { setSay("Type the name of the anaesthetist first."); return; }
    try {
      const response = await fetch("/api/anaes-record", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "usual_save", name: signer.trim(), orders: usualOrders }) });
      const body = (await response.json()) as { error?: string };
      setSay(response.ok ? `Kept as the usual set of ${signer.trim()}.` : body.error ?? "That could not be kept.");
    } catch { setSay("That could not be kept. Please try again."); }
  };

  // ---- 5 transfer
  const saveTransfer = async () => {
    if (!transferTo) { setSay("Choose Recovery or ICU."); return; }
    const when = (typed.transfer ?? "").trim();
    const ms = !when || /^now$/i.test(when) ? ctx.cursor : clockToMs(t0, when, ctx.cursor);
    if (ms === null) { setSay(`"${when}" is not a clock time. Type it as 14:30, or leave it for Now.`); return; }
    setSay("");
    const done = await api.post({ action: "closeout", part: "transfer", data: { to: transferTo, t: isoAt(t0, ms) } });
    if (done) setTransferEdit(null);
  };

  const sign = async () => { setSay(""); const done = await api.post({ action: "sign", name: signer.trim() }); if (done) setSay(""); };

  return (
    <div data-rec-closeout className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={ctx.tech.localOnly ? "Nurse or anaesthetist (signs the record)" : "Anaesthetist (signs the record)"}><input aria-label="Anaesthetist" value={signer} onChange={(event) => rememberSigner(event.target.value)} disabled={locked} style={fieldStyle(touch)} className={`${inputClass(touch)} w-56`} /></Field>
        {locked && <span className="text-[12px] font-semibold text-emerald-800" data-rec-signed>Signed by {record.signed?.name}, {localClock(record.signed!.at)}.</span>}
        {locked && <Btn touch={touch} tone="warn" id="reopen" onClick={() => { void api.post({ action: "reopen" }).then((done) => { if (done) setSay("The signature was cleared. The record is open again and not signed."); }); }}>Reopen</Btn>}
      </div>
      {say && <Say id="closeout-say">{say}</Say>}
      {api.error && <Say tone="bad" id="error">{api.error}</Say>}
      {api.missing.length > 0 && <ul data-rec-missing className="list-disc pl-5 text-[12px] font-semibold text-rose-800">{api.missing.map((line) => <li key={line}>{line}</li>)}</ul>}
      <fieldset disabled={locked} className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <Section id="times" title="1. Times">
          <div className="flex flex-col gap-1">
            {TIME_KEYS.map((key) => {
              const done = c.times?.[key];
              const proposal = proposals.times[key];
              return (
                <div key={key} data-rec-time={key} className="flex flex-wrap items-end gap-1.5">
                  <span className="w-32 shrink-0 text-[12px] font-semibold">{TIME_LABEL[key]}</span>
                  <span className="min-w-[10rem] flex-1 text-[12px]" data-rec-time-value>{done ? <><b className="font-mono">{clockOf(done.t)}</b> confirmed. {done.source}</> : proposal ? <><b className="font-mono">{ctx.clock(proposal.ms)}</b> proposed. {proposal.source}</> : "No time found. Type one."}</span>
                  <Btn touch={touch} tone="go" id={`confirm-time-${key}`} disabled={!proposal} onClick={() => proposal && void setTime(key, proposal.ms, proposal.source)}>Confirm</Btn>
                  {input(`time-${key}`, { label: "Clock time", placeholder: "14:30" })}
                  <Btn touch={touch} id={`set-time-${key}`} onClick={() => typedTime(key)}>Set</Btn>
                </div>
              );
            })}
            <p className="text-[12px] text-zinc-700" data-rec-spans>Anaesthesia time {span("anaes_start", "anaes_end") || "not known yet"}. Surgery time {span("surgery_start", "surgery_end") || "not known yet"}.</p>
          </div>
        </Section>
        <Section id="totals" title="2. Totals">
          <div className="flex flex-col gap-1">
            {TOTAL_KEYS.map((key) => {
              const done = c.totals?.[key];
              const proposal = proposals.totals[key];
              return (
                <div key={key} data-rec-total={key} className="flex flex-wrap items-end gap-1.5">
                  <span className="w-32 shrink-0 text-[12px] font-semibold">{TOTAL_LABEL[key]}</span>
                  <span className="min-w-[10rem] flex-1 text-[12px]" data-rec-total-value>{done ? (done.measured ? <><b>{done.value} {TOTAL_UNIT[key]}</b> confirmed. {done.source}</> : <b>Not measured</b>) : <>{proposal.text}{proposal.source ? `. ${proposal.source}` : ""}</>}</span>
                  <Btn touch={touch} tone="go" id={`confirm-total-${key}`} disabled={proposal.value === null} onClick={() => void setTotal(key, proposal.value, true, proposal.source)}>Confirm</Btn>
                  {input(`total-${key}`, { label: `New figure, ${TOTAL_UNIT[key]}` })}
                  <Btn touch={touch} id={`set-total-${key}`} onClick={() => typedTotal(key)}>Set</Btn>
                  <Btn touch={touch} id={`unmeasured-${key}`} onClick={() => void setTotal(key, null, false, "Not measured")}>Not measured</Btn>
                </div>
              );
            })}
          </div>
        </Section>
        <Section id="score" title="3. Recovery score (Modified Aldrete)">
          <div className="flex flex-col gap-1">
            {SCORE_KEYS.map((key) => (
              <div key={key} data-rec-score={key} className="flex flex-wrap items-center gap-1">
                <span className="w-32 shrink-0 text-[12px] font-semibold">{SCORE_WORDS[key].label}</span>
                {[0, 1, 2].map((n) => <Btn key={n} touch={touch} active={score[key] === n} id={`score-${key}-${n}`} title={SCORE_WORDS[key].options[n]} onClick={() => putScore({ ...score, [key]: n })}>{n}</Btn>)}
                <span className="text-[11px] text-zinc-600">{score[key] !== undefined ? SCORE_WORDS[key].options[score[key] as number] : ""}</span>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Btn touch={touch} id="score-all2" onClick={() => putScore(Object.fromEntries(SCORE_KEYS.map((key) => [key, 2])))}>All 2</Btn>
              <span className="text-[12px] font-bold" data-rec-score-total>{total !== null ? `Total ${total} of 12` : "Total not complete"}</span>
              <span className="text-[12px] text-zinc-700">{DISCHARGE_RULE}.</span>
            </div>
          </div>
        </Section>
        {ctx.tech.neuraxial && (
          <Section id="block" title="3b. Block at handover (values only, no pass or fail)">
            <div className="flex flex-col gap-1" data-rec-block>
              <div className="flex flex-wrap items-end gap-1.5" data-rec-block-height>
                <span className="w-32 shrink-0 text-[12px] font-semibold">Block height</span>
                {(["left", "right"] as const).map((side) => (
                  <Field key={side} label={side === "left" ? "Left side" : "Right side"}>
                    <select aria-label={side === "left" ? "Handover left level" : "Handover right level"} value={block[side] ?? ""} onChange={(event) => putBlock({ ...block, [side]: event.target.value || undefined, ...(side === "left" && !block.right && event.target.value ? { right: event.target.value } : {}) })} style={selectStyle(touch)} className={`${inputClass(touch)} w-24`}><option value="">Not set</option>{DERMATOMES.map((d) => <option key={d} value={d}>{d}</option>)}</select>
                  </Field>
                ))}
                {HEIGHT_METHODS.map((method) => <Btn key={method} touch={touch} active={block.method === method} id={`block-method-${method}`} onClick={() => putBlock({ ...block, method })}>{method === "cold" ? "Cold" : "Pinprick"}</Btn>)}
              </div>
              <div className="flex flex-wrap items-center gap-1" data-rec-block-bromage>
                <span className="w-32 shrink-0 text-[12px] font-semibold">Bromage score</span>
                {[0, 1, 2, 3].map((n) => <Btn key={n} touch={touch} active={block.bromage === n} id={`block-bromage-${n}`} title={BROMAGE_WORDS[n]} onClick={() => putBlock({ ...block, bromage: n })}>{n}</Btn>)}
                <span className="text-[11px] text-zinc-600">{block.bromage !== undefined ? BROMAGE_WORDS[block.bromage] : ""}</span>
              </div>
              <div className="flex flex-wrap items-end gap-1.5" data-rec-block-sensory>
                <span className="w-32 shrink-0 text-[12px] font-semibold">Last sensory check</span>
                <span className="min-w-[8rem] text-[12px]" data-rec-block-sensory-value>{block.sensory_t ? <b className="font-mono">{clockOf(block.sensory_t)}</b> : "Not set"}</span>
                {input("block-sensory", { label: "Clock time", placeholder: "14:30" })}
                <Btn touch={touch} id="block-sensory-set" onClick={typedSensory}>Set</Btn>
              </div>
              <div className="flex flex-wrap items-center gap-1" data-rec-block-urine>
                <span className="w-32 shrink-0 text-[12px] font-semibold">Urine</span>
                {(["passed", "catheter"] as const).map((urine) => <Btn key={urine} touch={touch} active={block.urine === urine} id={`block-urine-${urine}`} onClick={() => putBlock({ ...block, urine: block.urine === urine ? undefined : urine })}>{urine === "passed" ? "Passed" : "Catheter"}</Btn>)}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Btn touch={touch} tone="go" id="block-use-last" disabled={!blockCan} onClick={() => putBlock({ ...proposedBlock, ...Object.fromEntries(Object.entries(block).filter(([, v]) => v !== undefined)) })}>Fill from the last checks</Btn>
                <span className="text-[11px] text-zinc-600" data-rec-block-last>{lastHeight || lastBromage ? `Last checks in the record: ${[lastHeight ? `height ${lastHeight.left === lastHeight.right ? lastHeight.left : `${lastHeight.left}/${lastHeight.right}`} at ${clockOf(lastHeight.t)}` : "", lastBromage ? `Bromage ${lastBromage.score} at ${clockOf(lastBromage.t)}` : ""].filter(Boolean).join("; ")}.` : "No block height or Bromage score in the record yet."}</span>
              </div>
            </div>
          </Section>
        )}
        <Section id="orders" title="4. Recovery orders">
          <div className="flex flex-col gap-1">
            {DRUG_ORDER_KEYS.map(([key, label]) => {
              const row = drugRow(key);
              return (
                <div key={key} data-rec-order={key} className="flex flex-wrap items-end gap-1.5">
                  <span className="w-32 shrink-0 text-[12px] font-semibold">{label}</span>
                  <Field label="Drug"><input aria-label={`${label} drug`} value={row.drug ?? ""} onChange={(event) => setOrder(key, { ...row, drug: event.target.value })} style={fieldStyle(touch)} className={`${inputClass(touch)} w-32`} /></Field>
                  <Field label="Dose"><input aria-label={`${label} dose`} value={row.dose ?? ""} onChange={(event) => setOrder(key, { ...row, dose: event.target.value })} style={fieldStyle(touch)} className={`${inputClass(touch)} w-20`} /></Field>
                  <Field label="Route"><select aria-label={`${label} route`} value={row.route ?? ""} onChange={(event) => setOrder(key, { ...row, route: event.target.value })} style={selectStyle(touch)} className={`${inputClass(touch)} w-20`}><option value="" />{ROUTES.map((route) => <option key={route} value={route}>{route}</option>)}</select></Field>
                  <Field label="How often"><input aria-label={`${label} how often`} placeholder="every 8 hours" value={row.freq ?? ""} onChange={(event) => setOrder(key, { ...row, freq: event.target.value })} style={textStyle(touch)} className={`${inputClass(touch)} w-32`} /></Field>
                </div>
              );
            })}
            <div className="flex flex-wrap items-end gap-1.5">
              {([["fluids", "Fluids", "w-48"], ["nbm", "Nil by mouth, hours", "w-20"], ["liquids", "Liquids from", "w-20"], ["food", "Food from", "w-20"], ["o2", "Oxygen, L/min", "w-20"], ["vitals", "Vitals every", "w-24"], ["mobilise", "Mobilisation at", "w-28"]] as const).map(([key, label, w]) => (
                <Field key={key} label={label}><input aria-label={label} value={String(orders[key] ?? "")} onChange={(event) => setOrder(key, event.target.value)} style={fieldStyle(touch)} className={`${inputClass(touch)} ${w}`} /></Field>
              ))}
              <Field label="Oxygen by"><select aria-label="Oxygen by" value={String(orders.o2dev ?? "")} onChange={(event) => setOrder("o2dev", event.target.value)} style={selectStyle(touch)} className={`${inputClass(touch)} w-32`}><option value="" /><option value="nasal cannula">nasal cannula</option><option value="mask">mask</option></select></Field>
              <Field label="Other instructions"><input aria-label="Other instructions" value={String(orders.other ?? "")} onChange={(event) => setOrder("other", event.target.value)} style={fieldStyle(touch)} className={`${inputClass(touch)} w-64`} /></Field>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Btn touch={touch} tone="go" id="save-orders" onClick={() => void api.post({ action: "closeout", part: "orders", data: orders }).then((done) => { if (done) { setOrderEdits({}); setSay("Recovery orders saved."); } })}>Save orders</Btn>
              <Btn touch={touch} id="my-usual" onClick={() => void usual()}>My usual</Btn>
              <Btn touch={touch} id="keep-usual" onClick={() => void keepUsual()}>Keep as my usual</Btn>
            </div>
          </div>
        </Section>
        <Section id="transfer" title="5. Transfer">
          <div className="flex flex-wrap items-end gap-1.5">
            {(["Recovery", "ICU"] as const).map((to) => <Btn key={to} touch={touch} active={transferTo === to} id={`to-${to}`} onClick={() => setTransferEdit(to)}>{to}</Btn>)}
            {input("transfer", { label: "Time (Now, or 14:30)", w: "w-28", placeholder: "Now" })}
            <Btn touch={touch} tone="go" id="save-transfer" onClick={() => void saveTransfer()}>Save transfer</Btn>
            {c.transfer && <span className="text-[12px]" data-rec-transfer-value>Transfer to <b>{c.transfer.to}</b> at <b className="font-mono">{clockOf(c.transfer.t)}</b>.</span>}
          </div>
        </Section>
        <Section id="sign" title="6. Sign">
          <div className="flex flex-wrap items-center gap-2">
            <Btn touch={touch} tone="go" id="sign" disabled={locked} onClick={() => void sign()}>Sign record</Btn>
            <span className="text-[11px] text-zinc-600">Signing needs a technique, {ctx.tech.localOnly ? "" : "the airway card, "}the four times in order, the six totals and the transfer.</span>
          </div>
        </Section>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        {!locked && !sure && <Btn touch={touch} tone="quiet" id="startover" onClick={() => setSure(true)}>Start over</Btn>}
        {!locked && sure && <><span className="text-[12px] font-semibold text-rose-800">Start a new record? The old one is kept aside, nothing is deleted.</span><Btn touch={touch} tone="warn" id="startover-yes" onClick={() => { setSure(false); void api.post({ action: "startover" }).then((done) => { if (done) { setSay("A new record was started. The old one was kept aside."); setOrderEdits({}); setTransferEdit(null); } }); }}>Yes, start over</Btn><Btn touch={touch} id="startover-no" onClick={() => setSure(false)}>No</Btn></>}
      </div>
    </div>
  );
}
