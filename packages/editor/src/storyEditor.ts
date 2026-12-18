// Story Editor: brief + word-timed transcript -> paper edit (hook and ordered beats in source time).
import { describeTickets } from './timeline.ts';
import { log } from './state.ts';
import type { Agent, PaperEdit, Word } from './types.ts';

const schema = {
  title: 'paper_edit', type: 'object', required: ['hook', 'beats'],
  properties: {
    hook: { type: 'string', description: 'The opening line the video leads with.' },
    beats: {
      type: 'array',
      items: {
        type: 'object', required: ['label', 'srcIn', 'srcOut', 'why'],
        properties: { label: { type: 'string' }, srcIn: { type: 'number' }, srcOut: { type: 'number' }, why: { type: 'string' } },
      },
    },
  },
};

// Group words into utterances so the prompt stays readable. A new line starts at a pause or sentence end.
export function utterances(words: { text: string; start: number; end: number }[], gap = 0.6) {
  const out: { start: number; end: number; text: string }[] = [];
  for (const w of words) {
    const last = out.at(-1);
    if (last && w.start - last.end < gap && !/[.?!]$/.test(last.text)) { last.end = w.end; last.text += ` ${w.text}`; }
    else out.push({ start: w.start, end: w.end, text: w.text });
  }
  return out;
}

const nearest = (xs: number[], t: number) => xs.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), xs[0]);

export function postProcess(pe: PaperEdit, words: Word[], duration: number): PaperEdit {
  const starts = words.map((w) => w.start);
  const ends = words.map((w) => w.end);
  const clamp = (t: number) => Math.max(0, Math.min(duration, t));
  const beats = pe.beats
    .map((b) => ({ ...b, srcIn: clamp(b.srcIn), srcOut: clamp(b.srcOut) }))
    .filter((b) => b.srcOut > b.srcIn)
    .map((b) => ({ ...b, srcIn: starts.length ? nearest(starts, b.srcIn) : b.srcIn, srcOut: ends.length ? nearest(ends, b.srcOut) : b.srcOut }))
    .filter((b) => b.srcOut > b.srcIn);
  if (!beats.length) throw new Error('Story Editor produced no usable beats');
  return { hook: pe.hook, beats };
}

export const storyEditor: Agent = {
  async run(s, llm, tickets) {
    const media = s.media!;
    const transcript = utterances(media.words).map((u) => `[${u.start.toFixed(2)}-${u.end.toFixed(2)}] ${u.text}`).join('\n');
    const rework = tickets.length ? `\n\nRework tickets you must address:\n${describeTickets(s.edls.at(-1), s.stylePack.rubric, tickets, media.reel)}\n\nPrevious paper edit:\n${JSON.stringify(s.paperEdit)}` : '';
    const raw = await llm({
      model: 'claude-opus-5-5',
      system: 'You are the Story Editor of a video studio. You find the narrative in a talking-head recording: the hook, the beats, the best takes. You output a paper edit: ordered beats, each a source-time range. Cut tangents, repeated takes and filler. Beat edges should fall on sentence boundaries.',
      prompt: `Brief: ${s.brief}\nSource duration: ${media.duration.toFixed(1)} s. Target length: ${s.stylePack.pacing.targetLength.join('-')} s. The hook must land within ${s.stylePack.pacing.hookMax} s.\nRubric the Critic will grade:\n${s.stylePack.rubric.map((r) => `- ${r.id}: ${r.text}`).join('\n')}\nBanned: ${s.stylePack.banned.join('; ')}\n\nTranscript (source seconds):\n${transcript}${rework}`,
      schema,
    }) as PaperEdit;
    const paperEdit = postProcess(raw, media.words, media.duration);
    const total = paperEdit.beats.reduce((n, b) => n + b.srcOut - b.srcIn, 0);
    log(s, 'storyEditor', `Story Editor planned ${paperEdit.beats.length} beats, ${total.toFixed(0)} s of ${media.duration.toFixed(0)} s. Hook: "${paperEdit.hook}"`);
    return { paperEdit };
  },
};
