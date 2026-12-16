"use client";

import { useState } from "react";
import { airwayLine, CARDS, clockToMs, isoAt, summaryOf, type CardKey } from "@/lib/anaes-record/model";
import { AIRWAY_TYPES, DRUG_UNITS, TECHNIQUES, TRAY_PRESETS, nameCap, unitLabel, saneTray, type TrayItem } from "@/lib/anaes-record/vocab";
import { Btn, Field, fieldStyle, inputClass, selectStyle, textStyle, Say, type RecCtx } from "./ui";
import { antibioticStates } from "@/lib/anaes-record/apply";
import { airwayStanding, trayOf } from "./during-tab";

type Draft = Record<string, unknown>;
type FieldDef = { key: string; label: string; kind: "text" | "number" | "select" | "yesno"; options?: string[]; w?: string; when?: (d: Draft) => boolean; placeholder?: string };

const yn = (key: string, label: string, when?: FieldDef["when"]): FieldDef => ({ key, label, kind: "yesno", when });
const txt = (key: string, label: string, w = "w-24", when?: FieldDef["when"]): FieldDef => ({ key, label, kind: "text", w, when });
const numf = (key: string, label: string, when?: FieldDef["when"]): FieldDef => ({ key, label, kind: "number", w: "w-20", when });
const sel = (key: string, label: string, options: string[], when?: FieldDef["when"], w = "w-32"): FieldDef => ({ key, label, kind: "select", options, when, w });

const has = (tech: string) => (d: Draft) => Array.isArray(d.techniques) && (d.techniques as string[]).includes(tech);

const FIELDS: Record<Exclude<CardKey, "antibiotic" | "tray">, FieldDef[]> = {
  before: [
    sel("asa", "ASA", ["1", "2", "3", "4", "5", "6"], undefined, "w-20"), sel("mallampati", "Mallampati", ["I", "II", "III", "IV"], undefined, "w-24"), numf("weight", "Weight, kg"), txt("npo", "NPO since", "w-32"),
    txt("allergy", "Allergy", "w-40"), numf("sbp", "Pressure, systolic"), numf("dbp", "Pressure, diastolic"), numf("pulse", "Pulse"), numf("spo2", "SpO₂, %"), txt("premed", "Premedication", "w-40"),
  ],
  technique: [
    yn("general.rsi", "Rapid sequence", has("general")), sel("general.route", "Induction", ["intravenous", "inhalation"], has("general")),
    txt("spinal.level", "Spinal level", "w-20", has("spinal")), sel("spinal.position", "Position", ["sitting", "lateral"], has("spinal"), "w-24"), sel("spinal.needle", "Needle, G", ["25", "26", "27"], has("spinal"), "w-20"),
    txt("spinal.drug", "Drug", "w-32", has("spinal")), numf("spinal.conc", "Conc. %", has("spinal")), numf("spinal.volume", "Volume, mL", has("spinal")), txt("spinal.adjuvant", "Adjuvant", "w-28", has("spinal")), numf("spinal.attempts", "Attempts", has("spinal")), yn("spinal.us", "Ultrasound", has("spinal")),
    txt("epidural.level", "Epidural level", "w-20", has("epidural")), numf("epidural.depth", "Catheter depth, cm", has("epidural")), txt("epidural.drug", "Drug", "w-32", has("epidural")), txt("epidural.notes", "Notes", "w-40", has("epidural")),
    txt("nerve block.name", "Block", "w-36", has("nerve block")), sel("nerve block.side", "Side", ["left", "right", "both"], has("nerve block"), "w-24"), sel("nerve block.guide", "Guided by", ["ultrasound", "nerve stimulator"], has("nerve block")), txt("nerve block.needle", "Needle", "w-24", has("nerve block")),
    txt("nerve block.drug", "Drug", "w-32", has("nerve block")), numf("nerve block.conc", "Conc. %", has("nerve block")), numf("nerve block.volume", "Volume, mL per side", has("nerve block")),
    sel("sedation.route", "Sedation", ["intravenous", "intramuscular"], has("sedation")),
    txt("local infiltration.drug", "Drug", "w-32", has("local infiltration")), numf("local infiltration.conc", "Conc. %", has("local infiltration")), numf("local infiltration.volume", "Volume, mL", has("local infiltration")),
  ],
  airway: [
    sel("type", "Airway", [...AIRWAY_TYPES], undefined, "w-44"),
    numf("flow", "Oxygen flow, L/min", (d) => typeof d.type === "string" && ["face mask", "nasal cannula", "simple oxygen mask", "non-rebreather mask"].includes(d.type)),
    sel("size", "LMA size", ["1", "1.5", "2", "2.5", "3", "4", "5"], (d) => d.type === "laryngeal mask", "w-20"),
    sel("route", "Tube", ["oral", "nasal"], (d) => d.type === "tracheal tube", "w-20"), txt("size", "Tube size", "w-16", (d) => d.type === "tracheal tube"), numf("taped", "Taped at, cm", (d) => d.type === "tracheal tube"), numf("attempts", "Attempts", (d) => d.type === "tracheal tube"),
    sel("scope", "Laryngoscopy", ["direct", "video"], (d) => d.type === "tracheal tube", "w-24"), sel("grade", "Cormack grade", ["I", "II", "III", "IV"], (d) => d.type === "tracheal tube", "w-20"), yn("difficult", "Difficult", (d) => d.type === "tracheal tube"), yn("breath", "Breath sounds confirmed", (d) => d.type === "tracheal tube"),
    sel("vent", "Ventilation", ["spontaneous", "controlled"], (d) => d.type !== undefined && d.type !== "" && d.type !== "none", "w-28"), sel("throat", "Throat pack", ["in", "out"], undefined, "w-20"),
  ],
  lines: [
    txt("iv1.site", "IV 1 site", "w-28"), numf("iv1.gauge", "IV 1 gauge"), txt("iv2.site", "IV 2 site", "w-28"), numf("iv2.gauge", "IV 2 gauge"),
    yn("art", "Arterial line"), txt("art.site", "Site", "w-24", (d) => d.art === true), yn("cvc", "Central line"), txt("cvc.site", "Site", "w-24", (d) => d.cvc === true), yn("foley", "Urinary catheter"), numf("foley.size", "Size, Fr", (d) => d.foley === true),
    yn("ngt", "Nasogastric tube"), yn("warmer", "Fluid warmer"), yn("blanket", "Warming blanket"), yn("eyes", "Eye care"), yn("padded", "Pressure points padded"),
  ],
};

const TITLE: Record<CardKey, string> = { before: "Before anaesthesia", technique: "Technique", airway: "Airway", lines: "Lines and equipment", antibiotic: "Antibiotic", tray: "Drug tray" };

/** True when the row typed here differs from the stored row at the same place (name, dose, unit or time). */
function abxChanged(row: Record<string, unknown>, stored: unknown, i: number): boolean {
  const old = Array.isArray(stored) ? (stored[i] as Record<string, unknown> | undefined) : undefined;
  if (!old) return true;
  return String(old.name ?? "").trim().toLowerCase() !== String(row.name ?? "").trim().toLowerCase() || Number(old.dose ?? 0) !== Number(row.dose ?? 0) || String(old.unit ?? "mg") !== String(row.unit ?? "mg") || String(old.when ?? "Now") !== String(row.when ?? "Now");
}

/** True when a typed value is the value the PAC (or the monitor) gave: same words, or the same number. */
export function sameValue(a: unknown, b: unknown): boolean {
  const x = String(a ?? "").trim().toLowerCase();
  const y = String(b ?? "").trim().toLowerCase();
  if (x === y) return true;
  return x !== "" && y !== "" && Number.isFinite(Number(x)) && Number.isFinite(Number(y)) && Number(x) === Number(y);
}

/** The small mark under a field of the Before card: where its value came from, or what it replaced. */
const Mark = ({ text }: { text: string }) => <span data-rec-mark className="text-[9px] font-semibold uppercase leading-none tracking-wide text-sky-800">{text}</span>;

function Control({ def, draft, set, touch, mark = null }: { def: FieldDef; draft: Draft; set: (key: string, value: unknown) => void; touch: boolean; mark?: string | null }) {
  const value = draft[def.key];
  if (def.kind === "yesno") {
    return (
      <Field label={def.label}>
        <span className="inline-flex gap-0.5">{[true, false].map((v) => <Btn key={String(v)} touch={touch} active={value === v} onClick={() => set(def.key, v)}>{v ? "Yes" : "No"}</Btn>)}</span>
      </Field>
    );
  }
  if (def.kind === "select") {
    return (
      <Field label={def.label}><select aria-label={def.label} value={typeof value === "string" ? value : ""} onChange={(event) => set(def.key, event.target.value)} style={selectStyle(touch)} className={`${inputClass(touch)} ${def.w ?? "w-28"}`}><option value="">{def.key === "asa" || def.key === "mallampati" ? "Not recorded" : "Choose"}</option>{def.options?.map((option) => <option key={option} value={option}>{option}</option>)}</select>{mark && <Mark text={mark} />}</Field>
    );
  }
  return (
    <Field label={def.label}><input aria-label={def.label} inputMode={def.kind === "number" ? "decimal" : "text"} placeholder="Not recorded" value={typeof value === "string" || typeof value === "number" ? String(value) : ""} onChange={(event) => set(def.key, event.target.value)} style={textStyle(touch)} className={`${inputClass(touch)} ${def.w ?? "w-24"}`} />{mark && <Mark text={mark} />}</Field>
  );
}

export function SetupTab({ ctx, drafts, setDrafts }: { ctx: RecCtx; drafts: Partial<Record<CardKey, Draft>>; setDrafts: (next: Partial<Record<CardKey, Draft>>) => void }) {
  const { record, api, touch } = ctx;
  const [open, setOpen] = useState<CardKey | null>(null);
  const [say, setSay] = useState("");
  const stored = (card: CardKey): Draft | undefined => { const data = record.setup[card]?.data as Draft | undefined; return data && card === "tray" ? { ...data, items: saneTray(data.items) } : data; };
  const draftOf = (card: CardKey): Draft => drafts[card] ?? stored(card) ?? (card === "before" ? Object.fromEntries(Object.entries(ctx.before).map(([key, fill]) => [key, fill.value])) : card === "tray" ? { items: trayOf(ctx).items } : card === "antibiotic" ? { rows: [] } : {});
  const put = (card: CardKey, next: Draft) => setDrafts({ ...drafts, [card]: next });
  const setField = (card: CardKey) => (key: string, value: unknown) => put(card, { ...draftOf(card), [key]: value });

  const signed = Boolean(record.signed);
  const confirm = async (card: CardKey) => {
    setSay("");
    if (signed) return;
    let data = draftOf(card);
    if (card === "technique" && !(Array.isArray(data.techniques) && data.techniques.length)) { setSay("Choose at least one technique first."); return; }
    if (card === "airway" && !data.type) { setSay("Choose the airway first (or None)."); return; }
    if (card === "antibiotic") {
      const rows = (Array.isArray(data.rows) ? (data.rows as Record<string, unknown>[]) : []).filter((row) => typeof row.name === "string" && row.name.trim());
      const made: Record<string, unknown>[] = [];
      for (const row of rows) {
        const typed = typeof row.when === "string" && row.when.trim() ? row.when.trim() : "Now";
        // A row keeps the time it was confirmed with: "Now" becomes the clock time of this first confirmation, and a row whose shown time was not changed is never moved.
        const held = typeof row.t === "string" && Number.isFinite(Date.parse(row.t)) ? Date.parse(row.t) - Date.parse(ctx.t0) : null;
        const unchanged = held !== null && typed === ctx.clock(held);
        const ms = unchanged ? held : /^now$/i.test(typed) ? ctx.cursor : clockToMs(ctx.t0, typed, ctx.cursor);
        if (ms === null) { setSay(`"${typed}" is not a clock time. Type it as 14:30, or Now.`); return; }
        const dose = typeof row.dose === "string" ? Number(row.dose) : (row.dose as number);
        made.push({ name: String(row.name).trim().toLowerCase(), ...(Number.isFinite(dose) && dose > 0 ? { dose, unit: row.unit ?? "mg" } : {}), when: unchanged ? typed : ctx.clock(ms), t: unchanged ? (row.t as string) : isoAt(ctx.t0, ms) });
      }
      data = { rows: made };
    }
    if (card === "tray") data = { items: (Array.isArray(data.items) ? (data.items as TrayItem[]) : []).filter((item) => item.name && item.dose > 0) };
    const stored = await api.post({ action: "setup", card, data });
    if (stored) { setOpen(null); setDrafts({ ...drafts, [card]: undefined }); }
  };

  // A local case has no airway card.
  const cards = ctx.tech.localOnly ? CARDS.filter((card) => card !== "airway") : CARDS;
  const confirmed = cards.filter((card) => record.setup[card]).length;
  const asPlanned = () => {
    if (!ctx.planned) return;
    setDrafts({
      ...drafts,
      ...(ctx.planned.techniques.length ? { technique: { ...draftOf("technique"), techniques: ctx.planned.techniques } } : {}),
      ...(ctx.planned.airway ? { airway: { ...draftOf("airway"), type: ctx.planned.airway, ...(ctx.planned.airway !== "none" && !draftOf("airway").vent ? { vent: "controlled" } : {}) } } : {}),
    });
    setOpen(ctx.planned.techniques.length ? "technique" : "airway");
    setSay("Filled from the plan. Check each card and confirm it.");
  };

  const body = (card: CardKey) => {
    const draft = draftOf(card);
    if (card === "technique") {
      const chosen = Array.isArray(draft.techniques) ? (draft.techniques as string[]) : [];
      return (
        <div className="flex flex-wrap items-end gap-1.5">
          <div className="flex w-full flex-wrap gap-1" data-rec-techniques>{TECHNIQUES.map((tech) => <Btn key={tech} touch={touch} active={chosen.includes(tech)} id={`tech-${tech}`} onClick={() => put(card, { ...draft, techniques: chosen.includes(tech) ? chosen.filter((item) => item !== tech) : [...chosen, tech] })}>{tech.charAt(0).toUpperCase() + tech.slice(1)}</Btn>)}</div>
          {FIELDS.technique.filter((def) => !def.when || def.when(draft)).map((def) => <Control key={def.key} def={def} draft={draft} set={setField(card)} touch={touch} />)}
        </div>
      );
    }
    if (card === "airway") {
      return (
        <div className="flex flex-wrap items-end gap-1.5">
          {FIELDS.airway.filter((def) => !def.when || def.when(draft)).map((def, i) => <Control key={`${def.key}-${i}`} def={def} draft={draft} set={setField(card)} touch={touch} />)}
          {draft.type === "tracheal tube" && <span className="text-[11px] font-semibold text-zinc-700" data-rec-etco2>EtCO₂: {ctx.etco2Detected ? "detected" : "not captured"}</span>}
        </div>
      );
    }
    if (card === "before") {
      return (
        <div className="flex flex-wrap items-end gap-1.5">
          {FIELDS.before.map((def) => {
            const fill = ctx.before[def.key];
            const mark = fill ? (sameValue(draft[def.key], fill.value) ? fill.mark : `Changed. ${fill.mark}: ${fill.value}`) : null;
            return <Control key={def.key} def={def} draft={draft} set={setField(card)} touch={touch} mark={mark} />;
          })}
          {Object.keys(ctx.before).length > 0 && <span data-rec-before-note className="w-full text-[11px] text-zinc-600">Filled from the PAC and the first monitor values. Confirm, or change what is different today.</span>}
        </div>
      );
    }
    if (card === "lines") {
      return (
        <div className="flex flex-wrap items-end gap-1.5">
          {FIELDS.lines.filter((def) => !def.when || def.when(draft)).map((def) => <Control key={def.key} def={def} draft={draft} set={setField(card)} touch={touch} />)}
          <p className="w-full text-[11px] text-zinc-700" data-rec-detected>Detected by the OR Box: {ctx.detected.length ? ctx.detected.join(", ") : "nothing captured"}.</p>
        </div>
      );
    }
    if (card === "antibiotic") {
      const rows = Array.isArray(draft.rows) ? (draft.rows as Record<string, unknown>[]) : [];
      const change = (i: number, key: string, value: unknown) => put(card, { rows: rows.map((row, at) => (at === i ? { ...row, [key]: value } : row)) });
      return (
        <div className="flex flex-col gap-1">
          {rows.map((row, i) => (
            <div key={i} className="flex flex-wrap items-end gap-1.5" data-rec-abx={i}>
              <Field label="Antibiotic"><input aria-label="Antibiotic" value={String(row.name ?? "")} onChange={(event) => change(i, "name", event.target.value)} style={textStyle(touch)} className={`${inputClass(touch)} w-36`} /></Field>
              <Field label="Dose"><input aria-label="Dose" inputMode="decimal" value={String(row.dose ?? "")} onChange={(event) => change(i, "dose", event.target.value)} style={fieldStyle(touch)} className={`${inputClass(touch)} w-20`} /></Field>
              <Field label="Unit"><select aria-label="Unit" value={String(row.unit ?? "mg")} onChange={(event) => change(i, "unit", event.target.value)} style={selectStyle(touch)} className={`${inputClass(touch)} w-20`}>{[...DRUG_UNITS, "g"].map((unit) => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}</select></Field>
              <Field label="Time"><input aria-label="Time" placeholder="Now or 14:30" value={String(row.when ?? "Now")} onChange={(event) => change(i, "when", event.target.value)} style={textStyle(touch)} className={`${inputClass(touch)} w-28`} /></Field>
              {antibioticStates(record)[i] === "cancelled" && !abxChanged(rows[i], record.setup.antibiotic?.data.rows, i) && <span className="self-center text-[11px] font-semibold text-zinc-600" data-rec-abx-cancelled>cancelled</span>}
              <Btn touch={touch} tone="warn" onClick={() => put(card, { rows: rows.filter((_, at) => at !== i) })}>Remove</Btn>
            </div>
          ))}
          <div><Btn touch={touch} id="abx-add" onClick={() => put(card, { rows: [...rows, { name: "", dose: "", unit: "mg", when: "Now" }] })}>+ Antibiotic</Btn></div>
        </div>
      );
    }
    const items = Array.isArray(draft.items) ? (draft.items as TrayItem[]) : [];
    const change = (i: number, key: string, value: unknown) => put(card, { items: items.map((item, at) => (at === i ? { ...item, [key]: value } : item)) });
    const techniques = Array.isArray(drafts.technique?.techniques) ? (drafts.technique?.techniques as string[]) : [];
    return (
      <div className="flex flex-col gap-1">
        <p className="text-[11px] font-semibold text-amber-800" data-rec-presets>Presets. Check each dose.</p>
        <div className="flex flex-wrap gap-1.5">
          {items.map((item, i) => (
            <span key={`${item.name}-${i}`} className="inline-flex items-end gap-1 rounded-sm border border-zinc-300 bg-white p-1" data-rec-tray-item={item.name}>
              <span className="self-center text-[12px] font-semibold">{nameCap(item.name)}{item.also ? ` + ${nameCap(item.also.name)} ${item.also.dose}` : ""}</span>
              <input aria-label={`Dose of ${item.name}`} inputMode="decimal" value={String(item.dose)} onChange={(event) => { const n = Number(event.target.value); change(i, "dose", Number.isFinite(n) ? n : 0); }} style={fieldStyle(touch)} className={`${inputClass(touch)} w-16`} />
              <span className="self-center text-[11px] text-zinc-600">{unitLabel(item.unit)}</span>
              <Btn touch={touch} tone="warn" onClick={() => put(card, { items: items.filter((_, at) => at !== i) })}>Remove</Btn>
            </span>
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          <Btn touch={touch} onClick={() => put(card, { items: TRAY_PRESETS.general })}>General presets</Btn>
          <Btn touch={touch} onClick={() => put(card, { items: TRAY_PRESETS.spinal })}>Spinal presets</Btn>
          <Btn touch={touch} onClick={() => put(card, { items: TRAY_PRESETS.block })}>Block or local presets</Btn>
          <Btn touch={touch} id="tray-add" onClick={() => put(card, { items: [...items, { name: "", dose: 1, unit: "mg", entry: "other" }] })}>+ Drug</Btn>
          {techniques.length > 0 && <span className="self-center text-[11px] text-zinc-500">Technique: {techniques.join(", ")}</span>}
        </div>
        {items.some((item) => !item.name) && <p className="text-[11px] text-zinc-600">A new row needs a name: type it in the box that shows.</p>}
        {items.map((item, i) => (item.name ? null : <input key={`n${i}`} aria-label="Drug name" placeholder="Drug name" onChange={(event) => change(i, "name", event.target.value.trim().toLowerCase())} style={fieldStyle(touch)} className={`${inputClass(touch)} w-40`} />))}
      </div>
    );
  };

  const summary = (card: CardKey) => {
    const stored = record.setup[card];
    if (!stored) return null;
    if (card === "airway") return airwayLine(record)?.replace(/^Airway: /, "").replace(/ \(Anaesthesia record\)$/, "") ?? "";
    if (card === "antibiotic") {
      const states = antibioticStates(record);
      const rows = Array.isArray(stored.data.rows) ? (stored.data.rows as Record<string, unknown>[]) : [];
      const parts = rows.flatMap((row, i) => (typeof row.name === "string" && row.name.trim() ? [`${nameCap(row.name)}${typeof row.dose === "number" ? ` ${row.dose} ${unitLabel(String(row.unit ?? "mg"))}` : ""}${typeof row.when === "string" ? ` at ${row.when}` : ""}${states[i] === "cancelled" ? " (cancelled)" : ""}`] : []));
      if (parts.length) return parts.join("; ");
    }
    return summaryOf(card, stored.data) || "Confirmed";
  };

  return (
    <div data-rec-setup className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {ctx.planned && <Btn touch={touch} id="as-planned" onClick={asPlanned}>As planned</Btn>}
        <span className="text-[11px] text-zinc-600">{confirmed} of {cards.length} cards confirmed</span>
        {say && <Say id="setup-say">{say}</Say>}
        {api.error && <Say tone="bad" id="error">{api.error}</Say>}
        {signed && <Say id="setup-signed">Signed. Reopen to change.</Say>}
      </div>
      {cards.map((card) => {
        const stored = record.setup[card];
        const isOpen = open === card;
        return (
          <section key={card} data-rec-card={card} data-confirmed={stored ? "" : undefined} className="rounded-sm border border-zinc-300 bg-white px-2 py-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[12px] font-bold text-zinc-900">{TITLE[card]}</h3>
              {stored && !isOpen && <p data-rec-summary className="min-w-0 flex-1 break-words text-[12px] text-zinc-800">{summary(card)}</p>}
              {!stored && !isOpen && <p className="min-w-0 flex-1 text-[11px] text-zinc-500">{card === "before" && Object.keys(ctx.before).length > 0 ? ["PAC", "Monitor"].flatMap((mark) => { const own = Object.entries(ctx.before).filter(([, fill]) => fill.mark === mark); return own.length ? [`${mark}: ${summaryOf("before", Object.fromEntries(own.map(([key, fill]) => [key, fill.value]))).split("; ").join(", ").replace(/\bPulse\b/, "pulse")}`] : []; }).join("; ") : "Not confirmed"}</p>}
              {card === "before" && !stored && !isOpen && Object.keys(ctx.before).length > 0 && <Btn touch={touch} tone="go" id="confirm-before" disabled={signed} title={signed ? "Signed. Reopen to change." : "Confirm the card as filled from the PAC"} onClick={() => void confirm("before")}>Confirm</Btn>}
              {stored && isOpen && <span className="flex-1" />}
              <Btn touch={touch} id={`open-${card}`} disabled={signed} title={signed ? "Signed. Reopen to change." : undefined} onClick={() => setOpen(isOpen ? null : card)}>{isOpen ? "Close" : stored ? "Edit" : "Open"}</Btn>
            </div>
            {card === "airway" && (() => {
              const inEntry = airwayStanding(record);
              const type = isOpen ? String(draftOf("airway").type ?? "") : String(record.setup.airway?.data.type ?? "");
              const fits = !inEntry || (inEntry.entry === "intubation" ? type === "tracheal tube" : type === "laryngeal mask");
              if (fits || !type) return null;
              return <p data-rec-airway-in className="mt-0.5 text-[11px] font-semibold text-amber-800">An airway is in ({inEntry.entry === "intubation" ? "Intubation" : "LMA in"} at {ctx.clock(Date.parse(inEntry.t) - Date.parse(ctx.t0))}). Log its removal before changing the device.</p>;
            })()}
            {isOpen && (
              <div className="mt-1 flex flex-col gap-1.5">
                {body(card)}
                <div className="flex items-center gap-2"><Btn touch={touch} tone="go" id={`confirm-${card}`} disabled={signed} title={signed ? "Signed. Reopen to change." : undefined} onClick={() => void confirm(card)}>Confirm</Btn></div>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
