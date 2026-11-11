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
};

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
  night_rail?: { orders: string; story: string; pac?: string };
  /** Subtitle under "What changed in the room". */
  what_changed_subtitle?: string;
  room_record?: RoleRow[];
  pac?: { asa: string; airway: string; allergies: string; comorbidities: string };
  quick_questions?: string[];
  /** One-line safety record for the header, e.g. "CVS not documented". */
  safety_record?: string;
  /** Lap-chole style fixed answers, keyed by assistant topic. Optional. */
  answers?: Record<string, { answer: string; event_id?: string }>;
};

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
