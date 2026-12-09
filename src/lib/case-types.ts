import type { Intervention } from "./handover/interventions";

export type Role = "Surgeon note" | "Handover" | "Case history";

export type Citation = {
  t_start: number;
  t_end: number;
  artefact_id: string;
  label?: string;
};

export type CaseManifest = {
  case_id: string;
  clock: { t0: string; duration_ms: number };
  flag: "simulated" | "pseudonymized" | "real";
  procedure: string;
  sources: string[];
  offsets: Record<string, number>;
  contract?: string;
  video?: VideoSpec;
  overlays?: string[];
  note_agent?: { case: string; sheet: string };
  /** `film.full` (one object or a list): whole tapes, placed in the case. `at_rel_ms` and the clock fields are descriptive. */
  film?: { at_rel_ms?: number; full?: unknown; [key: string]: unknown };
};

/** ot_note: a fact from the written EMR file. heard: cites a transcript line (`cite`). film: a film event. monitor: a monitor or alarm event. none: cites nothing (generated orders, typed words), shown with no mark. surgeon: a sentence whose text the surgeon edited (no longer the note's or the room's words). */
export type NoteSeedSource = "ot_note" | "heard" | "film" | "monitor" | "none" | "surgeon";

/** One sentence the record already holds for a note slot. `value` is set where two sources may disagree (blood loss). */
export type NoteSeedItem = {
  slot: string;
  text: string;
  source: NoteSeedSource;
  t_rel_ms: number | null;
  value?: string;
  /** Transcript line id a "heard" item cites. */
  cite?: string;
};

export type NoteSeed = { sheet: string; items: NoteSeedItem[] };

export type VideoKind = "none" | "lap" | "open";

export type VideoSpec = {
  kind: VideoKind;
  label: string;
  camera: string;
  /** Rectangles of the film frame (fractions) the player covers: a burned-in date. Optional in the manifest. */
  masks?: { x: number; y: number; w: number; h: number }[];
};

export type CaseMeta = {
  case_label: string;
  banner: string;
  procedure: string;
  date: string;
  start?: string | null;
  end?: string | null;
  patient?: string | null;
  asa?: string | null;
  team?: { role: string; name?: string }[] | null;
  ebl?: string | null;
  neuro?: string | null;
  drain?: string | null;
  medications?: string[] | null;
  /** The anaesthesia note, when the pack holds one. Only ebl is read (risk scores). */
  anaesthesia?: { ebl?: string | null } | null;
  /** Values the viewer uses only when no real source exists. Never labelled on screen; each is recorded in PROVENANCE.json. */
  fill?: { ebl_ml?: number; asa?: number } | null;
  /** Facts pulled from the hospital record (OT note, PAC, bed transfer). Written by scripts/apply-record.mjs; each is in PROVENANCE.json. */
  record?: CaseRecord | null;
  /** How each fact of meta.record was made, by field ("record.pac.asa" -> "record" or "generated"), read from PROVENANCE.json by the pack loader. Never shown. */
  record_kinds?: Record<string, "record" | "generated"> | null;
};

export type CaseRecord = {
  age_years?: number | null;
  sex?: string | null;
  asa?: number | null;
  /** Where the ASA came from, e.g. "PAC, 11 Nov 2026 11:11". */
  asa_source?: string | null;
  ebl_ml?: number | null;
  /** e.g. "OT note, final 11 Nov 2026 21:51". */
  ebl_source?: string | null;
  rbc_units?: number | null;
  rbc_source?: string | null;
  drain?: string | null;
  drain_source?: string | null;
  service?: string | null;
  /** The booking's anaesthesia type (surgery_cases ot__anaesthesia_type): GA, SA, CSEA, CAEA, BLOCK or LA. */
  anaesthesia_type?: string | null;
  /** The ICU stay was planned before surgery: the Wanderer 2013 model (unplanned admissions) does not apply. */
  icu_planned?: boolean | null;
  after?: { icu_transfer_at?: string | null; ward?: string | null; bed?: string | null; reason?: string | null } | null;
  procedure_from_note?: string | null;
  // ---- Record contract v2. Every field optional; empty means missing, never 0 or "". ----
  uhid?: string | null;
  encounter_id?: string | null;
  pac?: RecordPac | null;
  ot_note?: RecordOtNote | null;
  /** Post-operative course in time order (oldest first). */
  course?: RecordCourseEntry[] | null;
  /** ISO time of discharge; null while the patient is in hospital. */
  discharged_at?: string | null;
  /** Hospital fields the puller could not map, kept by form and field code so nothing is lost. */
  raw?: Record<string, unknown> | null;
};

export type RecordPac = {
  asa?: number | null;
  anaesthesia_plan?: string | null;
  comorbidities?: string[] | null;
  medications?: string[] | null;
  allergies?: string[] | null;
  airway?: string | null;
  baseline?: { sbp?: number | null; dbp?: number | null; hr?: number | null; spo2?: number | null; weight_kg?: number | null; height_cm?: number | null; rr?: number | null; temp?: number | null; temp_unit?: string | null } | null;
  diagnosis?: string | null;
  planned_operation?: string | null;
  history?: string | null;
  cardiac?: string | null;
  lungs?: string | null;
  examination?: string | null;
  plan?: string | null;
  fasting?: string | null;
  /** Premedication ordered at the PAC, when the form holds it. */
  premedication?: string | null;
  /** Mallampati class when the form holds it on its own; else it is read from the airway text. */
  mallampati?: string | null;
  investigations?: string[] | null;
  date?: string | null;
  source?: string | null;
};

export type RecordOtNote = {
  procedure?: string | null;
  surgeon?: string | null;
  anaesthetist?: string | null;
  from?: string | null;
  to?: string | null;
  findings?: string | null;
  steps?: string | null;
  ebl_ml?: number | null;
  /** The blood loss as written in the note. */
  ebl_text?: string | null;
  /** Blood or blood products given (KSNC YES or NO). */
  blood_given?: boolean | null;
  side?: "left" | "right" | null;
  assistants?: string | null;
  equipment?: string | null;
  position?: string | null;
  incision?: string | null;
  drains?: string | null;
  specimens?: string | null;
  implants?: string | null;
  complications?: string | null;
  post_op_orders?: string[] | null;
  source?: string | null;
};

export type RecordCourseKind = "transfer" | "progress_note" | "lab" | "imaging" | "order" | "vitals" | "discharge";

export type RecordCourseEntry = {
  /** ISO time. */
  at: string;
  kind: RecordCourseKind;
  author?: string | null;
  role?: string | null;
  text?: string | null;
  ward?: string | null;
  bed?: string | null;
  /** Lab or vitals name, with value and unit. */
  name?: string | null;
  value?: string | number | null;
  unit?: string | null;
  flag?: "high" | "low" | null;
};

export type CaseEvent = {
  id: string;
  t_start: number;
  t_end: number;
  kind: string;
  label: string;
  note: string;
  /** A spoken span (built from the room's speech) names the transcript lines it was made from. */
  lines?: string[];
};

export type Clip = {
  id: string;
  title: string;
  t_start: number;
  t_end: number;
  source: string;
  note: string;
  media_filename?: string;
};

export type FieldMediaClip = {
  filename: string;
  t_start: number;
  t_end: number;
  available: boolean;
  url: string;
};

export type CaptionCue = {
  clip_id: string;
  t_start: number;
  t_end: number;
  text: string;
};

export type CaptionTrack = {
  caseId: string;
  source: string;
  model: string | null;
  cues: CaptionCue[];
  /** Cues of the full films (captions.json `full`), in case time. A clip cue wins where both cover an instant (see captionAt). */
  full?: CaptionCue[];
};

export type TimelineSentence = {
  id: string;
  t_start: number;
  t_end: number;
  text: string;
};

export type WatchItem = {
  id: string;
  priority: number;
  title: string;
  detail: string;
  source: string;
};

export type Phase = {
  id: string;
  label: string;
  t_start: number;
  t_end: number;
};

export type TranscriptLine = {
  id: string;
  t_rel_ms: number;
  t_end_ms?: number;
  role: string;
  text: string;
  mic?: string;
  lang?: string;
  flags?: string[];
  /** English rendering of `text` when the original is in another script. */
  text_en?: string;
  source?: string;
  presented_as?: string;
  /** Pipeline tag. Absent on packs that were never tagged. */
  kind?: TranscriptKind;
  /** Topic of a clinical line, for example "anaesthesia". */
  clinical_topic?: string;
};

export type TranscriptKind = "clinical" | "coordination" | "teaching" | "social" | "noise" | "untagged";

export type PhysioSample = {
  t: number;
  hr: number | null;
  sys: number | null;
  dia: number | null;
  /** Mean arterial pressure (column abp_map), beside sys and dia. */
  abp_map: number | null;
  spo2: number | null;
  etco2: number | null;
  temp: number | null;
  nibp_sys: number | null;
  nibp_dia: number | null;
  nibp_map: number | null;
  rr: number | null;
  /** Contract 1.3 monitor columns. Empty cell = null; a reading of 0 is kept as 0 only where the writer wrote 0. */
  pulse: number | null;
  pi: number | null;
  fico2: number | null;
  n2o_et: number | null;
  /** Contract 1.3 ventilator columns, as sent. */
  vent_mode: string | null;
  vent_state: string | null;
  ppeak: number | null;
  pplat: number | null;
  pmean: number | null;
  peep: number | null;
  vt_insp: number | null;
  vt_exp: number | null;
  mv: number | null;
  /** Text such as "1:2.5". */
  ie: string | null;
  compl: number | null;
  resist: number | null;
  fio2: number | null;
  vent_rate: number | null;
};

/** Keys of PhysioSample that hold a number or null. */
export type NumericPhysioKey = {
  [K in keyof PhysioSample]: PhysioSample[K] extends number | null ? K : never;
}[Exclude<keyof PhysioSample, "t">] & string;

export type RoleRow = { event_id: string; text: string; alert?: boolean };

export type RoleData = {
  orders_placed?: string[] | null;
  orders_now?: string[] | null;
  what_changed?: { event_id: string; text: string }[];
  pacu_watch?: string[];
  /** One event id per pacu_watch item, same order. */
  pacu_watch_event_ids?: string[];
  night_rail?: { orders: string; story: string; pac?: string };
  /** Subtitle under "What changed in the room". */
  what_changed_subtitle?: string;
  room_record?: RoleRow[];
  pac?: { asa: string; airway: string; allergies: string; comorbidities: string };
  quick_questions?: string[];
  /** One-line safety record for the header, e.g. "CVS not documented". */
  safety_record?: string;
  /**
   * Pack-authored answers. The key is a question (any wording, case-insensitive) or an assistant topic
   * (orders, stump, cvs, time_out, alarms, capture_gaps, blood_loss, drain, antibiotics).
   */
  answers?: Record<string, PackAnswer>;
};

export type PackAnswer = {
  /** The answer text; `answer` is the older spelling. */
  text?: string;
  answer?: string;
  event_id?: string | null;
  event_ids?: string[];
  /** Artefact ids, or full citations. */
  citations?: (string | Citation)[];
  derived_by?: string;
};

/** One alarm span from the device log (onset to end). */
export type MilestoneKind = "patient_on_table" | "draped" | "table_empty";
/** Room-clock milestone from derived/milestones.json. */
export type Milestone = { id: string; kind: MilestoneKind; t_rel_ms: number; label: string };

export type AlarmPriority = "high" | "medium" | "low" | "none";

export type AlarmSpan = {
  id: string;
  t_start: number;
  t_end: number;
  /** What the lane and the chat show. A bare numeric code is not part of it. */
  label: string;
  still_active?: boolean;
  /** Contract 1.3 rows only. */
  priority?: AlarmPriority;
  /** A numeric code that was part of the device label, shown in the hover title only. */
  code?: string;
};

/** One state change of a device (devwatch row): `device` as written, `to` as a plain phrase. */
export type DeviceState = { id: string; t: number; device: string; label: string };

export type CasePack = {
  manifest: CaseManifest;
  meta: CaseMeta;
  events: CaseEvent[];
  clips: Clip[];
  timeline: TimelineSentence[];
  watchlist: WatchItem[];
  handoff: { summary: string; actions: string[] };
  phases: Phase[];
  transcript: TranscriptLine[] | null;
  physio: PhysioSample[];
  alarms: AlarmSpan[];
  /** Technical alarms (kind inop): lead off, sensor off. Drawn on the DEVICE lane. */
  inops: AlarmSpan[];
  /** Device state changes (monitor in use, ventilator in use, off). */
  deviceStates: DeviceState[];
  milestones: Milestone[];
  /** derived/note_seed.json. Null when the file is absent or malformed. */
  noteSeed: NoteSeed | null;
  /** derived/interventions.json (what was given and lost, sorted by time). Absent or empty when the pack has no file. */
  interventions?: Intervention[];
  /** What the anaesthesia record of the Handover holds that the risk readers need: the close-out total of blood loss (mL) and when it was confirmed. Set by the page; not in any pack file. */
  anaesthesiaRecord?: { lossMl: number | null; at: string | null } | null;
  /** The pack holds tracks/waves/index.json. A screen that reads the waves asks only when this is true (a missing index is a 404 in the console). */
  hasWaves?: boolean;
  familySummary: string;
  captions: CaptionTrack | null;
  role: RoleData | null;
  video: VideoSpec;
  media: {
    fieldProxy: { available: boolean; url: string } | null;
    fieldClips: FieldMediaClip[];
    /** Whole tapes declared by manifest `film.full`, each at its true span of the case. Absent or empty: the pack has clips only. */
    fieldFull?: import("@/lib/film-full").FullFilm[];
  };
  availability: {
    transcript: boolean;
    room: boolean;
    field: boolean;
    mediaRoom: boolean;
    mediaField: boolean;
  };
};

export type AssistantAnswer = {
  answer: string;
  citations: Citation[];
  mode: "live" | "extractive";
};

export type CaseListItem = {
  id: string;
  label: string;
  kind: VideoKind;
  private: boolean;
};
