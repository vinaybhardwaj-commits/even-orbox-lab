import { execFile } from "node:child_process";
import { mkdir, readFile, rename, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Where a clip's picture comes from: a file on this host, or an https address of the pack's film host. */
export type FilmSource = { clipId: string; input: string; masks: { x: number; y: number; w: number; h: number }[] };
export type FilmFrame = { second: number; jpeg: Buffer };

/** The same dark patch the player draws before it has sampled the picture around the date. */
const MASK_COLOUR = "0x080c10";

/** Frames are kept in the system temp folder, never in the case folder. */
const cacheDir = (packId: string) => join(tmpdir(), "orbox-film-frames", packId.replace(/[^A-Za-z0-9._-]/g, "_"));

/** One frame of the clip at the given second, masked like the player, as a JPEG 640 wide. Cached by pack, clip and second. */
async function frameAt(packId: string, source: FilmSource, second: number): Promise<Buffer | null> {
  const dir = cacheDir(packId);
  const tenth = Math.round(second * 10);
  const file = join(dir, `${source.clipId.replace(/[^A-Za-z0-9._-]/g, "_")}-${tenth}${source.masks.length ? "m" : ""}.jpg`);
  if (await stat(file).then(() => true, () => false)) return readFile(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const boxes = source.masks.map((m) => `drawbox=x=iw*${m.x}:y=ih*${m.y}:w=iw*${m.w}:h=ih*${m.h}:color=${MASK_COLOUR}:t=fill`);
  const filter = [...boxes, "scale=640:-2"].join(",");
  const part = `${file}.${process.pid}.part.jpg`;
  try {
    await run("ffmpeg", ["-v", "error", "-y", "-ss", (tenth / 10).toFixed(1), "-i", source.input, "-frames:v", "1", "-vf", filter, "-q:v", "4", part], { timeout: 20000 });
    await rename(part, file);
    return await readFile(file);
  } catch {
    return null;
  }
}

/** The frame at the second and the frames 5 s before and after it, kept inside the clip (0 to length). Frames that cannot be read are left out. */
export async function filmFrames(packId: string, source: FilmSource, second: number, lengthS: number): Promise<FilmFrame[]> {
  const last = Math.max(0, lengthS - 0.2);
  const clamp = (value: number) => Math.min(last, Math.max(0, value));
  const seconds = [...new Set([clamp(second - 5), clamp(second), clamp(second + 5)].map((value) => Math.round(value * 10) / 10))].sort((a, b) => a - b);
  const frames = await Promise.all(seconds.map(async (value) => ({ second: value, jpeg: await frameAt(packId, source, value) })));
  return frames.filter((frame): frame is FilmFrame => frame.jpeg !== null);
}
