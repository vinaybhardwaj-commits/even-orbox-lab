import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { privateCaseBase } from "@/lib/read-case";

export const runtime = "nodejs";

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
};

/**
 * The file as a web stream. A client that closes the request (a video seek, a closed tab) cancels the stream: the read is stopped and a late
 * chunk, end or error is dropped. Readable.toWeb writes into a controller that is already closed, which ends the server with an uncaught exception.
 */
function fileBody(file: string, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
  const source = createReadStream(file, range);
  let done = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = (action: () => void) => {
        if (done) return;
        done = true;
        try { action(); } catch { /* the client is gone */ }
      };
      source.on("data", (chunk: string | Buffer) => {
        if (done) return;
        try {
          controller.enqueue(new Uint8Array(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
          if ((controller.desiredSize ?? 1) <= 0) source.pause();
        } catch {
          finish(() => undefined);
          source.destroy();
        }
      });
      source.on("end", () => finish(() => controller.close()));
      source.on("error", (error) => finish(() => controller.error(error)));
    },
    pull() {
      if (!done) source.resume();
    },
    cancel() {
      done = true;
      source.destroy();
    },
  });
}

function notFound() {
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

/** Streams media of a private case pack (ORBOX_PRIVATE_CASES_DIR) with Range support. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; path: string[] }> },
) {
  const { id, path } = await params;
  const base = await privateCaseBase(id);
  if (!base) return notFound();
  // Reject traversal before touching the disk: no dot segments, separators or NULs.
  if (!path.length || path.some((part) => !part || part === "." || part === ".." || /[\\/\0]/.test(part))) {
    return notFound();
  }
  const type = TYPES[path[path.length - 1].slice(path[path.length - 1].lastIndexOf(".")).toLowerCase()];
  if (!type) return notFound();

  let file: string;
  let size: number;
  try {
    // The pack folder itself may be a symlink (the TKR pack is). Everything else must stay
    // inside <real pack>/media: a symlinked media/ dir or file that leaves the pack is refused.
    const pack = await realpath(base);
    const root = join(pack, "media") + sep;
    file = await realpath(join(base, "media", ...path));
    if (!file.startsWith(root)) return notFound();
    const info = await stat(file);
    if (!info.isFile()) return notFound();
    size = info.size;
  } catch {
    return notFound();
  }

  const headers: Record<string, string> = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
  };
  const range = request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2])) {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    let start: number;
    let end: number;
    if (!match[1]) {
      start = Math.max(0, size - Number(match[2]));
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    }
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    return new Response(fileBody(file, { start, end }), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(fileBody(file), {
    headers: { ...headers, "Content-Length": String(size) },
  });
}
