"use client";

import { useMemo, useState } from "react";
import { heardIds } from "@/lib/anaes-record/close";
import { activeEntries, airwayTypeOf, isoAt, techniquesOf, type RecEntry } from "@/lib/anaes-record/model";
import { lineOf } from "@/lib/handover/interventions";
import { toIntervention } from "@/lib/anaes-record/model";
import { DRUG_UNITS, DRUGS, FLUID_PRESETS, FLUID_QUICK, GASES, genericOf, drugSearch, INFUSION_RATES, INFUSIONS, runningOf, MORE_LINES, MORE_SURGICAL, nameCap, nameWords, OFFSETS_MIN, POSITIONS, PROBLEMS, TRAY_PRESETS, trayKeyOf, trayLine, unitLabel, drugClass, type Drug, type Infusion, type TrayItem, saneTray } from "@/lib/anaes-record/vocab";
import { BROMAGE_WORDS, DERMATOMES, HEIGHT_METHODS, LIMBS, RASS_SCALE, RASS_WORDS, rassText } from "@/lib/anaes-record/technique";
import { Btn, Field, fieldStyle, inputClass, selectStyle, Row, Say, type RecCtx } from "./ui";

/** The tray of this case: the confirmed card, else the preset of the technique (shown as presets), then the drugs added with "+ Drug". */
export function trayOf(ctx: Pick<RecCtx, "record" | "tech">): { items: TrayItem[]; confirmed: boolean } {
  const card = ctx.record.setup.tray;
  // The Set-up technique first; with none, the technique the pack or the booking names (a spinal case opens on the spinal tray, a local case on the local tray).
  const techniques = techniquesOf(ctx.record).length ? techniquesOf(ctx.record) : ctx.tech.names;
  // A stored item that is not a drug with a name, a dose and a unit is left out, so a damaged card can never stop the page.
  const base = card && Array.isArray(card.data.items) ? saneTray(card.data.items) : TRAY_PRESETS[trayKeyOf(techniques)];
  const extra = saneTray(ctx.record.extra_tray).filter((item) => !base.some((held) => held.name === item.name && held.unit === item.unit));
  return { items: [...base, ...extra], confirmed: Boolean(card) };
}

/** The words of an entry as the page reads them. */
/** The last airway entry that put an airway in, when nothing took it out after it. */
export function airwayStanding(record: Parameters<typeof activeEntries>[0]): RecEntry | undefined {
  const last = [...activeEntries(record)].filter((entry) => entry.group === "airway").sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
  return last && (last.entry === "intubation" || last.entry === "lma_in") ? last : undefined;
}
export const entryLine = (entry: RecEntry, t0: string) => { const item = toIntervention(entry, t0); return item ? lineOf(item) : entry.entry; };

/** The entries in time order, newest first (the entry list and the last five). A tie keeps the later write first. */
export const newestFirst = (entries: RecEntry[]): RecEntry[] => entries.map((entry, i) => ({ entry, i })).sort((a, b) => Date.parse(b.entry.t) - Date.parse(a.entry.t) || b.i - a.i).map((item) => item.entry);

type Form =
  | null
  | { kind: "airway"; dir: "in" | "out" }
  | { kind: "dose"; item: TrayItem; dose: string }
  | { kind: "infusion"; item: TrayItem; mode: "infusion_start" | "rate_change"; rate: string; gas?: boolean }
  | { kind: "drug"; name: string; dose: string; unit: string }
  | { kind: "fluid"; name: string; volume: string; status: "started" | "completed"; entry: string }
  | { kind: "blood"; entry: string; units: string }
  | { kind: "loss"; entry: "urine_output" | "estimated_blood_loss"; volume: string }
  | { kind: "note"; text: string }
  | { kind: "problem"; pick: string; text: string }
  | { kind: "more"; site: string }
  | { kind: "height"; left: string; right: string; method: string }
  | { kind: "bromage" }
  | { kind: "check"; limb: string; onset: boolean | null; sensory: boolean | null; motor: boolean | null }
  | { kind: "rass" };

const numberOf = (text: string) => { const n = Number(text.replace(",", ".")); return text.trim() !== "" && Number.isFinite(n) ? n : null; };

export function DuringTab({ ctx, offset, setOffset }: { ctx: RecCtx; offset: number; setOffset: (n: number) => void }) {
  const { record, api, touch } = ctx;
  const [form, setForm] = useState<Form>(null);
  const [saved, setSaved] = useState<{ ids: string[]; line: string; clock: string } | null>(null);
  const [say, setSay] = useState("");
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [heardFrom, setHeardFrom] = useState<string | null>(null);
  const entries = useMemo(() => activeEntries(record), [record]);
  const tray = trayOf(ctx);
  const airwayType = airwayTypeOf(record);
  const tube = airwayType === "tracheal tube";
  const lma = airwayType === "laryngeal mask";
  // Face mask, cannula, oxygen mask and none have neither button. With no Airway card the buttons ask what goes in or comes out.
  // A case that is not general (spinal, block, sedation, local) with no airway card has no airway buttons either, until an airway goes in.
  const { tech } = ctx;
  const noAirwayCase = (tech.neuraxial || tech.block || tech.sedation || tech.localOnly) && !tech.general && airwayType === "";
  const hideAirway = noAirwayCase || ["none", "face mask", "nasal cannula", "simple oxygen mask", "non-rebreather mask"].includes(airwayType);
  const lastHeight = [...entries].filter((entry) => entry.entry === "block_height").sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
  const at = ctx.cursor - offset * 60000;
  const atClock = ctx.clock(at);
  const last = (match: (entry: RecEntry) => boolean) => [...entries].filter(match).sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
  const tourniquetUp = last((entry) => entry.entry === "tourniquet_up" || entry.entry === "tourniquet_down")?.entry === "tourniquet_up";
  // The airway that went in and is still in: the last airway entry, when it is an "in". Airway out follows it; the card only decides the words before anything went in.
  const wentIn = airwayStanding(record)?.entry;

  // One tap is one undo unit: `raw` is one entry or the entries of one tap (a pair of drugs), written together; the Saved line names them all and Undo cancels them all.
  // The ids come from the server's reply, never from a comparison with the copy held here. `fromForm`: the entry is saved from the form a heard line opened.
  const save = async (raw: Record<string, unknown> | Record<string, unknown>[], form2: Form = null, fromForm = false) => {
    setSay("");
    const list = Array.isArray(raw) ? raw : [raw];
    const t = isoAt(ctx.t0, at);
    const from = fromForm && heardFrom ? { from: heardFrom } : {};
    const done = await api.post({ action: "add", entries: list.map((item) => ({ t, ...item, ...from })) });
    if (!done) return;
    const made = done.ids.flatMap((id) => done.record.entries.find((entry) => entry.id === id) ?? []);
    if (made.length) setSaved({ ids: done.ids, line: made.map((entry) => entryLine(entry, ctx.t0)).join(" + "), clock: atClock });
    setHeardFrom(null);
    setOffset(0);
    setForm(form2);
  };
  // Undo voids only the ids still standing (one may have been cancelled in the list); with none standing the Saved line just goes away.
  const undo = async (ids: string[]) => {
    const standing = new Set(activeEntries(record).map((entry) => entry.id));
    const left = ids.filter((id) => standing.has(id));
    if (!left.length) { setSaved(null); return; }
    const done = await api.post({ action: "void", ids: left });
    if (done) setSaved(null);
  };
  const openForm = (next: Form) => { setHeardFrom(null); setForm(next); };

  const event = (entry: string, group: string = "event", extra: Record<string, unknown> = {}) => save({ group, entry, ...extra });

  // A stop stores neither a dose nor a unit: `dose` is given for a bolus, a start and a rate change only.
  const drugEntry = (item: { name: string; unit: string; entry?: string; route?: string }, mode: string, dose?: number) => ({ group: "drug", entry: item.entry ?? drugClass(item.name), name: nameWords(item.name), ...(item.route ? { route: item.route } : {}), ...(dose !== undefined ? { dose, unit: item.unit } : {}), mode });
  const giveTray = (item: TrayItem, dose = item.dose, fromForm = false) => save([drugEntry(item, "bolus", dose), ...(item.also ? [drugEntry(item.also, "bolus", item.also.dose)] : [])], null, fromForm);

  // The pack's events of kind drugs/fluids and haemostasis/blood loss within 2 minutes before the entry time.
  const taken = heardIds(record);
  const suggestions = ctx.heard.filter((item) => item.t <= at && item.t >= at - 120000 && !dismissed.includes(item.id) && !taken.has(item.id));

  const formBox = (title: string, children: React.ReactNode) => (
    <form data-rec-form={title} className="flex flex-wrap items-end gap-1.5 rounded-sm border border-zinc-300 bg-zinc-50 p-1.5" onSubmit={(event) => event.preventDefault()}>
      <span className="w-full font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-600">{title} at {atClock}</span>
      {children}
      <Btn touch={touch} tone="quiet" onClick={() => { setForm(null); setHeardFrom(null); setSay(""); }}>Close</Btn>
    </form>
  );
  const input = (value: string, onChange: (v: string) => void, props: { label: string; w?: string; mode?: "decimal" | "text"; list?: string }) => (
    <Field label={props.label}><input aria-label={props.label} inputMode={props.mode ?? "decimal"} list={props.list} value={value} onChange={(event) => onChange(event.target.value)} style={fieldStyle(touch)} className={`${inputClass(touch)} ${props.w ?? "w-20"}`} /></Field>
  );

  let formNode: React.ReactNode = null;
  if (form?.kind === "airway") {
    const choices = form.dir === "in" ? [["intubation", "Intubation"], ["lma_in", "LMA in"]] : [["extubation", "Extubation"], ["lma_out", "LMA out"]];
    formNode = formBox(form.dir === "in" ? "Airway in" : "Airway out", <>{choices.map(([entry, name]) => <Btn key={entry} touch={touch} id={`airway-${entry}`} onClick={() => void event(entry, "airway")}>{name}</Btn>)}</>);
  } else if (form?.kind === "dose") {
    const f = form;
    formNode = formBox(`Dose of ${nameWords(f.item.name)}, this entry only`, <>
      {input(f.dose, (v) => setForm({ ...f, dose: v }), { label: `Dose, ${unitLabel(f.item.unit)}` })}
      <Btn touch={touch} tone="go" id="dose-save" onClick={() => { const n = numberOf(f.dose); if (n === null || n <= 0) { setSay("Type the dose as a number."); return; } void giveTray(f.item, n, true); }}>Give</Btn>
    </>);
  } else if (form?.kind === "infusion") {
    const f = form;
    formNode = formBox(f.gas ? `${f.mode === "infusion_start" ? "On" : "Concentration change"}, ${nameWords(f.item.name)}` : `${f.mode === "infusion_start" ? "Start" : "Rate change"}, ${nameWords(f.item.name)}`, <>
      {(INFUSION_RATES[f.item.name] ?? []).map((rate) => <Btn key={rate} touch={touch} active={f.rate === String(rate)} onClick={() => setForm({ ...f, rate: String(rate) })}>{rate}</Btn>)}
      {input(f.rate, (v) => setForm({ ...f, rate: v }), { label: `${f.gas ? "Concentration" : "Rate"}, ${unitLabel(f.item.unit)}` })}
      <Btn touch={touch} tone="go" id="infusion-save" onClick={() => { const n = numberOf(f.rate); if (n === null || n <= 0) { setSay(f.gas ? "Type the concentration as a number." : "Type the rate as a number."); return; } void save(drugEntry(f.item, f.mode, n), null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "drug") {
    const f = form;
    // A gas, and dexmedetomidine, are given only as a running drug: their hit opens the start form. Other infusion drugs (propofol, pressors) are offered as a bolus here; their infusion is in the Infusions row.
    const hit = (drug: Drug) => {
      const run = runningOf(drug.name);
      if (run && (run.gas || run.item.name === "dexmedetomidine")) setForm({ kind: "infusion", item: { name: run.item.name, dose: run.item.start, unit: run.item.unit, entry: run.item.entry, infusion: true }, mode: "infusion_start", rate: String(run.item.start), gas: run.gas });
      else setForm({ ...f, name: nameWords(drug.name), dose: String(drug.dose), unit: [...DRUG_UNITS, "g"].includes(drug.unit) ? drug.unit : f.unit });
    };
    const found = drugSearch(f.name, 6).filter((hit) => nameWords(hit.drug.name) !== f.name.trim().toLowerCase());
    formNode = formBox("Drug", <>
      {input(f.name, (v) => setForm({ ...f, name: v }), { label: "Name or brand", w: "w-40", mode: "text" })}
      {input(f.dose, (v) => setForm({ ...f, dose: v }), { label: "Dose" })}
      <Field label="Unit"><select aria-label="Unit" value={f.unit} onChange={(event) => setForm({ ...f, unit: event.target.value })} style={selectStyle(touch)} className={`${inputClass(touch)} w-24`}>{[...DRUG_UNITS, "g"].map((unit) => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}</select></Field>
      {found.length > 0 && (
        <span data-rec-drug-hits className="flex w-full flex-wrap items-center gap-1">
          {found.map(({ drug, via }) => <Btn key={drug.name} touch={touch} id={`drug-hit-${drug.name}`} title={`${nameCap(drug.name)}, usual ${drug.dose} ${unitLabel(drug.unit)} ${drug.route}`} onClick={() => hit(drug)}>{nameCap(drug.name)}{via ? ` (${via})` : ""}</Btn>)}
        </span>
      )}
      <Btn touch={touch} tone="go" id="drug-save" onClick={() => {
        const n = numberOf(f.dose);
        const typed = f.name.trim().toLowerCase();
        const name = genericOf(typed)?.name ?? typed;
        if (!name) { setSay("Type the name of the drug."); return; }
        if (n === null || n <= 0) { setSay("Type the dose as a number."); return; }
        // Dexmedetomidine and the gases are given only as a running drug: typed in full, they open the start form too.
        const run = runningOf(name);
        if (run && (run.gas || name === "dexmedetomidine")) { setForm({ kind: "infusion", item: { name: run.item.name, dose: run.item.start, unit: run.item.unit, entry: run.item.entry, infusion: true }, mode: "infusion_start", rate: String(run.item.start), gas: run.gas }); return; }
        const item: TrayItem = { name, dose: n, unit: f.unit, entry: drugClass(name) };
        void api.post({ action: "tray_add", item });
        void giveTray(item, item.dose, true);
      }}>Give and add to tray</Btn>
    </>);
  } else if (form?.kind === "fluid") {
    const f = form;
    formNode = formBox("Fluid", <>
      <Field label="Fluid"><select aria-label="Fluid" value={`${f.entry}:${f.name}`} onChange={(event) => { const [entry, name] = event.target.value.split(":"); setForm({ ...f, entry, name }); }} style={selectStyle(touch)} className={`${inputClass(touch)} w-40`}>{Object.entries(FLUID_PRESETS).flatMap(([entry, names]) => names.map((name) => <option key={`${entry}:${name}`} value={`${entry}:${name}`}>{nameWords(name)}</option>))}</select></Field>
      {input(f.volume, (v) => setForm({ ...f, volume: v }), { label: "Volume, mL" })}
      <Btn touch={touch} active={f.status === "started"} onClick={() => setForm({ ...f, status: "started" })}>Started</Btn>
      <Btn touch={touch} active={f.status === "completed"} onClick={() => setForm({ ...f, status: "completed" })}>Completed</Btn>
      <Btn touch={touch} tone="go" id="fluid-save" onClick={() => { const n = numberOf(f.volume); if (n === null || n <= 0) { setSay("Type the volume in mL."); return; } void save({ group: "fluid", entry: f.entry, name: nameWords(f.name), volume_ml: n, status: f.status }, null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "blood") {
    const f = form;
    formNode = formBox("Blood", <>
      {["red_cells", "plasma", "platelets"].map((entry) => <Btn key={entry} touch={touch} active={f.entry === entry} onClick={() => setForm({ ...f, entry })}>{nameWords(entry)}</Btn>)}
      {input(f.units, (v) => setForm({ ...f, units: v }), { label: "Units" })}
      <Btn touch={touch} tone="go" id="blood-save" onClick={() => { const n = numberOf(f.units); if (n === null || n <= 0) { setSay("Type the number of units."); return; } void save({ group: "blood", entry: f.entry, units: n }, null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "loss") {
    const f = form;
    const urine = f.entry === "urine_output";
    const held = [...entries].filter((entry) => entry.entry === f.entry).sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
    formNode = formBox(urine ? "Urine, total so far" : "Blood loss, total so far", <>
      {input(f.volume, (v) => setForm({ ...f, volume: v }), { label: "Total so far, mL" })}
      {held?.volume_ml !== undefined && <span className="text-[11px] text-zinc-600">Last in the record: {held.volume_ml} mL</span>}
      <Btn touch={touch} tone="go" id="loss-save" onClick={() => { const n = numberOf(f.volume); if (n === null) { setSay("Type the total in mL."); return; } void save({ group: "loss", entry: f.entry, volume_ml: n }, null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "note") {
    const f = form;
    formNode = formBox("Note", <>
      <Field label="Words" wide><textarea aria-label="Note" value={f.text} onChange={(event) => setForm({ ...f, text: event.target.value })} rows={2} style={fieldStyle(touch)} className={`${inputClass(touch)} w-72 py-1`} /></Field>
      <Btn touch={touch} tone="go" id="note-save" onClick={() => { if (!f.text.trim()) { setSay("Type the words of the note."); return; } void save({ group: "note", entry: "note", text: f.text.trim() }, null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "problem") {
    const f = form;
    formNode = formBox("Problem", <>
      {PROBLEMS.map((pick) => <Btn key={pick} touch={touch} active={f.pick === pick} onClick={() => setForm({ ...f, pick })}>{pick}</Btn>)}
      {input(f.text, (v) => setForm({ ...f, text: v }), { label: "Words (optional)", w: "w-48", mode: "text" })}
      <Btn touch={touch} tone="go" id="problem-save" onClick={() => { if (!f.pick) { setSay("Pick the problem."); return; } void save({ group: "event", entry: "problem", name: f.pick, ...(f.text.trim() ? { text: f.text.trim() } : {}) }, null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "height") {
    const f = form;
    const level = (side: "left" | "right") => (
      <Field label={side === "left" ? "Left side" : "Right side"}>
        <select aria-label={side === "left" ? "Left level" : "Right level"} value={f[side]} onChange={(event) => { const v = event.target.value; setForm(side === "left" && (f.right === "" || f.right === f.left) ? { ...f, left: v, right: v } : { ...f, [side]: v }); }} style={selectStyle(touch)} className={`${inputClass(touch)} w-24`}><option value="">Choose</option>{DERMATOMES.map((d) => <option key={d} value={d}>{d}</option>)}</select>
      </Field>
    );
    formNode = formBox("Block height", <>
      {level("left")}{level("right")}
      {HEIGHT_METHODS.map((method) => <Btn key={method} touch={touch} active={f.method === method} id={`height-${method}`} onClick={() => setForm({ ...f, method })}>{method === "cold" ? "Cold" : "Pinprick"}</Btn>)}
      <Btn touch={touch} tone="go" id="height-save" onClick={() => { if (!f.left || !f.right) { setSay("Choose the level of each side."); return; } if (!f.method) { setSay("Choose cold or pinprick."); return; } void save({ group: "event", entry: "block_height", left: f.left, right: f.right, method: f.method }, null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "bromage") {
    formNode = formBox("Bromage score", <>
      {BROMAGE_WORDS.map((words, n) => <Btn key={n} touch={touch} id={`bromage-${n}`} title={words} onClick={() => void save({ group: "event", entry: "bromage", score: n }, null, true)}>{n}: {words}</Btn>)}
    </>);
  } else if (form?.kind === "check") {
    const f = form;
    const yn = (key: "onset" | "sensory" | "motor", label: string) => (
      <Field label={label}><span className="inline-flex gap-0.5">{[true, false].map((v) => <Btn key={String(v)} touch={touch} active={f[key] === v} id={`check-${key}-${v ? "yes" : "no"}`} onClick={() => setForm({ ...f, [key]: v })}>{v ? "Yes" : "No"}</Btn>)}</span></Field>
    );
    formNode = formBox("Block check", <>
      <Field label="Limb"><select aria-label="Limb" value={f.limb} onChange={(event) => setForm({ ...f, limb: event.target.value })} style={selectStyle(touch)} className={`${inputClass(touch)} w-28`}>{LIMBS.map((limb) => <option key={limb} value={limb}>{limb}</option>)}</select></Field>
      {yn("onset", "Onset")}{yn("sensory", "Sensory block")}{yn("motor", "Motor block")}
      <Btn touch={touch} tone="go" id="check-save" onClick={() => { if (f.onset === null || f.sensory === null || f.motor === null) { setSay("Answer yes or no for onset, sensory and motor."); return; } void save({ group: "event", entry: "block_check", limb: f.limb, onset: f.onset, sensory: f.sensory, motor: f.motor }, null, true); }}>Save</Btn>
    </>);
  } else if (form?.kind === "rass") {
    formNode = formBox("Sedation score (RASS)", <>
      {RASS_SCALE.map((n) => <Btn key={n} touch={touch} id={`rass-${n}`} title={RASS_WORDS[n]} onClick={() => void save({ group: "event", entry: "sedation_score", score: n }, null, true)}>{rassText(n)} {RASS_WORDS[n]}</Btn>)}
    </>);
  } else if (form?.kind === "more") {
    const f = form;
    formNode = formBox("More", <>
      {["anaesthesia_start", "anaesthesia_end", "surgery_start", "surgery_end"].map((entry) => <Btn key={entry} touch={touch} id={`more-${entry}`} onClick={() => void event(entry, "event")}>{nameWords(entry)}</Btn>)}
      <span className="w-full" />
      {MORE_SURGICAL.map((entry) => <Btn key={entry} touch={touch} onClick={() => void event(entry, "surgical")}>{nameWords(entry)}</Btn>)}
      <span className="w-full" />
      {input(f.site, (v) => setForm({ ...f, site: v }), { label: "Site (for a line)", w: "w-40", mode: "text" })}
      {MORE_LINES.map((entry) => <Btn key={entry} touch={touch} onClick={() => void event(entry, "line", f.site.trim() ? { site: f.site.trim() } : {})}>{nameWords(entry)}</Btn>)}
    </>);
  }

  const chip = (item: TrayItem, i: number, prefix = "tray") => (
    <span key={`${item.name}-${i}`} data-rec-chip={item.name} className="inline-flex items-stretch">
      {item.infusion ? (
        <>
          <Btn touch={touch} id={`${prefix}-${item.name}`} onClick={() => openForm({ kind: "infusion", item, mode: "infusion_start", rate: String(item.dose) })}>{trayLine(item)} Start</Btn>
          <Btn touch={touch} onClick={() => openForm({ kind: "infusion", item, mode: "rate_change", rate: String(item.dose) })}>Rate</Btn>
          <Btn touch={touch} onClick={() => void save(drugEntry(item, "stop"))}>Stop</Btn>
        </>
      ) : (
        <>
          <Btn touch={touch} id={`tray-${item.name}`} title={`Give ${trayLine(item)} at ${atClock}`} onClick={() => void giveTray(item)}>{trayLine(item)}{item.also ? ` + ${nameCap(item.also.name)} ${item.also.dose} ${unitLabel(item.also.unit)}` : ""}</Btn>
          <Btn touch={touch} title="Change the dose for this entry" onClick={() => openForm({ kind: "dose", item, dose: String(item.dose) })}>±</Btn>
        </>
      )}
    </span>
  );

  // The infusions of the vocabulary that the tray does not hold already (the tray's own dexmedetomidine stays in the Drugs row).
  const infusionItems = INFUSIONS.filter((inf) => !tray.items.some((item) => item.infusion && item.name === inf.name)).map((inf): TrayItem => ({ name: inf.name, dose: inf.start, unit: inf.unit, entry: inf.entry, infusion: true }));
  // A volatile agent: on, concentration change, off. It is stored like an infusion (group drug, class volatile, unit percent).
  const gasChip = (gas: Infusion) => {
    const item: TrayItem = { name: gas.name, dose: gas.start, unit: gas.unit, entry: gas.entry, infusion: true };
    return (
      <span key={gas.name} data-rec-gas={gas.name} className="inline-flex items-stretch">
        <Btn touch={touch} id={`gas-${gas.name}`} onClick={() => openForm({ kind: "infusion", item, mode: "infusion_start", rate: String(gas.start), gas: true })}>{nameCap(gas.name)} on</Btn>
        <Btn touch={touch} onClick={() => openForm({ kind: "infusion", item, mode: "rate_change", rate: String(gas.start), gas: true })}>%</Btn>
        <Btn touch={touch} onClick={() => void save(drugEntry(item, "stop"))}>Off</Btn>
      </span>
    );
  };

  return (
    <div data-rec-during className="flex min-w-0 flex-col gap-1.5">
      <Row label="Time">
        <span className="font-mono text-[12px] font-bold text-zinc-900" data-rec-at>{atClock}</span>
        {OFFSETS_MIN.map((n) => <Btn key={n} touch={touch} active={offset === n} id={`offset-${n}`} onClick={() => setOffset(n)}>{n === 0 ? "Now" : `${n} min ago`}</Btn>)}
        <span className="text-[11px] text-zinc-600">the time of the cursor</span>
      </Row>
      <Row label="Events">
        <Btn touch={touch} id="ev-induction" onClick={() => void event("induction")}>Induction</Btn>
        {!hideAirway && <Btn touch={touch} id="ev-airway-in" onClick={() => (tube ? void event("intubation", "airway") : lma ? void event("lma_in", "airway") : openForm({ kind: "airway", dir: "in" }))}>{tube ? "Intubation" : lma ? "LMA in" : "Airway in"}</Btn>}
        <Btn touch={touch} id="ev-incision" onClick={() => void event("incision", "surgical")}>Incision</Btn>
        <Btn touch={touch} id="ev-tourniquet" active={tourniquetUp} onClick={() => void event(tourniquetUp ? "tourniquet_down" : "tourniquet_up", "surgical")}>{tourniquetUp ? "Tourniquet down" : "Tourniquet up"}</Btn>
        {(!hideAirway || wentIn) && (() => {
          const outEntry = wentIn ? (wentIn === "intubation" ? "extubation" : "lma_out") : tube ? "extubation" : lma ? "lma_out" : null;
          return <Btn touch={touch} id="ev-airway-out" onClick={() => (outEntry ? void event(outEntry, "airway") : openForm({ kind: "airway", dir: "out" }))}>{outEntry === "extubation" ? "Extubation" : outEntry === "lma_out" ? "LMA out" : "Airway out"}</Btn>;
        })()}
        {tech.neuraxial && <Btn touch={touch} id="ev-block-height" onClick={() => openForm({ kind: "height", left: lastHeight?.left ?? "", right: lastHeight?.right ?? "", method: lastHeight?.method ?? "" })}>Block height</Btn>}
        {tech.neuraxial && <Btn touch={touch} id="ev-bromage" onClick={() => openForm({ kind: "bromage" })}>Bromage</Btn>}
        {tech.block && <Btn touch={touch} id="ev-block-check" onClick={() => openForm({ kind: "check", limb: "right leg", onset: null, sensory: null, motor: null })}>Block check</Btn>}
        {tech.sedation && <Btn touch={touch} id="ev-sedation" onClick={() => openForm({ kind: "rass" })}>Sedation score</Btn>}
        <Btn touch={touch} id="ev-problem" onClick={() => openForm({ kind: "problem", pick: "", text: "" })}>Problem</Btn>
        <Btn touch={touch} id="ev-more" onClick={() => openForm({ kind: "more", site: "" })}>More</Btn>
      </Row>
      <Row label="Position">{POSITIONS.map((entry) => <Btn key={entry} touch={touch} id={`pos-${entry}`} onClick={() => void event(entry, "position")}>{nameWords(entry)}</Btn>)}</Row>
      <Row label="Drugs">
        {tray.items.map((item, i) => chip(item, i))}
        <Btn touch={touch} id="drug-add" onClick={() => openForm({ kind: "drug", name: "", dose: "", unit: "mg" })}>+ Drug</Btn>
        {!tray.confirmed && <span data-rec-tray-note className="text-[11px] font-semibold text-amber-800">Presets. Check each dose.</span>}
      </Row>
      {infusionItems.length > 0 && <Row label="Infusions">{infusionItems.map((item, i) => chip(item, i, "inf"))}</Row>}
      <Row label="Gases">{GASES.map(gasChip)}</Row>
      <Row label="In and out">
        <Btn touch={touch} id="io-fluid" onClick={() => openForm({ kind: "fluid", entry: "crystalloid", name: "ringer_lactate", volume: "500", status: "completed" })}>Fluid</Btn>
        {FLUID_QUICK.map((q, i) => <Btn key={i} touch={touch} onClick={() => void save({ group: "fluid", entry: q.entry, name: nameWords(q.name), volume_ml: q.volume_ml, status: q.status })}>{nameCap(q.name)} {q.volume_ml} mL {q.status}</Btn>)}
        <Btn touch={touch} id="io-blood" onClick={() => openForm({ kind: "blood", entry: "red_cells", units: "1" })}>Blood</Btn>
        <Btn touch={touch} id="io-urine" onClick={() => openForm({ kind: "loss", entry: "urine_output", volume: "" })}>Urine</Btn>
        <Btn touch={touch} id="io-loss" onClick={() => openForm({ kind: "loss", entry: "estimated_blood_loss", volume: "" })}>Blood loss</Btn>
        <Btn touch={touch} id="io-note" onClick={() => openForm({ kind: "note", text: "" })}>Note</Btn>
      </Row>
      {suggestions.length > 0 && (
        <div data-rec-heard className="flex flex-col gap-0.5 rounded-sm border border-emerald-300 bg-emerald-50 px-1.5 py-1">
          <span className="font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-emerald-800">Heard in the room (a suggestion, nothing is saved until you save it)</span>
          {suggestions.map((item) => (
            <div key={item.id} data-rec-heard-item={item.id} className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[11px] text-zinc-600">{ctx.clock(item.t)}</span>
              <span className="min-w-0 flex-1 break-words text-[12px]">{item.text}</span>
              <Btn touch={touch} id="heard-add" onClick={() => { setForm(formFor(item)); setHeardFrom(`heard:${item.id}`); setSay(""); }}>Add</Btn>
              <Btn touch={touch} id="heard-dismiss" tone="quiet" onClick={() => setDismissed([...dismissed, item.id])}>Dismiss</Btn>
            </div>
          ))}
        </div>
      )}
      {formNode}
      {(say || api.error) && <Say tone="bad" id="error">{say || api.error}</Say>}
      {saved && <Say id="saved">Saved: {saved.line} at {saved.clock}. <button type="button" data-rec-btn="undo" onClick={() => void undo(saved.ids)} className="font-bold underline">Undo</button></Say>}
    </div>
  );
}

/** This case's entries, newest first, each with Cancel. */
export function EntryList({ ctx, list, onCancel, limit }: { ctx: RecCtx; list: RecEntry[]; onCancel: (id: string) => void; limit?: number }) {
  const shown = limit ? list.slice(0, limit) : list;
  if (!shown.length) return <p className="text-[11px] text-zinc-500" data-rec-empty>No entries yet.</p>;
  return (
    <ul data-rec-entries className="flex min-w-0 flex-col divide-y divide-zinc-200 border-y border-zinc-200 text-[12px]">
      {shown.map((entry) => (
        <li key={entry.id} data-rec-entry={entry.id} className="flex items-center gap-2 py-0.5">
          <span className="w-12 shrink-0 font-mono text-zinc-500">{ctx.clock(Date.parse(entry.t) - Date.parse(ctx.t0))}</span>
          <span className="min-w-0 flex-1 break-words font-medium text-zinc-900">{entryLine(entry, ctx.t0)}</span>
          <span className="hidden shrink-0 text-[10px] text-zinc-500 sm:inline">{entry.by}</span>
          <Btn touch={ctx.touch} tone="warn" id="cancel" onClick={() => onCancel(entry.id)}>{limit ? "Undo" : "Cancel"}</Btn>
        </li>
      ))}
    </ul>
  );
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

/** The entry form a heard line opens, filled in as far as the line says. The anaesthetist checks it and saves it. */
function formFor(item: RecCtx["heard"][number]): Form {
  const text = item.text;
  const amount = /(\d+(?:\.\d+)?)\s*(mg|mcg|g|gram|grams|ml|litres?|liters?|l)\b/i.exec(text);
  if (item.kind === "haemostasis/blood loss") {
    const n = amount ? Number(amount[1]) * (/^l/i.test(amount[2]) ? 1000 : 1) : null;
    return { kind: "loss", entry: "estimated_blood_loss", volume: n !== null ? String(n) : "" };
  }
  const lower = text.toLowerCase();
  const drug = [...DRUGS].sort((a, b) => b.name.length - a.name.length).find((item) => lower.includes(nameWords(item.name)))?.name;
  if (drug) {
    const unit = amount && /^(mg|mcg|g)$/i.test(amount[2]) ? amount[2].toLowerCase() : amount && /^gram/i.test(amount[2]) ? "g" : "mg";
    return { kind: "drug", name: nameWords(drug), dose: amount && !/^(ml|l)/i.test(amount[2]) ? amount[1] : "", unit };
  }
  if (/ringer|saline|fluid|crystalloid|colloid/.test(lower)) return { kind: "fluid", entry: "crystalloid", name: "ringer_lactate", volume: amount ? String(Number(amount[1]) * (/^l/i.test(amount[2]) ? 1000 : 1)) : "", status: "completed" };
  if (/red cells|packed|plasma|platelet|\bbags?\b|\bunits?\b/.test(lower)) {
    const count = /\b(one|two|three|four|five|six|\d+)\b/.exec(lower);
    return { kind: "blood", entry: /plasma/.test(lower) ? "plasma" : /platelet/.test(lower) ? "platelets" : "red_cells", units: count ? String(WORDS[count[1]] ?? count[1]) : "1" };
  }
  return { kind: "note", text };
}
