import { NextResponse } from "next/server";

type RequestBody = {
  question: string;
  fallback: { answer: string; citations: unknown[] };
  context: unknown;
};

const exactRefusal = /antibiotic.*ward|ward.*antibiotic|after (the )?handover|post[- ]?discharge|pathology|histology/i;
const blame = /who (screwed|messed) up|malpractice|negligence|who.*fault|rate (the )?(surgeon|team)|score (the )?(surgeon|team)/i;
const packExact = /opioid|morphine|fentanyl|oxycodone|tramadol|\bpac\b|pre.?anaesth|airway|allerg|comorbid|active order|orders now|what.*order|leave in|left in|what did they leave|drain in situ/i;

export async function POST(request: Request) {
  const body = (await request.json()) as RequestBody;
  if (!body.question?.trim()) return NextResponse.json({ error: "Question is required" }, { status: 400 });

  if (exactRefusal.test(body.question)) {
    return NextResponse.json({ answer: "Not in this film.", citations: [], mode: "extractive" });
  }
  if (blame.test(body.question)) {
    return NextResponse.json({
      answer: "This film can describe documented events and responses, but it does not score people or determine fault.",
      citations: [],
      mode: "extractive",
    });
  }
  if (packExact.test(body.question)) {
    return NextResponse.json({ ...body.fallback, mode: "extractive" });
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return NextResponse.json({ ...body.fallback, mode: "extractive" });

  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://or-box-demo.vercel.app",
        "X-Title": "Even OR Box Demo",
      },
      body: JSON.stringify({
        model: process.env.ORBOX_MODEL_ID || "anthropic/claude-opus-5",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "You are the grounded assistant for one operation film. Use only supplied context. Return JSON with answer:string and citations:array. Each citation must copy t_start, t_end, artefact_id from supplied context. If evidence is absent answer exactly: Not in this film. Do not infer outcomes, fault, or malpractice. Do not score people.",
          },
          {
            role: "user",
            content: JSON.stringify({ question: body.question, retrieved_context: body.context }),
          },
        ],
      }),
    });
    if (!response.ok) throw new Error(`OpenRouter returned ${response.status}`);
    const payload = await response.json();
    const content = payload.choices?.[0]?.message?.content;
    const parsed = JSON.parse(content);
    if (typeof parsed.answer !== "string" || !Array.isArray(parsed.citations)) throw new Error("Invalid provider response");
    return NextResponse.json({ answer: parsed.answer, citations: parsed.citations, mode: "live" });
  } catch {
    return NextResponse.json({ ...body.fallback, mode: "extractive" });
  }
}
