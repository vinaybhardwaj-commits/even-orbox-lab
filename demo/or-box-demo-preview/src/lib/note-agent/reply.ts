import type { BeatSheet, NoteAgentState } from "@/lib/note-agent";
import { isAnswer, isRequest, isStall, termHits as elementHits } from "@/lib/note-agent/answer";
import { isAcknowledgement, isFiller, matchSlot, termHits } from "@/lib/note-agent/extras";

// Server only: the classifier may call a model (answer.ts), so this file is never imported by the viewer.

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * What the surgeon's words are while a question is waiting for this person.
 * "filler": nothing for a note ("okay", "one second", "not now", "ask me later", "give me 5 minutes"); dropped and the question keeps waiting.
 * "answer": filed under the asked section, and only when `judge` (isAnswer: a model, or the rules when no model is there) says the words
 *           answer that question. Nothing else is ever filed under it.
 * "dictation": placed by their content like any dictation, or kept in Not placed when they fit nothing; the question keeps waiting.
 */
export async function classifyReply(sheet: BeatSheet, state: NoteAgentState, text: string, judge: typeof isAnswer = isAnswer): Promise<"filler" | "answer" | "dictation"> {
  if (isFiller(text)) return "filler";
  const slot = sheet.slots.find((item) => item.id === state.pendingQuestionSlot);
  if (!slot) return "dictation";
  // "Ask Dr Rao.", "Ask the anaesthesia team.", "Yes please, suction.": a request names things but says nothing for the note.
  if (isRequest(text) && wordCount(text) <= 10) return "filler";
  if (isStall(text) && wordCount(text) <= 10) {
    // A stall with the element's own words in it ("One drain on the left, I'll check the size later.") is kept as dictation: it is placed,
    // or kept in Not placed. A bare stall, or a request to staff, is nothing for the note.
    return !isRequest(text) && elementHits(slot, text) > 0 ? "dictation" : "filler";
  }
  // Words that belong to another section and say nothing of this one are that section's dictation.
  const other = matchSlot(sheet, text);
  // (A question about a person has no words of its own, so a name that holds "Surgeon" is still its answer.)
  if (other && other !== slot.id && slot.listen.length > 0 && termHits(slot, text) === 0) return "dictation";
  const verdict = await judge(slot.mouth.say ?? slot.open_q ?? slot.id, slot, text);
  if (verdict.answer) return "answer";
  // "um, yeah" to a question it does not answer is nothing for the note, and not worth a place in Not placed.
  return isAcknowledgement(text) ? "filler" : "dictation";
}

