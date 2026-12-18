/**
 * Getting media onto disk: videos, images, and the still frames the feeds use as covers.
 * Platform CDN links expire within hours and the app's CSP forbids remote media, so
 * everything the browser shows is fetched here first.
 *
 * Remote bytes arrive only through the controlled downloader (`../net/downloader.ts`): an
 * allowlisted CDN host, public addresses only, redirects re-checked, size and type limits.
 * There is no fallback. When a public fetch fails the item keeps its link, is marked
 * unavailable with a reason (see `availabilityOf`), and the operator imports a local file.
 */
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { resolveMediaBinary } from "../../studio-media.ts";
import { DownloadError, type Downloader, downloader as defaultDownloader } from "../net/downloader.ts";
import type { SourceName } from "../net/policy.ts";

export type { Downloader };

/** The platform an item came from names its allowlist. */
export function sourceOf(platform: string): SourceName {
  if (platform === "tiktok" || platform === "ig" || platform === "pinterest") return platform;
  throw new DownloadError("policy_host", `No media source is defined for ${platform}`);
}

/** Fetch one remote video to `destPath`. */
export async function downloadVideo(dl: Downloader, platform: string, url: string, destPath: string, signal?: AbortSignal): Promise<void> {
  await dl.download(url, { source: sourceOf(platform), dest: destPath, kinds: ["video"], signal });
}

/**
 * Fetch one remote image to `<destBase><ext>`, the extension taken from the bytes. Returns the
 * path written. The file appears by an atomic rename, so a reader never sees half of it.
 */
export async function downloadImage(dl: Downloader, platform: string, url: string, destBase: string, signal?: AbortSignal): Promise<string> {
  const { path } = await dl.download(url, { source: sourceOf(platform), dest: (type) => `${destBase}${type.ext}`, kinds: ["image"], signal });
  return path;
}

export { defaultDownloader };

async function ffmpeg(args: string[]): Promise<void> {
  const bin = resolveMediaBinary("ffmpeg");
  if (!bin) throw new Error("ffmpeg binary not found in PATH");
  const proc = Bun.spawn([bin, "-y", "-hide_banner", "-loglevel", "error", ...args], { stdout: "ignore", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${stderr.trim().slice(-300)}`);
}

/** One JPEG frame of a video, `width` pixels wide, for a feed cover. */
export async function grabFrame(videoPath: string, destJpg: string, options: { atS?: number; width?: number } = {}): Promise<void> {
  mkdirSync(dirname(destJpg), { recursive: true });
  const tmp = `${destJpg}.tmp.${process.pid}.jpg`;
  try {
    await ffmpeg(["-ss", String(options.atS ?? 0.5), "-i", videoPath, "-frames:v", "1", "-vf", `scale=${options.width ?? 480}:-2`, "-q:v", "4", tmp]);
    renameSync(tmp, destJpg);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** A JPEG copy of an image no wider than `width`: what a feed tile loads. */
export async function scaleImage(srcPath: string, destJpg: string, width = 474): Promise<void> {
  mkdirSync(dirname(destJpg), { recursive: true });
  const tmp = `${destJpg}.tmp.${process.pid}.jpg`;
  try {
    await ffmpeg(["-i", srcPath, "-frames:v", "1", "-vf", `scale='min(${width},iw)':-2`, "-q:v", "4", tmp]);
    renameSync(tmp, destJpg);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** `count` evenly spaced JPEG frames, as base64, for a model that reads images. */
export async function sampleFrames(videoPath: string, durationS: number, count: number, width = 384): Promise<Array<{ at_s: number; jpeg_base64: string }>> {
  const bin = resolveMediaBinary("ffmpeg");
  if (!bin) throw new Error("ffmpeg binary not found in PATH");
  const span = Math.max(durationS, 0.5);
  const frames: Array<{ at_s: number; jpeg_base64: string }> = [];
  for (let i = 0; i < count; i++) {
    const at = Math.round(((i + 0.5) / count) * span * 10) / 10;
    const proc = Bun.spawn(
      [bin, "-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", videoPath, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "6", "-f", "image2pipe", "-c:v", "mjpeg", "-"],
      { stdout: "pipe", stderr: "ignore" },
    );
    const [bytes, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), proc.exited]);
    if (code === 0 && bytes.byteLength > 0) frames.push({ at_s: at, jpeg_base64: Buffer.from(bytes).toString("base64") });
  }
  return frames;
}
