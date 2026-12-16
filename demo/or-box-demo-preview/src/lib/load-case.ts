import type { CasePack } from "./case-types";

export async function loadCase(caseId: string): Promise<CasePack> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`/api/cases/${encodeURIComponent(caseId)}`, {
      signal: controller.signal,
    });
    const payload = (await response.json()) as CasePack | { error?: string };
    if (!response.ok) {
      throw new Error("error" in payload && payload.error
        ? payload.error
        : `Case package request failed (${response.status}).`);
    }
    return payload as CasePack;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("Case package request timed out.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}
