// Plays a realistic editing job through the REAL director, with a scripted LLM and stubbed Archivist and renders.
// The events are whatever the director derives, never a hand-written sequence, so the stream stays honest.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultAgents, direct } from './director.ts';
import type { Registry } from './director.ts';
import type { RenderTools } from './render.ts';
import { PROJECT_NAME, loadState, log, newState } from './state.ts';
import { utterances } from './storyEditor.ts';
import { buildReel } from './reel.ts';
import type { LLM, MediaIndex, PaperEdit, ProjectState, StylePack, Word } from './types.ts';

export const SYNTHETIC_SOURCE = '/synthetic/source.mp4';
const SYNTHETIC_ASSET = 'a1';
const SOURCE_SECONDS = 300;

export interface SimOptions { name: string; speed: number; seed: number; minutes: number; fresh: boolean; escalate: boolean; root?: string }

function rng(seed: number) {   // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SUBJECTS = ['we', 'our team', 'the customers', 'I', 'nobody', 'the first users'];
const VERBS = ['rebuilt', 'measured', 'shipped', 'ignored', 'simplified', 'tested', 'rewrote', 'dropped'];
const OBJECTS = ['the onboarding flow', 'every signup screen', 'the first five minutes', 'a tiny checklist', 'our pricing page', 'the welcome email', 'the whole dashboard'];
const TAILS = ['before launch', 'last spring', 'without asking anyone', 'in two weeks', 'again and again', 'for the first time', ''];
const pick = <T>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)];

function sentence(r: () => number): string[] {
  const k = r();
  const tail = pick(r, TAILS);
  const text = k < 0.5 ? `${pick(r, SUBJECTS)} ${pick(r, VERBS)} ${pick(r, OBJECTS)} ${tail}`
    : k < 0.8 ? `here is what happened when ${pick(r, SUBJECTS)} ${pick(r, VERBS)} ${pick(r, OBJECTS)} ${tail}`
    : `the surprise was that ${pick(r, OBJECTS)} mattered more than ${pick(r, OBJECTS)} ${tail}`;
  return text.split(/\s+/).filter(Boolean);
}

export interface SyntheticSource { media: MediaIndex; sentences: { start: number; end: number }[] }

// A talking-head transcript with believable word timings, filler words, short pauses and the odd long silence.
export function syntheticSource(seed: number, duration = SOURCE_SECONDS): SyntheticSource {
  const r = rng(seed);
  const words: Word[] = [];
  const sentences: SyntheticSource['sentences'] = [];
  let t = 0.5;
  const word = (text: string, filler: boolean) => {
    const len = 0.12 + 0.04 * text.length + 0.08 * r();
    words.push({ text, start: t, end: t + len, filler });
    t += len + 0.03 + 0.09 * r();
  };
  for (;;) {
    const ws = sentence(r);
    ws[ws.length - 1] += '.';
    const start = t;
    for (const [i, w] of ws.entries()) {
      if (i > 0 && r() < 0.07) word(pick(r, ['um', 'uh']), true);
      if (i > 0 && r() < 0.04) t += 0.5 + 0.4 * r();
      word(w, false);
    }
    if (t > duration - 2) break;
    sentences.push({ start, end: words.at(-1)!.end });
    t += r() < 0.12 ? 1.5 + 1.7 * r() : 0.3 + 0.8 * r();
  }
  const silences = words.slice(1).flatMap((w, i) => (w.start - words[i].end >= 0.4 ? [{ start: words[i].end, end: w.start }] : []));
  return { media: { reel: buildReel([{ assetId: SYNTHETIC_ASSET, duration }]), duration, fps: 25, width: 1920, height: 1080, words, silences, sceneCuts: [] }, sentences };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// The scripted fake model: answers each agent's tool call from the transcript it is given, with no network and no key.
// `read` returns the transcript when a call comes in (a real job has none until the Archivist has run); `sentences` are
// the reel-time ranges the beats are made from. `wait(share)` is how long a call takes (the simulator sleeps, a test does not).
export interface Script { read: () => { media: MediaIndex; sentences: { start: number; end: number; newBeat?: boolean }[] }; seed: number; escalate: boolean; wait: (share: number) => Promise<void>; keepAll?: boolean }

export function scriptedLLM({ read, seed, escalate, wait, keepAll }: Script): LLM {
  const content = rng(seed);
  // Scripted critiques. The first raises a cutter and a captioner ticket, the second only the captioner's, the third none.
  // With --escalate the captioner ticket keeps coming back until it escalates on the fourth.
  const script = escalate
    ? [{ score: 58, cutter: true }, { score: 71, cutter: false }, { score: 76, cutter: false }, { score: 79, cutter: false }]
    : [{ score: 58, cutter: true }, { score: 71, cutter: false }, { score: 84, cutter: false }];
  const lastRaisesCaptions = escalate;

  let paper: PaperEdit | undefined;
  const calls = { cut: 0, captions: 0, critique: 0 };
  const llm: LLM = async (req) => {
    const { media, sentences } = read();
    const title = (req.schema as { title: string }).title;
    if (title === 'paper_edit') {
      await wait(0.12);
      const beats: PaperEdit['beats'] = [];
      const labels = ['The hook', 'The problem', 'What we tried', 'The turn', 'What changed', 'The result', 'The takeaway'];
      for (let i = 0; i < sentences.length;) {
        let n = 2 + Math.floor(content() * 2);
        const border = sentences.findIndex((x, k) => k > i && k < i + n && x.newBeat);   // a beat does not run across a border (a new asset)
        if (border > 0) n = border - i;
        const group = sentences.slice(i, i + n);
        i += n;
        if (!keepAll && beats.length && content() > 0.36) continue;   // the long simulated job drops some groups; keepAll keeps every one
        beats.push({ label: labels[beats.length % labels.length], srcIn: group[0].start, srcOut: group.at(-1)!.end, why: 'Carries the argument.' });
      }
      paper = { hook: 'We rebuilt onboarding and nobody noticed for a week.', beats };
      return paper;
    }
    if (title === 'edl') {
      const n = ++calls.cut;
      await wait(n === 1 ? 0.15 : 0.065);
      // First cut: one clip per beat. Rework: also lift out each filler word.
      const fillers = media.words.filter((w) => w.filler);
      const clips = paper!.beats.flatMap((b) => {
        if (n === 1) return [{ srcIn: b.srcIn, srcOut: b.srcOut }];
        const out: { srcIn: number; srcOut: number }[] = [];
        let from = b.srcIn;
        for (const f of fillers.filter((f) => f.start >= b.srcIn && f.end <= b.srcOut)) {
          out.push({ srcIn: from, srcOut: f.start - 0.03 });
          from = f.end + 0.03;
        }
        out.push({ srcIn: from, srcOut: b.srcOut });
        return out.filter((c) => c.srcOut - c.srcIn >= 0.3);
      });
      return { reason: n === 1 ? 'One clip per beat, pauses tightened.' : 'Lifted out the filler words.', clips };
    }
    if (title === 'captions') {
      await wait(++calls.captions === 1 ? 0.08 : 0.04);
      const count = [...req.prompt.split('Words:\n')[1].split('\n\n')[0].matchAll(/(?:^| )\d+:/g)].length;
      const cues = [];
      for (let from = 0; from < count;) {
        const to = Math.min(count - 1, from + 2 + Math.floor(content() * 2));
        cues.push({ from, to, emphasis: [from + Math.floor(content() * (to - from + 1))] });
        from = to + 1;
      }
      return { cues };
    }
    await wait(0.05);
    const step = script[calls.critique++];
    const dur = Number(req.prompt.match(/Render length \S+ \(([\d.]+) s\)/)![1]);
    const at = (a: number, b: number) => ({ tlStart: dur * a, tlEnd: dur * b });
    const raised = [
      ...(step.cutter ? [{ rubricRef: 'no-long-pause', ...at(0.31, 0.35), note: 'A held, silent beat stretches the pause past 0.6 s.' }] : []),
      ...(calls.critique < script.length || lastRaisesCaptions
        ? [{ rubricRef: 'caption-max-words', ...at(0.68, 0.74), note: 'Five words sit on screen at once. Split the cue.' }] : []),
    ];
    return { score: step.score, summary: `Round ${calls.critique}.`, perRubric: [], tickets: raised };
  };
  return llm;
}

export async function simulate(o: SimOptions): Promise<void> {
  if (!PROJECT_NAME.test(o.name)) throw new Error(`invalid project name "${o.name}": use letters, digits, - and _`);
  const dir = resolve(o.root ?? 'project', o.name);
  if (existsSync(dir)) {
    if (!o.fresh) throw new Error(`project "${o.name}" already exists. Pass --fresh to replace it, or choose another --name.`);
    if (loadState(dir)?.assets[0]?.path !== SYNTHETIC_SOURCE) throw new Error(`project "${o.name}" is not a simulated project, so --fresh will not delete it.`);
    rmSync(dir, { recursive: true });
  }

  const timing = rng(o.seed + 1);
  const { media, sentences } = syntheticSource(o.seed);
  const totalMs = o.minutes * 60_000;
  // Wall time for a share of the whole job, jittered, and divided by --speed.
  const span = (share: number) => (totalMs * share * (0.8 + 0.4 * timing())) / o.speed;
  const wait = (share: number) => sleep(span(share));

  const stylePack: StylePack = JSON.parse(readFileSync(fileURLToPath(new URL('../stylepacks/cinematic-founder.json', import.meta.url)), 'utf8'));
  const s = newState(dir, [{ id: SYNTHETIC_ASSET, path: SYNTHETIC_SOURCE, duration: media.duration, hasAudio: true }], 'Simulated 60 s founder story about rebuilding onboarding', stylePack);

  const tools: RenderTools = {
    async render(st, kind, onProgress) {
      const ms = span(kind === 'final' ? 0.15 : 0.035);
      const steps = Math.min(400, Math.max(4, Math.ceil((ms / 1000) * 4)));
      for (let i = 1; i < steps; i++) { await sleep(ms / steps); onProgress?.(i / steps); }
      await sleep(ms / steps);
      const id = `r${st.renders.length + 1}`;
      return { id, kind, edlVersion: st.edls.at(-1)!.version, path: `${st.dir}/renders/${kind}-${id}.mp4` };
    },
    async sampleFrames() { return []; },
    async loudness() { return { lufs: -14, truePeak: -1.5 }; },
  };

  const real = defaultAgents(tools);
  const agents: Registry = {
    ...real,
    archivist: {
      async run(st) {
        await wait(0.10);
        const filler = media.words.filter((w) => w.filler).length;
        log(st, 'archivist', `Indexed ${media.duration} s of video: ${media.words.length} words (${filler} filler), ${media.silences.length} silences.`);
        return { media };
      },
    },
  };

  const llm = scriptedLLM({ read: () => ({ media, sentences }), seed: o.seed, escalate: o.escalate, wait });

  console.log(`Simulating "${o.name}": about ${o.minutes} min at speed ${o.speed}, seed ${o.seed}. Events go to ${dir}/events.ndjson`);
  await direct(s, { llm, agents, render: tools });
  console.log(`\nDone. Events: ${dir}/events.ndjson`);
}

// The scripted model for a real project: it reads the transcript the Archivist indexed and makes a "sentence" of every
// three words (a new beat starts at each asset), and keeps every one in the cut. For the offline check of an edit job and for `edit --simulate`; nothing it says depends on the footage's look.
export function scriptedFor(s: ProjectState, seed = 1): LLM {
  return scriptedLLM({
    seed, escalate: false, keepAll: true, wait: async () => {},
    read: () => {
      const media = s.media!;
      const sentences = media.reel.flatMap((slot) => {
        const words = media.words.filter((w) => w.start >= slot.offset && w.start < slot.offset + slot.duration);
        return Array.from({ length: Math.ceil(words.length / 3) }, (_, i) => words.slice(i * 3, i * 3 + 3))
          .map((w, i) => ({ start: w[0].start, end: w.at(-1)!.end, newBeat: i === 0 }));
      });
      return { media, sentences };
    },
  });
}
