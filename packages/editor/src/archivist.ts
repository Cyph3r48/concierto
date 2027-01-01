// Deterministic ingest: ffprobe metadata, ASR words, silences, scene cuts, filler flags. No LLM.
import { fileURLToPath } from 'node:url';
import { detectFocus } from './focus.ts';
import { run } from './proc.ts';
import { joinPieces, WHISPER_DEPS } from './speech.ts';
import { buildReel, reelDuration } from './reel.ts';
import { log } from './state.ts';
import type { Agent, Asset, FocusPoint, Frame, MediaIndex, Word } from './types.ts';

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
  const { stdout } = await run('uv', ['run', ...WHISPER_DEPS, 'python', script, source]);
  return flagFillers(joinPieces(JSON.parse(stdout)));
}

// Describe one local file as an asset (the standalone CLI path; a bundle declares its assets itself).
export async function assetFromFile(id: string, path: string): Promise<Asset> {
  const { duration } = await probe(path);
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', path]);
  return { id, path, duration, hasAudio: stdout.trim() !== '' };
}

// The calls that look at a file. Tests swap them; the live ones are the functions above.
export interface Indexers {
  probe: typeof probe; detectSilences: typeof detectSilences; detectScenes: typeof detectScenes; transcribe: typeof transcribe;
  detectFocus?: typeof detectFocus;   // a tool set without it never looks for the speaker
}
const live: Indexers = { probe, detectSilences, detectScenes, transcribe, detectFocus };

// Index every asset, then shift each asset's words, silences and scene cuts onto the reel.
// With a `frame` (the pack's), an asset wider than it is also searched for the speaker, since it will be cropped.
export async function indexAssets(assets: Asset[], tools: Indexers = live, frame?: Frame): Promise<MediaIndex> {
  if (!assets.length) throw new Error('nothing to index: the project has no assets');
  const metas = await Promise.all(assets.map((a) => tools.probe(a.path)));
  const reel = buildReel(assets.map((a, i) => ({ assetId: a.id, duration: metas[i].duration })));
  const words: Word[] = [];
  const silences: MediaIndex['silences'] = [];
  const sceneCuts: number[] = [];
  const focus: FocusPoint[] = [];
  let searched = false;
  for (const [i, a] of assets.entries()) {
    const at = reel[i].offset;
    // An asset with no audio stream has no silences and nothing to transcribe; asking ffmpeg for them would fail.
    // A transcript that came with the asset (a bundle's captions) replaces ASR.
    const [sil, cuts, w] = await Promise.all([a.hasAudio ? tools.detectSilences(a.path) : [], tools.detectScenes(a.path), a.words ?? (a.hasAudio ? tools.transcribe(a.path) : [])]);
    words.push(...w.map((x) => ({ ...x, start: x.start + at, end: x.end + at })));
    silences.push(...sil.map((x) => ({ start: x.start + at, end: x.end + at })));
    sceneCuts.push(...cuts.map((t) => t + at));
    if (frame && tools.detectFocus && metas[i].width / metas[i].height > frame.width / frame.height) {
      searched = true;
      focus.push(...(await tools.detectFocus(a.path)).map((p) => ({ ...p, t: p.t + at })));
    }
  }
  const { fps, width, height } = metas[0];
  return { reel, duration: reelDuration(reel), fps, width, height, words, silences, sceneCuts, ...(searched ? { focus } : {}) };
}

export const archivist: Agent = {
  async run(s) {
    const media = await indexAssets(s.assets, live, s.stylePack.frame);
    const dead = media.silences.reduce((n, x) => n + x.end - x.start, 0);
    const where = media.focus?.length ? ` The speaker sits ${Math.min(...media.focus.map((p) => p.x)).toFixed(2)}-${Math.max(...media.focus.map((p) => p.x)).toFixed(2)} of the way across the picture (a face in ${media.focus.filter((p) => p.face).length} s, movement in ${media.focus.filter((p) => !p.face).length} s); the crop follows.` : '';
    log(s, 'archivist', `Indexed ${media.duration.toFixed(0)} s of video in ${s.assets.length} asset${s.assets.length === 1 ? '' : 's'}: ${media.words.length} words (${media.words.filter((w) => w.filler).length} filler), ${media.silences.length} silences totalling ${dead.toFixed(0)} s, ${media.sceneCuts.length} scene cuts.${where}`);
    return { media };
  },
};
