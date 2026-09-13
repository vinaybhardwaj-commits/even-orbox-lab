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
  flag: "simulated" | "pseudonymized";
  procedure: string;
  sources: string[];
  offsets: Record<string, number>;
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
  role: string;
  text: string;
  source?: string;
  presented_as?: string;
};

export type PhysioSample = {
  t: number;
  hr: number;
  sys: number;
  dia: number;
  spo2: number;
  etco2: number;
  temp: number;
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
