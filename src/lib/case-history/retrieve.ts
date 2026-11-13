import type { Entry } from "./facts";

const STOP = new Set(["the", "and", "for", "are", "was", "were", "what", "when", "where", "which", "who", "whom", "how", "why", "did", "does", "has", "have", "had", "with", "this", "that", "from", "about", "any", "there", "their", "his", "her", "him", "she", "they", "them", "patient", "case", "record", "tell", "give", "please", "been", "being", "than", "then", "into", "out", "its", "not", "can", "could", "would", "should", "now", "still", "again", "also", "after", "before", "have", "take", "taken", "long", "term", "much", "many", "wrote", "write", "written", "done", "was", "is", "of", "to", "do", "get", "got"]);
const SYNONYM: Record<string, string[]> = {
  bp: ["pressure", "map"], hb: ["haemoglobin", "hemoglobin"], haemoglobin: ["hb"], hemoglobin: ["haemoglobin"], icu: ["intensive", "special"],
  meds: ["medicine", "medication"], medicine: ["medication", "drug"], drug: ["medication", "medicine"], allergic: ["allergy", "allergies"],
  bleed: ["blood", "loss"], blood: ["red", "cells", "loss"], ward: ["bed", "moved"], moved: ["transfer", "shifted"], shifted: ["moved", "transfer"],
  pending: ["awaited", "sent"], result: ["results", "awaited"], tube: ["airway", "intubated"],
};

const stem = (word: string) => word.replace(/(?:ing|ed|es|s)$/i, "").toLowerCase();
const PLACE = ["moved", "transfer", "ward", "bed", "icu", "recovery", "discharged"];
export function terms(question: string): string[] {
  const where = /\bwhere\b/i.test(question) ? PLACE : [];
  const base = question.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !STOP.has(word));
  const wide = [...base, ...where].flatMap((word) => [word, ...(SYNONYM[word] ?? [])]);
  return [...new Set(wide.map(stem))].filter((word) => word.length > 1);
}

/** The entries that share words with the question, best first: rarer words weigh more. Empty when nothing shares a word. */
export function retrieve(question: string, entries: Entry[], limit = 12): Entry[] {
  const want = terms(question);
  if (!want.length) return [];
  // A word also matches a source word that starts with the same five letters ("weigh" and "weight", "fasting" and "fasted").
  const pre = (word: string) => (word.length >= 5 ? `~${word.slice(0, 5)}` : word);
  const bags = entries.map((entry) => new Set(`${entry.label} ${entry.text} ${entry.detail ?? ""}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).flatMap((word) => [stem(word), pre(stem(word))])));
  const has = (index: number, word: string) => bags[index].has(word) || bags[index].has(pre(word));
  const weight = new Map(want.map((word) => [word, Math.log(1 + entries.length / (1 + bags.filter((_bag, index) => has(index, word)).length))]));
  const scored = entries.map((entry, index) => {
    const hits = want.filter((word) => has(index, word));
    return { entry, hits: hits.length, score: hits.reduce((sum, word) => sum + (weight.get(word) ?? 0), 0) };
  }).filter((item) => item.hits > 0);
  // One shared word is enough to be a candidate; the model decides, and answers nothing when no source supports it.
  const kept = scored.filter((item) => item.score >= 1);
  return kept.sort((a, b) => b.score - a.score).slice(0, limit).map((item) => item.entry);
}
