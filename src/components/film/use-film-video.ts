import { useEffect, useRef } from "react";
import type { CasePack } from "@/lib/case-types";
import { fullFilmAt, fullFilms, uncoveredClips } from "@/lib/film-full";

/** Shared by the lap and open-field panes: which clip/proxy is playing and how it drives the case clock. */
export function useFilmVideo({
  pack,
  playhead,
  playing,
  seekToken,
  onClock,
  onDriving,
  onHold,
  snapshotRef,
  failedUrl,
}: {
  pack: CasePack;
  playhead: number;
  playing: boolean;
  seekToken: number;
  onClock: (ms: number) => void;
  onDriving: (driving: boolean) => void;
  /** True while the active video is seeking or has no frame yet: the case clock waits. */
  onHold: (hold: boolean) => void;
  /** A canvas under the video that keeps the last picture while the next clip loads. */
  snapshotRef: React.RefObject<HTMLCanvasElement | null>;
  failedUrl: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playheadRef = useRef(playhead);
  useEffect(() => { playheadRef.current = playhead; }, [playhead]);
  // A full film plays only inside its own span (the tape placed at its true time); without one a whole-case proxy plays everywhere, else a clip.
  const full = fullFilms(pack).length > 0;
  const proxy = full
    ? fullFilmAt(pack, playhead)
    : pack.media.fieldProxy?.available
      ? { url: pack.media.fieldProxy.url, t_start: 0, t_end: pack.manifest.clock.duration_ms }
      : null;
  const scheduled = (full ? uncoveredClips(pack) : pack.media.fieldClips).find((clip) => playhead >= clip.t_start && playhead < clip.t_end);
  const segment = scheduled?.available ? scheduled : null;
  const media = proxy ?? segment;
  const activeMedia = media && failedUrl !== media.url ? media : null;
  const activeUrl = activeMedia?.url ?? "";
  const activeStart = activeMedia?.t_start ?? 0;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) return;
    const target = Math.max(0, (playheadRef.current - activeStart) / 1000);
    if (Math.abs(video.currentTime - target) > 0.25) video.currentTime = target;
  }, [seekToken, activeUrl, activeStart]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) return;
    if (playing && !video.ended) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
      return;
    }
    let frame = requestAnimationFrame(function tick() {
      if (!video.paused && !video.ended) onClock(activeStart + video.currentTime * 1000);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, activeUrl, activeStart, onClock]);

  useEffect(() => () => onDriving(false), [activeUrl, onDriving]);

  // Release the element of a clip that is replaced. An unreleased element keeps its open-ended preload request alive,
  // which on one shared HTTP/2 connection holds back the next clip's requests (the film stays black). The last picture is
  // kept on the canvas under the video until the next clip has a frame.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) return;
    const snapshot = () => snapshotRef.current; // the canvas outlives the video element, so it is read when the clip is replaced
    return () => {
      const canvas = snapshot();
      if (canvas && video.readyState >= 2 && video.videoWidth > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d")?.drawImage(video, 0, 0);
        canvas.style.visibility = "visible";
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [activeUrl, snapshotRef]);

  // The case clock waits while the video seeks or has no frame; the picture stays (no label, no spinner).
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) {
      onHold(false);
      // No clip at this minute: the last picture of an earlier clip is not shown at a time it does not belong to.
      if (snapshotRef.current) snapshotRef.current.style.visibility = "hidden";
      return;
    }
    const update = () => {
      const hold = video.seeking || video.readyState < 2;
      onHold(hold);
      if (!hold && snapshotRef.current) snapshotRef.current.style.visibility = "hidden";
    };
    update();
    const events = ["loadstart", "loadedmetadata", "loadeddata", "canplay", "seeking", "seeked", "waiting", "playing", "emptied"];
    for (const name of events) video.addEventListener(name, update);
    return () => { for (const name of events) video.removeEventListener(name, update); onHold(false); };
  }, [activeUrl, onHold, snapshotRef]);

  return { videoRef, activeMedia, scheduled, onDriving, onClock };
}
