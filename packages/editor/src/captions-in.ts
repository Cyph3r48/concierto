// Bundle caption cues are in timeline time; the editor keeps captions in asset time so they survive a re-cut.
// This maps each cue back through the incoming main video track, and spreads its text over time as words.
import type { CaptionCue, Word } from './types.ts';

// One main-track item in seconds: asset time srcIn..srcOut plays at timeline time `at`.
export interface PlacedClip { assetId: string; srcIn: number; srcOut: number; at: number }
export interface TimedCue { start: number; end: number; text: string }

const MIN_SPAN = 1e-6;

// The words of `text` laid over start..end, each given time in proportion to its length.
export function spreadWords(text: string, start: number, end: number): { text: string; start: number; end: number }[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  const total = tokens.reduce((n, t) => n + t.length, 0);
  let used = 0;
  return tokens.map((t) => {
    const a = start + ((end - start) * used) / total;
    used += t.length;
    return { text: t, start: a, end: start + ((end - start) * used) / total };
  });
}

// A cue that crosses from one clip into the next splits in two, each piece keeping the words that were spoken in it.
// A word that falls where no clip plays (a gap in the track) has nothing to caption and is left out.
export function cuesToSource(clips: PlacedClip[], cues: TimedCue[]): CaptionCue[] {
  const out: CaptionCue[] = [];
  const clipAt = (t: number) => clips.find((c) => t >= c.at && t < c.at + (c.srcOut - c.srcIn));
  for (const q of cues) {
    let open: { clip: PlacedClip; words: { text: string; start: number; end: number }[] } | undefined;
    const close = () => {
      if (!open) return;
      const { clip, words } = open;
      const local = (t: number) => Math.min(clip.srcOut, Math.max(clip.srcIn, clip.srcIn + (t - clip.at)));
      out.push({ assetId: clip.assetId, srcStart: local(words[0].start), srcEnd: local(words.at(-1)!.end), text: words.map((w) => w.text).join(' '), emphasis: [] });
      open = undefined;
    };
    for (const w of spreadWords(q.text, q.start, q.end)) {
      const clip = w.end - w.start < MIN_SPAN ? undefined : clipAt((w.start + w.end) / 2);
      if (!clip) { close(); continue; }
      if (open && open.clip !== clip) close();
      (open ??= { clip, words: [] }).words.push(w);
    }
    close();
  }
  return out;
}

// The same words, as the transcript of each asset in asset time (what ASR would have given the Archivist).
export function wordsOfCues(cues: CaptionCue[], flag: (words: { text: string; start: number; end: number }[]) => Word[]): Map<string, Word[]> {
  const byAsset = new Map<string, { text: string; start: number; end: number }[]>();
  for (const q of cues) {
    const list = byAsset.get(q.assetId) ?? [];
    list.push(...spreadWords(q.text, q.srcStart, q.srcEnd));
    byAsset.set(q.assetId, list);
  }
  return new Map([...byAsset].map(([id, list]) => {
    const seen = new Set<string>();   // the same stretch of an asset used twice on the track is transcribed once
    const unique = list.sort((a, b) => a.start - b.start).filter((w) => { const k = `${w.start}|${w.end}|${w.text}`; return !seen.has(k) && !!seen.add(k); });
    return [id, flag(unique)];
  }));
}
