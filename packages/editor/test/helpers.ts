import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/proc.ts';
import { newState } from '../src/state.ts';
import type { MediaIndex, ProjectState, StylePack } from '../src/types.ts';

export const tmp = () => mkdtempSync(join(tmpdir(), 'atelier-'));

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
