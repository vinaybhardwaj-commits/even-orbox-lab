"use client";

import { useEffect, type RefObject } from "react";
import { sectionTarget, type Target } from "@/lib/knob/mirror-map";
import type { MirrorView } from "./use-mirror";

// Marks the During tab with the mirror: sets data-rec-mirror on the row(s) or the chip the knob points at (a DOM attribute only; React's own markup is not touched).
// Nothing is marked when there is no view. Follow knob scrolls the marked element into view inside the dock's body; with Follow off the dock never moves.

export const MIRROR_CSS = `
[data-rec-mirror]{outline:2px solid #2563eb;outline-offset:2px;border-radius:3px}
[data-rec-mirror="row"]{outline-style:dashed;background:#eff6ff}
[data-rec-mirror="strong"]{outline-width:3px;background:#dbeafe}
[data-rec-mirror="fade"]{animation:rec-mirror-fade 1.3s ease-out forwards}
@keyframes rec-mirror-fade{from{outline-color:#2563eb;background-color:#dbeafe}to{outline-color:transparent;background-color:transparent}}
@media (prefers-reduced-motion:reduce){[data-rec-mirror="fade"]{animation:none;outline-color:transparent}}
[data-rec-mirror],[data-rec-ghost]{scroll-margin-top:96px;scroll-margin-bottom:16px}
[data-rec-ghost]{margin:0;font-family:ui-monospace,monospace;font-size:11px;font-weight:700;color:#1d4ed8;padding-left:4.75rem}
`;

const esc = (value: string) => value.replace(/["\\]/g, "\\$&");

function find(root: Element, target: Target, section: string | null): Element[] {
  if (target.kind === "chip" && "btn" in target && target.btn.startsWith("io-quick-")) {
    // The quick fluids carry no id on the page (the markup stays as it was): they follow the Fluid button in the "In and out" row.
    const buttons = [...(root.querySelector('[data-rec-row="In and out"]')?.querySelectorAll("button") ?? [])];
    const at = buttons.findIndex((el) => el.getAttribute("data-rec-btn") === "io-fluid");
    const hit = at >= 0 ? buttons[at + 1 + Number(target.btn.slice("io-quick-".length))] : undefined;
    if (hit) return [hit];
  } else if (target.kind === "chip") {
    const hit = root.querySelector("drug" in target ? `[data-rec-chip="${esc(target.drug)}"]` : `[data-rec-btn="${esc(target.btn)}"]`);
    if (hit) return [hit];
  }
  // A row target, a chip that is not on screen, or a ghost-only item: the section's rows.
  const rows = target.kind === "row" ? target.rows : section ? sectionRows(section) : [];
  return rows.flatMap((row) => [...root.querySelectorAll(`[data-rec-row="${esc(row)}"]`)]);
}

function sectionRows(section: string): string[] { const t = sectionTarget(section); return t.kind === "row" ? t.rows : t.kind === "chip" ? ["Events"] : []; }

export function useMirrorMarks(rootRef: RefObject<HTMLElement | null>, view: MirrorView | null, follow: boolean, contentSel = "[data-rec-content]") {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const clear = () => root.querySelectorAll("[data-rec-mirror]").forEach((el) => el.removeAttribute("data-rec-mirror"));
    const apply = (scroll: boolean) => {
      clear();
      if (!view) return;
      const els = find(root, view.target, view.section);
      els.forEach((el) => el.setAttribute("data-rec-mirror", view.mode));
      const first = els[0];
      const box = root.querySelector(contentSel);
      if (scroll && follow && view.mode !== "fade" && first) {
        // The chip comes into view together with its ghost line (the line sits under the row, below the chip).
        const ghost = root.querySelector("[data-rec-ghost]");
        const last = ghost ?? first;
        // The dock scrolls its own body; the phone panel has none (the page scrolls): there the page scrolls, and the fixed page header is kept clear.
        if (box instanceof HTMLElement && box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY !== "visible") {
          const a = first.getBoundingClientRect(), z = last.getBoundingClientRect(), b = box.getBoundingClientRect();
          if (a.top < b.top) box.scrollTop += a.top - b.top - 4;
          else if (z.bottom > b.bottom) box.scrollTop += Math.min(z.bottom - b.bottom + 4, a.top - b.top);
        } else {
          // The phone panel: some ancestor (or the page) scrolls. The fixed page header is kept clear by a scroll margin as tall as it is; the ghost line first (so it is in view), then the chip (which wins when both cannot fit).
          const header = document.querySelector("header");
          const margin = `${Math.ceil(Math.max(header ? header.getBoundingClientRect().bottom : 0, 0)) + 8}px`;
          const targets = ghost ? [ghost, first] : [first];
          targets.forEach((el) => el instanceof HTMLElement && (el.style.scrollMarginTop = margin));
          targets.forEach((el) => el.scrollIntoView({ block: "nearest" }));
          targets.forEach((el) => el instanceof HTMLElement && el.style.removeProperty("scroll-margin-top"));
        }
      }
    };
    apply(true);
    // The tab redraws on its own (a form opens, a drug is saved): mark again, without scrolling.
    const body = root.querySelector(contentSel);
    let frame = 0;
    const observer = body ? new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => apply(false)); }) : null;
    if (body && observer) observer.observe(body, { childList: true, subtree: true });
    return () => { observer?.disconnect(); cancelAnimationFrame(frame); clear(); };
  }, [rootRef, view, follow, contentSel]);
}
