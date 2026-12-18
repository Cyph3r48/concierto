// Deterministic ingest: ffprobe metadata, ASR words, silences, scene cuts, filler flags. No LLM.
import { fileURLToPath } from 'node:url';
import { run } from './proc.ts';
import { log } from './state.ts';
import type { Agent, MediaIndex, Word } from './types.ts';

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'hmm', 'like']);
const FILLER_PAIRS = [['you', 'know'], ['i', 'mean'], ['sort', 'of'], ['kind', 'of']];
const clean = (w: string) => w.toLowerCase().replace(/[^\p{L}']/gu, '');

export function flagFillers(words: { text: string; start: number; end: number }[]): Word[] {
  const out = words.map((w) => ({ ...w, filler: FILLERS.has(clean(w.text)) }));
  for (let i = 0; i + 1 < out.length; i++) {
    if (FILLER_PAIRS.some(([a, b]) => clean(out[i].text) === a && clean(out[i + 1].text) === b)) {
      out[i].filler = out[i + 1].filler = true;
    }
  }
  return out;
}

export async function probe(source: string) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height,r_frame_rate:format=duration', '-of', 'json', source]);
  const j = JSON.parse(stdout);
  const [n, d] = String(j.streams[0].r_frame_rate).split('/').map(Number);
  return { duration: Number(j.format.duration), fps: n / (d || 1), width: j.streams[0].width as number, height: j.streams[0].height as number };
}

export async function detectSilences(source: string, noiseDb = -35, minDur = 0.4): Promise<MediaIndex['silences']> {
  const { stderr } = await run('ffmpeg', ['-nostats', '-i', source, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minDur}`, '-f', 'null', '-']);
  const out: MediaIndex['silences'] = [];
  let start: number | undefined;
  for (const line of stderr.split('\n')) {
    const a = line.match(/silence_start: (-?[\d.]+)/);
    if (a) start = Math.max(0, Number(a[1]));
    const b = line.match(/silence_end: (-?[\d.]+)/);
    if (b && start !== undefined) { out.push({ start, end: Number(b[1]) }); start = undefined; }
  }
  return out;
}

export async function detectScenes(source: string, threshold = 0.3): Promise<number[]> {
  const { stderr } = await run('ffmpeg', ['-nostats', '-i', source, '-an', '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-']);
  return [...stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
}

export async function transcribe(source: string): Promise<Word[]> {
  const script = fileURLToPath(new URL('../scripts/transcribe.py', import.meta.url));
  const { stdout } = await run('uv', ['run', '--with', 'faster-whisper', '--with', 'av<16', 'python', script, source]);
  return flagFillers(JSON.parse(stdout));
}

export const archivist: Agent = {
  async run(s) {
    const [meta, silences, sceneCuts, words] = await Promise.all([
      probe(s.source), detectSilences(s.source), detectScenes(s.source), transcribe(s.source),
    ]);
    const media: MediaIndex = { source: s.source, ...meta, words, silences, sceneCuts };
    const dead = silences.reduce((n, x) => n + x.end - x.start, 0);
    log(s, 'archivist', `Indexed ${meta.duration.toFixed(0)} s of video: ${words.length} words (${words.filter((w) => w.filler).length} filler), ${silences.length} silences totalling ${dead.toFixed(0)} s, ${sceneCuts.length} scene cuts.`);
    return { media };
  },
};
