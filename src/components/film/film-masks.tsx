"use client";

import { useEffect, useState, type RefObject } from "react";
import type { VideoSpec } from "@/lib/case-types";

/**
 * Opaque patches over regions of the film frame (a burned-in camera date), from video.masks (fractions of the frame). The patch sits in a box
 * with the frame's own proportions, centred in the pane, so it scales with the picture. Its colour is the mean of the picture just outside
 * the region, sampled once a second and after a seek; a dark patch until the first sample.
 */
export function FilmMasks({ masks, videoRef }: { masks: NonNullable<VideoSpec["masks"]>; videoRef: RefObject<HTMLVideoElement | null> }) {
  const [aspect, setAspect] = useState(1.25);
  const [colours, setColours] = useState<string[]>([]);
  const key = JSON.stringify(masks);
  useEffect(() => {
    const list = JSON.parse(key) as NonNullable<VideoSpec["masks"]>;
    const canvas = document.createElement("canvas");
    const sample = () => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      setAspect(video.videoWidth / video.videoHeight);
      const W = 180;
      const H = Math.max(8, Math.round(W / (video.videoWidth / video.videoHeight)));
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      try {
        ctx.drawImage(video, 0, 0, W, H);
        const next = list.map((m) => {
          // The ring: a band 3 px wide on every side of the rect, clipped to the frame.
          const x0 = Math.max(0, Math.floor(m.x * W) - 4), x1 = Math.min(W, Math.ceil((m.x + m.w) * W) + 4);
          const y0 = Math.max(0, Math.floor(m.y * H) - 4), y1 = Math.min(H, Math.ceil((m.y + m.h) * H) + 4);
          const data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
          let r = 0, g = 0, b = 0, n = 0;
          for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
            const inside = x >= Math.floor(m.x * W) - 1 && x < Math.ceil((m.x + m.w) * W) + 1 && y >= Math.floor(m.y * H) - 1 && y < Math.ceil((m.y + m.h) * H) + 1;
            if (inside) continue;
            const i = ((y - y0) * (x1 - x0) + (x - x0)) * 4;
            r += data[i]; g += data[i + 1]; b += data[i + 2]; n += 1;
          }
          return n ? `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})` : "rgb(8,12,16)";
        });
        setColours(next);
      } catch { /* a frame that cannot be read keeps the dark patch */ }
    };
    const timer = window.setInterval(sample, 1000);
    const video = videoRef.current;
    for (const name of ["seeked", "loadeddata"]) video?.addEventListener(name, sample);
    sample();
    return () => { window.clearInterval(timer); for (const name of ["seeked", "loadeddata"]) video?.removeEventListener(name, sample); };
  }, [key, videoRef]);
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center [container-type:size]" aria-hidden="true" data-film-masks>
      <div className="relative" style={{ width: `min(100cqw, ${aspect} * 100cqh)`, height: `min(100cqh, 100cqw / ${aspect})` }}>
        {masks.map((m, i) => (
          <div key={i} data-film-mask className="absolute" style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%`, background: colours[i] ?? "rgb(8,12,16)" }} />
        ))}
      </div>
    </div>
  );
}
