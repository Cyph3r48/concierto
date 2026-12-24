/**
 * The local media work the generate kinds need, behind one small interface so a test can
 * stand in for ffmpeg: a clip's 540p proxy, an image's thumbnail, the voice of a take,
 * frames for a model that reads images.
 */
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, extname } from "node:path";
import { type MediaProbeResult, probeMedia, resolveMediaBinary } from "../studio-media.ts";
import { sampleFrames, scaleImage } from "./research/download.ts";

/** The short side of a clip's playback proxy, in pixels. */
export const CLIP_PROXY_SHORT_SIDE = 540;
/** Width of an image version's thumbnail. */
export const THUMB_WIDTH = 540;
/** Width of a Moodboard pin as a text model is shown it. */
export const PIN_WIDTH = 512;

/** Longest side of an imported photo. */
export const PHOTO_MAX_SIDE = 2048;
/**
 * The photo types an import takes, and the reader ffmpeg is held to for each. Naming it matters twice: the file
 * cannot pick a stranger one, and a phone's two-picture HDR JPEG otherwise decodes with a green strip.
 */
export const PHOTO_READERS = { ".jpg": "jpeg_pipe", ".png": "png_pipe", ".webp": "webp_pipe" } as const;
export type PhotoExt = keyof typeof PHOTO_READERS;

export interface MediaTools {
  probe(file: string): Promise<MediaProbeResult>;
  /** H.264 + AAC, faststart, short side at most 540 px: what the browser scrubs. */
  clipProxy(input: string, output: string): Promise<void>;
  /** A JPEG no wider than 540 px: what a grid of versions loads. */
  thumb(input: string, output: string): Promise<void>;
  /** The owner's photo, re-encoded upright and at most 2048 px, with its metadata (GPS, camera) gone. `ext` is the type its bytes say. */
  photo(input: string, output: string, ext: PhotoExt): Promise<void>;
  /** The spoken track of a clip as mono 44.1 kHz WAV: the voice reference. */
  extractVoice(input: string, output: string): Promise<void>;
  /** Evenly spaced JPEG frames, as base64. */
  frames(video: string, durationS: number, count: number): Promise<Array<{ at_s: number; jpeg_base64: string }>>;
  /** One image as a small base64 JPEG; null when it cannot be read. */
  imageJpeg(image: string, width?: number): Promise<string | null>;
}

async function ffmpeg(args: string[]): Promise<void> {
  const bin = resolveMediaBinary("ffmpeg");
  if (!bin) throw new Error("ffmpeg binary not found in PATH");
  const proc = Bun.spawn([bin, "-y", "-hide_banner", "-loglevel", "error", ...args], { stdout: "ignore", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${stderr.trim().slice(-300)}`);
}

/** Write to a temp file beside the target and rename, so a reader never sees half a file. */
async function atomically(output: string, ext: string, write: (tmp: string) => Promise<void>): Promise<void> {
  mkdirSync(dirname(output), { recursive: true });
  const tmp = `${output}.tmp.${process.pid}.${Date.now()}${ext}`;
  try {
    await write(tmp);
    renameSync(tmp, output);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export const localMediaTools: MediaTools = {
  probe: probeMedia,

  async clipProxy(input, output) {
    const probe = await probeMedia(input);
    const s = CLIP_PROXY_SHORT_SIDE;
    // Bound the short side, never upscale, keep both dimensions even.
    const scale = `scale='if(gte(iw,ih),-2,min(iw,${s}))':'if(gte(iw,ih),min(ih,${s}),-2)'`;
    await atomically(output, ".mp4", (tmp) =>
      ffmpeg([
        "-i",
        input,
        "-vf",
        scale,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "24",
        "-maxrate",
        "1400k",
        "-bufsize",
        "2800k",
        "-movflags",
        "+faststart",
        ...(probe.has_audio ? ["-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "128k"] : ["-an"]),
        tmp,
      ]),
    );
  },

  thumb: (input, output) => scaleImage(input, output, THUMB_WIDTH),

  async photo(input, output, ext) {
    const fit = `scale='min(iw,${PHOTO_MAX_SIDE})':'min(ih,${PHOTO_MAX_SIDE})':force_original_aspect_ratio=decrease,sidedata=mode=delete`;
    await atomically(output, extname(output), (tmp) => ffmpeg(["-max_pixels", "120000000", "-f", PHOTO_READERS[ext], "-i", input, "-map", "0:v:0", "-frames:v", "1", "-vf", fit, "-map_metadata", "-1", "-q:v", "2", tmp]));
  },

  async extractVoice(input, output) {
    const probe = await probeMedia(input);
    if (!probe.has_audio) throw new Error("This take has no audio track to take a voice from");
    await atomically(output, ".wav", (tmp) => ffmpeg(["-i", input, "-vn", "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", tmp]));
  },

  frames: (video, durationS, count) => sampleFrames(video, durationS, count),

  async imageJpeg(image, width = PIN_WIDTH) {
    const bin = resolveMediaBinary("ffmpeg");
    if (!bin) return null;
    const proc = Bun.spawn([bin, "-hide_banner", "-loglevel", "error", "-i", image, "-frames:v", "1", "-vf", `scale='min(${width},iw)':-2`, "-q:v", "5", "-f", "image2pipe", "-c:v", "mjpeg", "-"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const [bytes, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), proc.exited]);
    return code === 0 && bytes.byteLength > 0 ? Buffer.from(bytes).toString("base64") : null;
  },
};
