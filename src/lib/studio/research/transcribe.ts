/**
 * Local transcripts, so they cost nothing: mlx-whisper where it is installed (the same model the
 * montage aligns captions with), else the editor's offline faster-whisper. A transcript is text written by a stranger: it is stored and shown as
 * data, never interpreted.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run, workerEnv } from "../../../../packages/editor/src/proc.ts";
import { speechProblem, WHISPER_DEPS } from "../../../../packages/editor/src/speech.ts";
import type { Transcript, TranscriptSegment } from "../../../../apps/studio/src/lib/contract.ts";
import type { Library } from "./library.ts";

export const WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo";

export type Transcriber = (mediaPath: string, options: { signal?: AbortSignal }) => Promise<Transcript>;

function whisperBinary(): string | null {
  const local = join(homedir(), ".local", "bin", "mlx_whisper");
  return Bun.which("mlx_whisper") ?? (existsSync(local) ? local : null);
}

/** Whisper's JSON → the transcript Studio keeps: trimmed segments with times to 0.01 s. */
export function parseWhisperJson(raw: unknown, now = new Date()): Transcript {
  const data = (raw && typeof raw === "object" ? raw : {}) as { text?: unknown; language?: unknown; segments?: unknown };
  const segments: TranscriptSegment[] = [];
  for (const seg of Array.isArray(data.segments) ? data.segments : []) {
    const s = seg as { start?: unknown; end?: unknown; text?: unknown };
    const text = typeof s.text === "string" ? s.text.trim() : "";
    if (!text || typeof s.start !== "number" || typeof s.end !== "number") continue;
    segments.push({ start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100, text });
  }
  const text = typeof data.text === "string" && data.text.trim() ? data.text.trim() : segments.map((s) => s.text).join(" ");
  return { text, language: typeof data.language === "string" ? data.language : null, segments, created_at: now.toISOString() };
}

/** mlx_whisper exits 0 even when it gives up on a file: the reason is its "Skipping … due to …" line. */
export function whisperSkipReason(stderr: string): string | null {
  const lines = stderr.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = /^Skipping .+? due to (.+)$/.exec(lines[i]!.trim());
    if (match) return match[1]!.trim().slice(0, 300);
  }
  return null;
}

const mlxWhisper = async (bin: string, mediaPath: string, signal?: AbortSignal): Promise<Transcript> => {
  const outDir = mkdtempSync(join(tmpdir(), "studio-whisper-"));
  try {
    const proc = Bun.spawn([bin, mediaPath, "--model", WHISPER_MODEL, "--output-format", "json", "--output-dir", outDir, "--verbose", "False"], {
      stdout: "pipe",
      stderr: "pipe",
      signal,
    });
    // The "Skipping … due to …" line goes to stdout, the traceback to stderr: read both.
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`mlx_whisper failed (${code}): ${stderr.trim().slice(-300)}`);
    const out = join(outDir, `${basename(mediaPath, extname(mediaPath))}.json`);
    if (!existsSync(out)) throw new Error(`mlx_whisper could not transcribe this video: ${whisperSkipReason(stdout) ?? whisperSkipReason(stderr) ?? "it wrote no transcript"}`);
    return parseWhisperJson(JSON.parse(readFileSync(out, "utf8")));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
};

const script = fileURLToPath(new URL("../../../../packages/editor/scripts/transcribe.py", import.meta.url));

/** Word timings → lines: a new one after a sentence ends, after a pause of 0.8 s or more, or at 14 words.
 * A text with no space before it continues the word before ("grass" + "-fed") and stays on its line. */
export function wordsToSegments(words: TranscriptSegment[]): TranscriptSegment[] {
  const lines: TranscriptSegment[][] = [];
  for (const word of words) {
    const line = lines.at(-1);
    const last = line?.at(-1);
    // The pause is compared in whole milliseconds, so float error cannot move the 0.8 s line.
    if (!line || !last) lines.push([word]);
    else if (!/^\s/.test(word.text)) line.push(word);
    else if (/[.!?…。！？]["'”’)\]]*$/.test(last.text) || Math.round((word.start - last.end) * 1000) >= 800 || line.length >= 14) lines.push([word]);
    else line.push(word);
  }
  return lines.map((line) => ({ start: line[0]!.start, end: line.at(-1)!.end, text: line.map((w) => w.text).join("").trim() }));
}

/** The editor's speech reader, under its rules: offline, and no key in the child's environment. */
async function fasterWhisper(mediaPath: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Transcript> {
  const problem = await speechProblem(env);
  if (problem) throw new Error(problem);
  // The speech reader crashes on a file with no sound track, and such a file has no words.
  const audio = await run("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", mediaPath], { env: workerEnv(env), signal });
  if (!audio.stdout.trim()) return parseWhisperJson({ segments: [] });
  const { stdout } = await run("uv", ["run", ...WHISPER_DEPS, "python", script, mediaPath, "--vad"], { env: workerEnv(env), signal });
  return parseWhisperJson({ segments: wordsToSegments(JSON.parse(stdout) as TranscriptSegment[]) });
}

/** mlx_whisper when this computer has it, else faster-whisper. The options are for tests. */
export function createTranscriber({ mlx = whisperBinary, env = process.env }: { mlx?: () => string | null; env?: NodeJS.ProcessEnv } = {}): Transcriber {
  return (mediaPath, { signal }) => {
    const bin = mlx();
    return bin ? mlxWhisper(bin, mediaPath, signal) : fasterWhisper(mediaPath, env, signal);
  };
}

/** The item's transcript, made now if it has none. The video must already be local. */
export async function ensureTranscript(library: Library, id: string, transcriber: Transcriber, options: { signal?: AbortSignal } = {}): Promise<Transcript> {
  const existing = library.transcript(id);
  if (existing) return existing;
  const source = library.mediaPath(id, "proxy") ?? library.mediaPath(id, "media");
  if (!source) throw new Error("The video is not downloaded yet");
  const transcript = await transcriber(source, options);
  library.setTranscript(id, transcript);
  return transcript;
}
