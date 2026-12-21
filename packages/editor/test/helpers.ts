import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeBundle } from '../../bundle/src/index.ts';
import type { Track, WriteAsset } from '../../bundle/src/index.ts';
import { run } from '../src/proc.ts';
import { newState } from '../src/state.ts';
import type { MediaIndex, ProjectState, StylePack } from '../src/types.ts';

// Every test dir is removed when the test process exits; 2,000 leftovers once filled /tmp.
const made: string[] = [];
process.on('exit', () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
export const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'atelier-')); made.push(d); return d; };

export const testPack: StylePack = {
  name: 'test', version: '1',
  pacing: { maxPause: 0.6, targetLength: [5, 60], hookMax: 5 },
  captions: { font: 'DejaVu Sans', size: 64, color: '#FFFFFF', emphasisColor: '#FFCC00', maxWords: 4, position: 'bottom' },
  audio: { lufs: -16 },
  rubric: [
    { id: 'hook', text: 'hook lands in the first 5 s', owner: 'storyEditor' },
    { id: 'pause', text: 'no pause over 0.6 s', owner: 'cutter' },
    { id: 'cap-len', text: 'no more than 4 words on screen', owner: 'captioner' },
  ],
  banned: ['bouncy captions'],
};

// 20 s 1280x720 test pattern with a 440 Hz tone that is silent over 5-6.5 s and 12-14 s.
export async function syntheticClip(dir: string): Promise<string> {
  const out = join(dir, 'synthetic.mp4');
  await run('ffmpeg', ['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25:duration=20',
    '-f', 'lavfi', '-i', "sine=frequency=440:sample_rate=48000:duration=20,volume=enable='between(t,5,6.5)+between(t,12,14)':volume=0",
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out]);
  return out;
}

export function syntheticMedia(): MediaIndex {
  const words = Array.from({ length: 30 }, (_, i) => ({ text: `word${i}`, start: i * 0.6, end: i * 0.6 + 0.4, filler: false }));
  return { reel: [{ assetId: 'a1', offset: 0, duration: 20 }], duration: 20, fps: 25, width: 1280, height: 720, words, silences: [{ start: 5, end: 6.5 }, { start: 12, end: 14 }], sceneCuts: [] };
}

export function baseState(dir: string, source: string): ProjectState {
  return newState(join(dir, 'project'), [{ id: 'a1', path: source, duration: 20, hasAudio: true }], 'test brief', testPack);
}

// A short test-pattern clip. `silent` is a range of the tone that is muted; `audio: false` leaves the audio stream out.
export async function shortClip(dir: string, name: string, o: { seconds: number; size: string; audio?: boolean; silent?: [number, number] }): Promise<string> {
  const out = join(dir, name);
  const tone = `sine=frequency=440:sample_rate=48000:duration=${o.seconds}` + (o.silent ? `,volume=enable='between(t,${o.silent[0]},${o.silent[1]})':volume=0` : '');
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${o.size}:rate=25:duration=${o.seconds}`,
    ...(o.audio === false ? [] : ['-f', 'lavfi', '-i', tone]), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', ...(o.audio === false ? [] : ['-c:a', 'aac', '-shortest']), out]);
  return out;
}

// A Studio-shaped bundle made from real clips: two 3 s video assets trimmed to 0.2-2.8 s (a 5.2 s timeline), the clips'
// own audio as the "voice" track, a music bed tiled over the timeline, and a render. `extra` adds the tracks the
// editor cannot edit.
export interface BundleOptions { extra?: 'overlay' | 'converted-voice' | 'sfx'; music?: boolean; render?: boolean; captions?: boolean }
export async function realBundle(dir: string, o: BundleOptions = {}): Promise<string> {
  const src = join(dir, 'bundle-src');
  mkdirSync(src, { recursive: true });
  const c1 = await shortClip(src, 'c1.mp4', { seconds: 3, size: '640x360' });
  const c2 = await shortClip(src, 'c2.mp4', { seconds: 3, size: '640x360' });
  const wav = async (name: string, hz: number, seconds: number) => {
    const f = join(src, name);
    await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=48000:duration=${seconds}`, '-c:a', 'pcm_s16le', f]);
    return f;
  };
  const clip = (id: string, assetId: string, at: number) => ({ id, assetId, srcIn: 200_000, srcOut: 2_800_000, at });
  const timeline = 5_200_000;
  const assets: WriteAsset[] = [
    { id: 'c1', source: c1, kind: 'video', duration: 3_000_000, hasAudio: true },
    { id: 'c2', source: c2, kind: 'video', duration: 3_000_000, hasAudio: true },
  ];
  const tracks: Track[] = [
    { id: 'video', kind: 'video', items: [clip('v-c1', 'c1', 0), clip('v-c2', 'c2', 2_600_000)] },
    { id: 'voice', kind: 'audio', items: [{ ...clip('a-c1', 'c1', 0), fadeIn: 12_000, fadeOut: 12_000 }, { ...clip('a-c2', 'c2', 2_600_000), fadeIn: 12_000, fadeOut: 12_000 }] },
  ];
  if (o.music !== false) {
    assets.push({ id: 'music', source: await wav('music.wav', 880, 4), kind: 'audio', duration: 4_000_000 });
    tracks.push({ id: 'music', kind: 'audio', items: [
      { id: 'm-1', assetId: 'music', srcIn: 0, srcOut: 4_000_000, at: 0, gainDb: -8.5, fadeIn: 600_000 },
      { id: 'm-2', assetId: 'music', srcIn: 0, srcOut: 1_200_000, at: 4_000_000, gainDb: -8.5, fadeOut: 1_000_000 },
    ] });
  }
  if (o.extra === 'overlay') tracks.push({ id: 'overlay', kind: 'video', items: [{ id: 'o-1', assetId: 'c1', srcIn: 0, srcOut: 1_000_000, at: 500_000 }] });
  if (o.extra === 'converted-voice') {
    assets.push({ id: 'voice-converted', source: await wav('conv.wav', 300, 6), kind: 'audio', duration: 6_000_000 });
    tracks.push({ id: 'voice', kind: 'audio', items: [{ id: 'a-voice', assetId: 'voice-converted', srcIn: 0, srcOut: timeline, at: 0 }] });
    tracks.splice(1, 1);   // the clips' own audio is replaced by the converted voice
  }
  if (o.extra === 'sfx') {
    assets.push({ id: 'sfx', source: await wav('sfx.wav', 1500, 1), kind: 'audio', duration: 1_000_000 });
    tracks.push({ id: 'sfx', kind: 'audio', items: [{ id: 's-1', assetId: 'sfx', srcIn: 0, srcOut: 500_000, at: 2_000_000, gainDb: -3 }] });
  }
  const cues = o.captions === false ? [] : [
    { start: 100_000, end: 1_000_000, text: 'one two three', style: 'main' },
    { start: 1_000_000, end: 2_400_000, text: 'four five', style: 'main' },
    { start: 2_700_000, end: 3_800_000, text: 'six seven eight', style: 'main' },
    { start: 3_800_000, end: 5_100_000, text: 'nine ten', style: 'main' },
  ];
  const stamp = (us: number) => { const ms = Math.round(us / 1000); const p = (n: number, w: number) => String(n).padStart(w, '0'); return `${p(Math.floor(ms / 3_600_000), 2)}:${p(Math.floor(ms / 60_000) % 60, 2)}:${p(Math.floor(ms / 1000) % 60, 2)},${p(ms % 1000, 3)}`; };
  const written = writeBundle(join(dir, 'bundle'), {
    projectId: 'fixture-campaign', revision: 1, producedBy: 'studio', canvas: { width: 1080, height: 1920 }, frameRate: { num: 30, den: 1 },
    assets, tracks,
    captions: { cues, styles: { main: { preset: 'tiktok-native' } }, srtText: cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n') },
    render: { source: await shortClip(src, 'render.mp4', { seconds: 5.2, size: '1080x1920' }), duration: timeline, loudnessLufs: -14 },
    unsupported: ['music: ducked under the voice by sidechain compression in the render; the item gain does not include the ducking'],
  });
  if (!written.ok) throw new Error(`fixture bundle is invalid: ${JSON.stringify(written.errors)}`);
  return written.dir;
}

// A clip with a flat grey picture and a white bar `bar.w` wide at column `bar.x`: where a crop landed shows in which columns are white.
// With `bar.sway` the bar rocks 20 px either way, like a speaker's head, so the clip has motion at that place and nowhere else.
export async function barClip(dir: string, name: string, o: { size: string; bar: { x: number; w: number; sway?: boolean }; seconds?: number }): Promise<string> {
  const out = join(dir, name);
  const [w, h] = o.size.split('x').map(Number);
  const d = o.seconds ?? 2;
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x303030:s=${w}x${h}:r=25:d=${d}`, '-f', 'lavfi', '-i', `color=c=white:s=${o.bar.w}x${h}:r=25:d=${d}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${d}`,
    '-filter_complex', `[0][1]overlay=x='${o.bar.x}${o.bar.sway ? '+20*sin(t*5)' : ''}':y=0,format=yuv420p[v]`, '-map', '[v]', '-map', '2:a',
    '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-shortest', out]);
  return out;
}

// The brightness (0-255) of each column in the middle row of a video's first frame.
export async function middleRow(path: string, at = 0.5): Promise<number[]> {
  const raw = join(tmp(), 'row.gray');
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(at), '-i', path, '-frames:v', '1', '-vf', 'format=gray,crop=iw:1:0:ih/2', '-f', 'rawvideo', raw]);
  return [...readFileSync(raw)];
}
