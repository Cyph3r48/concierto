// Critic: sampled frames + cut transcript + loudness -> score, per-rubric verdicts, tickets routed by the rubric owner.
import type { RenderTools } from './render.ts';
import { cutWords, fmt, tlDuration } from './timeline.ts';
import { log, nextTickets } from './state.ts';
import { utterances } from './storyEditor.ts';
import type { Agent, Review } from './types.ts';

const FRAMES = 8;

const schema = {
  title: 'critique', type: 'object', required: ['score', 'perRubric', 'summary', 'tickets'],
  properties: {
    score: { type: 'number', description: '0-100 overall quality against the brief and rubric.' },
    summary: { type: 'string' },
    perRubric: {
      type: 'array',
      items: { type: 'object', required: ['id', 'pass'], properties: { id: { type: 'string' }, pass: { type: 'boolean' } } },
    },
    tickets: {
      type: 'array',
      description: 'One ticket per violated rubric line and location. Cite only rubric ids from the list.',
      items: {
        type: 'object', required: ['rubricRef', 'tlStart', 'tlEnd', 'note'],
        properties: { rubricRef: { type: 'string' }, tlStart: { type: 'number' }, tlEnd: { type: 'number' }, note: { type: 'string', description: 'What is wrong and what to change.' } },
      },
    },
  },
};

interface Answer {
  score: number; summary: string;
  perRubric: { id: string; pass: boolean }[];
  tickets: { rubricRef: string; tlStart: number; tlEnd: number; note: string }[];
}

export function makeCritic(tools: RenderTools): Agent {
  return {
    async run(s, llm) {
      const render = s.renders.at(-1)!;
      const edl = s.edls.find((e) => e.version === render.edlVersion) ?? s.edls.at(-1)!;
      const [frames, loud] = await Promise.all([tools.sampleFrames(render, FRAMES), tools.loudness(render)]);
      const dur = tlDuration(edl);
      const transcript = utterances(cutWords(edl, s.media!.reel, s.media!.words)).map((u) => `[${fmt(u.start)}-${fmt(u.end)}] ${u.text}`).join('\n');
      const pack = s.stylePack;
      const ans = await llm({
        model: 'claude-opus-5-5',
        system: 'You are the Critic of a video studio. You grade a proxy render against the brief and the Style Pack rubric, and file specific rework tickets. Be strict and concrete. Only file a ticket for a rubric line you can see violated in the frames, transcript or loudness figures. Never invent rubric ids.',
        images: frames.map((f) => ({ path: f.path })),
        prompt: `Brief: ${s.brief}\nRender length ${fmt(dur)} (${dur.toFixed(1)} s). Target ${pack.pacing.targetLength.join('-')} s.\nLoudness: integrated ${loud.lufs.toFixed(1)} LUFS (target ${pack.audio.lufs}), true peak ${loud.truePeak.toFixed(1)} dBFS.\n\nThe ${frames.length} images are frames in order, at timeline times: ${frames.map((f, i) => `image ${i + 1} = ${fmt(f.t)}`).join(', ')}.\n\nRubric:\n${pack.rubric.map((r) => `- ${r.id}: ${r.text}`).join('\n')}\n\nBanned: ${pack.banned.join('; ')}\n\nTranscript of the cut (timeline time):\n${transcript}`,
        schema,
      }) as Answer;

      const owners = new Map(pack.rubric.map((r) => [r.id, r.owner]));
      const raised = [];
      for (const t of ans.tickets) {
        const agent = owners.get(t.rubricRef);
        if (!agent) { log(s, 'critic', `Critic ticket dropped: it cites unknown rubric line "${t.rubricRef}".`); continue; }
        const a = Math.max(0, Math.min(dur, t.tlStart));
        const b = Math.max(a, Math.min(dur, t.tlEnd));
        raised.push({ rubricRef: t.rubricRef, agent, tl: [a, b] as [number, number], note: t.note });
      }
      const perRubric: Review['perRubric'] = {};
      for (const r of pack.rubric) {
        const said = ans.perRubric.find((x) => x.id === r.id)?.pass ?? true;
        perRubric[r.id] = said && !raised.some((t) => t.rubricRef === r.id);
      }
      const review: Review = { renderId: render.id, score: Math.max(0, Math.min(100, ans.score)), perRubric, summary: ans.summary };
      log(s, 'critic', `Critic scored ${review.score}/100 and raised ${raised.length} ticket(s)${raised.length ? `: ${raised.map((t) => `${t.rubricRef} at ${fmt(t.tl[0])}-${fmt(t.tl[1])} for the ${t.agent}`).join('; ')}` : ''}.`);
      return { reviews: [...s.reviews, review], tickets: nextTickets(s.tickets, raised) };
    },
  };
}
