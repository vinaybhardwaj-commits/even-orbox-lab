export type Role = "Surgeon" | "PACU" | "Night";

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
};

/** ot_note: a fact from the written EMR file. heard: cites a transcript line (`cite`). film: a film event. monitor: a monitor or alarm event. none: cites nothing (generated orders, typed words), shown with no mark. */
export type NoteSeedSource = "ot_note" | "heard" | "film" | "monitor" | "none";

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
};

export type CaseMeta = {
  case_label: string;
  banner: string;
  procedure: string;
  date: string;
  start: string;
  end: string;
  patient: string;
  asa: string;
  team: { role: string; name?: string }[];
  ebl: string;
  neuro: string;
  drain: string;
  medications: string[];
};

export type CaseEvent = {
  id: string;
  t_start: number;
  t_end: number;
  kind: string;
  label: string;
  note: string;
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
  spo2: number | null;
  etco2: number | null;
  temp: number | null;
  nibp_sys: number | null;
  nibp_dia: number | null;
  nibp_map: number | null;
  rr: number | null;
};

export type RoleRow = { event_id: string; text: string; alert?: boolean };

export type RoleData = {
  orders_placed?: string[];
  orders_now?: string[];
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

export type AlarmSpan = { id: string; t_start: number; t_end: number; label: string; still_active?: boolean };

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
  milestones: Milestone[];
  /** derived/note_seed.json. Null when the file is absent or malformed. */
  noteSeed: NoteSeed | null;
  familySummary: string;
  captions: CaptionTrack | null;
  role: RoleData | null;
  video: VideoSpec;
  media: {
    fieldProxy: { available: boolean; url: string } | null;
    fieldClips: FieldMediaClip[];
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
