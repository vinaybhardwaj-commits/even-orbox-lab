// Contract 1.5 waveform track: shared by the routes, the strip and the checks. No server imports here.
export type WaveGroup = "ecg" | "pleth" | "abp" | "co2" | "resp" | "other";

export type WaveChannel = {
  id: string;
  label: string;
  group: WaveGroup;
  unit: string;
  rate_hz: number;
  scale: number;
  offset: number;
  t0_rel_ms: number;
  t1_rel_ms: number;
  display_min: number | null;
  display_max: number | null;
};

export type WaveIndex = {
  contract: string;
  chunk_s: number;
  missing: number;
  dtype: string;
  channels: WaveChannel[];
};

export const WAVE_ID = /^[a-z][a-z0-9_]{0,23}$/;
export const WAVE_CHUNK = /^\d{5}$/;

const ECG_ORDER = ["ecg_ii", "ecg_i", "ecg_iii", "ecg_avr", "ecg_avl", "ecg_avf", "ecg_v"];
const GROUP_ORDER: WaveGroup[] = ["ecg", "pleth", "abp", "co2", "resp", "other"];

/** ECG leads (II first, then I, III, aVR, aVL, aVF, V), pleth, arterial, CO2, respiration, others. */
export function orderChannels(channels: WaveChannel[]): WaveChannel[] {
  const rank = (channel: WaveChannel) => {
    const group = GROUP_ORDER.indexOf(channel.group);
    const lead = channel.group === "ecg" ? ECG_ORDER.indexOf(channel.id) : 0;
    // Central venous pressure stands right after the arterial row.
    if (channel.id === "cvp") return GROUP_ORDER.indexOf("abp") * 100 + 60;
    return group * 100 + (lead < 0 ? 50 : lead);
  };
  return [...channels].sort((a, b) => rank(a) - rank(b));
}

/** Rows shown before the lead control is opened: II, V, pleth, arterial, CO2, respiration (those that exist). Central venous pressure is held for the opened view: it is recorded for a few minutes only, and an empty row would push CO2 down. */
export function defaultChannels(channels: WaveChannel[]): WaveChannel[] {
  return orderChannels(channels).filter((channel) => channel.group === "ecg" ? channel.id === "ecg_ii" || channel.id === "ecg_v" : channel.group !== "other");
}

export function validIndex(value: unknown): value is WaveIndex {
  if (!value || typeof value !== "object") return false;
  const index = value as WaveIndex;
  if (!Array.isArray(index.channels) || !Number.isFinite(index.chunk_s) || index.chunk_s <= 0 || !Number.isFinite(index.missing)) return false;
  return index.channels.every((channel) => channel && WAVE_ID.test(channel.id) && Number.isFinite(channel.rate_hz) && channel.rate_hz > 0 && Number.isFinite(channel.scale) && Number.isFinite(channel.offset));
}
