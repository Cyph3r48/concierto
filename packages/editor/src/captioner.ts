// Captioner: words inside the cut -> caption cues in source time. The LLM groups and picks emphasis,
// code enforces maxWords and never lets a cue span a cut.
import { describeTickets, srcToTl } from './timeline.ts';
import { log } from './state.ts';
import type { Agent, CaptionCue, EDL, Word } from './types.ts';

const schema = {
  title: 'captions', type: 'object', required: ['cues'],
  properties: {
    cues: {
      type: 'array',
      items: {
        type: 'object', required: ['from', 'to', 'emphasis'],
        properties: {
          from: { type: 'integer', description: 'Index of the first word.' },
          to: { type: 'integer', description: 'Index of the last word, inclusive.' },
          emphasis: { type: 'array', items: { type: 'integer' }, description: 'Indices of words to stress.' },
        },
      },
    },
  },
};

interface CutWord extends Word { clip: number }

export function wordsInCut(edl: EDL, words: Word[]): CutWord[] {
  const out: CutWord[] = [];
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    const clip = edl.clips.findIndex((c) => mid >= c.srcIn && mid < c.srcOut);
    if (clip >= 0 && srcToTl(edl, mid) !== undefined) out.push({ ...w, clip });
  }
  return out;
}

export function buildCues(words: CutWord[], model: { from: number; to: number; emphasis: number[] }[], maxWords: number): CaptionCue[] {
  const n = words.length;
  const ranges: [number, number][] = [];
  let next = 0;
  for (const c of [...model].sort((a, b) => a.from - b.from)) {
    const from = Math.max(c.from, next);
    const to = Math.min(c.to, n - 1);
    if (!Number.isInteger(from) || !Number.isInteger(to) || to < from) continue;
    if (from > next) ranges.push([next, from - 1]);   // words the model skipped still get captions
    ranges.push([from, to]);
    next = to + 1;
  }
  if (next < n) ranges.push([next, n - 1]);
  const emph = new Set(model.flatMap((c) => c.emphasis));
  const cues: CaptionCue[] = [];
  for (const [a, b] of ranges) {
    let start = a;
    for (let i = a; i <= b; i++) {
      const last = i === b || i + 1 - start >= maxWords || words[i + 1].clip !== words[i].clip;
      if (!last) continue;
      const slice = words.slice(start, i + 1);
      cues.push({
        srcStart: slice[0].start, srcEnd: slice.at(-1)!.end,
        text: slice.map((w) => w.text).join(' '),
        emphasis: slice.filter((_, k) => emph.has(start + k)).map((w) => w.text.replace(/[^\p{L}\p{N}']/gu, '')).filter(Boolean),
      });
      start = i + 1;
    }
  }
  return cues;
}

export const captioner: Agent = {
  async run(s, llm, tickets) {
    const edl = s.edls.at(-1)!;
    const maxWords = s.stylePack.captions.maxWords;
    const words = wordsInCut(edl, s.media!.words);
    const raw = await llm({
      model: 'claude-haiku-5-5',
      system: 'You are the Captioner of a video studio. Group the numbered words into short on-screen caption cues in reading order, and pick the few words that carry the meaning to stress.',
      prompt: `Each cue holds at most ${maxWords} words and ends at a natural phrase break. Stress at most 1-2 words per cue. Banned style: ${s.stylePack.banned.join('; ')}.\n\nWords:\n${words.map((w, i) => `${i}:${w.text}`).join(' ')}${tickets.length ? `\n\nRework tickets you must address:\n${describeTickets(edl, s.stylePack.rubric, tickets)}` : ''}`,
      schema,
    }) as { cues: { from: number; to: number; emphasis: number[] }[] };
    const captions = buildCues(words, raw.cues, maxWords);
    log(s, 'captioner', `Captioner wrote ${captions.length} cues for ${words.length} words (max ${maxWords} per cue).`);
    return { captions };
  },
};
