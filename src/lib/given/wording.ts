/** Wording B of the bench (true/false criteria, one question per category). State sent to Jev: { sentence }. Changing any word here changes WORDING_VERSION. */
export const WORDING_VERSION = "B1";
export const QUESTIONS = {
  "drug": {
    "given": {
      "type": "noul",
      "instructions": "Does this sentence say that a pressor was actually given to, or running into, this patient during this operation?",
      "criteria": {
        "true": "The sentence states that norepinephrine/noradrenaline/norad, epinephrine/adrenaline or vasopressin has been given, is running, or has been started or continued for this patient now.",
        "false": "The sentence is a plan, a future, a question, an exclusion, readiness, an equipment remark, an instruction to stop or hold, another day or place, or local or pledget adrenaline."
      }
    }
  },
  "blood": {
    "given": {
      "type": "noul",
      "instructions": "Does this sentence say that red cell blood was actually transfused into this patient during this operation?",
      "criteria": {
        "true": "The sentence states that red cell blood (PRBC, packed cells, units or bags of blood) has been transfused, is running, or has gone into this patient now.",
        "false": "The sentence is a plan, a future, a question, an exclusion, readiness, blood warmer or pump or other equipment, blood loss, blood sent back to the bank, another day or place, or a non-blood fluid."
      }
    },
    "count": {
      "type": "choice",
      "instructions": "How many units or bags of red cell blood does the sentence say have gone into the patient? Count only what the sentence states in words or digits. Do not add up.",
      "criteria": {
        "one": "The sentence states one unit or bag.",
        "two": "The sentence states two units or bags.",
        "three": "The sentence states three units or bags.",
        "four": "The sentence states four units or bags.",
        "five_or_more": "The sentence states five or more units or bags.",
        "not_stated": "The sentence states no number of units or bags, or no blood was given."
      }
    }
  },
  "lab": {
    "given": {
      "type": "noul",
      "instructions": "Does this sentence say that a lab sample from this patient was actually sent, or its result came back, during this operation?",
      "criteria": {
        "true": "The sentence states that a blood gas, haemoglobin, electrolyte, lactate or sugar sample from this patient has been drawn and sent, or that its result has come back, now.",
        "false": "The sentence is a plan, a future, a question, an exclusion, readiness, an empty syringe, a machine or other equipment, a pre-operative result, another day or place, or something not sent."
      }
    }
  }
} as const;
