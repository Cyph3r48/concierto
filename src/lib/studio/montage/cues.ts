/**
 * Caption cues as files of their own. The master has its captions burned in; an editor, a
 * platform that takes a caption track, or a reviewer wants the same cues as text.
 * They come from the timeline the engine built the master from, so they match it by construction.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface CaptionCue {
  start_s: number;
  end_s: number;
  text: string;
  clip: string;
}

interface TimelineFile {
  captions?: Array<{ start: number; end: number; clip: string; words: Array<{ text: string }> }>;
}

export const CUES_JSON = "final/captions.json";
export const CUES_SRT = "final/captions.srt";

export function readCues(projectDir: string): CaptionCue[] {
  const file = join(projectDir, "edit", "work", "timeline.json");
  if (!existsSync(file)) return [];
  const timeline = JSON.parse(readFileSync(file, "utf8")) as TimelineFile;
  return (timeline.captions ?? []).map((c) => ({ start_s: c.start, end_s: c.end, text: c.words.map((w) => w.text).join(" "), clip: c.clip }));
}

function stamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const p = (n: number, w: number) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3_600_000), 2)}:${p(Math.floor(ms / 60_000) % 60, 2)}:${p(Math.floor(ms / 1000) % 60, 2)},${p(ms % 1000, 3)}`;
}

export function toSrt(cues: readonly CaptionCue[]): string {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start_s)} --> ${stamp(c.end_s)}\n${c.text}\n`).join("\n");
}

function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Write `final/captions.srt` and `final/captions.json` next to the master. Returns the cue count. */
export function exportCues(projectDir: string): number {
  const cues = readCues(projectDir);
  writeAtomic(join(projectDir, CUES_JSON), `${JSON.stringify(cues, null, 2)}\n`);
  writeAtomic(join(projectDir, CUES_SRT), toSrt(cues));
  return cues.length;
}
