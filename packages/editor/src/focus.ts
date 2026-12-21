// Where the speaker is across a picture that a vertical pack has to crop, found from motion alone.
// A talking head is the thing that moves: the head, the mouth, the shoulders and the hands, in front of a background
// that holds still. So the middle of the picture's motion, column by column, is where the speaker is. It needs only
// ffmpeg (no model, no download, no network) and it runs while the Archivist indexes the footage.
// It is a good guess, not a face detector: two people in one shot, or a camera that shakes, pull it toward the middle,
// and the Critic's "speaker-in-frame" ticket is the net under it.
import { runBytes } from './proc.ts';
import type { FocusPoint, MediaIndex } from './types.ts';

const W = 64;          // columns of the grey picture the motion is read from: each is 1.6% of the width
const H = 36;
const FPS = 4;         // pictures per second; each second is judged from the four steps between them
const SEARCH = 0.78;   // the top rows count; burned-in lower-thirds and captions sit below
const STEP = 10;       // a pixel counts as moving when it changes by this much (of 255): compression noise stays under it
const MIN_MOTION = 200;   // total change a second needs before it says anything; less is a held picture or a title card

// One point per second of motion: the weighted median column of the change between pictures, 0..1 across the width.
// `frames` is `W`x`H` grey pictures back to back, `FPS` per second. A second with too little motion gets no point.
export function focusPoints(frames: Uint8Array): FocusPoint[] {
  const size = W * H;
  const count = Math.floor(frames.length / size);
  const rows = Math.floor(H * SEARCH);
  const out: FocusPoint[] = [];
  for (let sec = 0; sec * FPS < count; sec++) {
    const column = new Float64Array(W);
    let motion = 0;
    for (let i = Math.max(1, sec * FPS); i < Math.min(count, (sec + 1) * FPS); i++) {
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < W; x++) {
          const d = Math.abs(frames[i * size + y * W + x] - frames[(i - 1) * size + y * W + x]);
          if (d >= STEP) { column[x] += d; motion += d; }
        }
      }
    }
    if (motion < MIN_MOTION) continue;
    let seen = 0;
    let x = 0;
    for (; x < W - 1; x++) { seen += column[x]; if (seen >= motion / 2) break; }
    out.push({ t: sec + 0.5, x: Math.round(((x + 0.5) / W) * 1000) / 1000 });
  }
  return out;
}

// Points in asset time. One decode of the whole file, at 4 small pictures a second.
export async function detectFocus(source: string): Promise<FocusPoint[]> {
  const frames = await runBytes('ffmpeg', ['-v', 'error', '-i', source, '-an', '-vf', `fps=${FPS},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', '-']);
  return focusPoints(frames);
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

// The focus for reel time a..b: the median of the seconds the range touches. When it touches none (a still speaker, a
// short clip between two points), the nearest second in the same scene, so the crop does not jump to the middle and
// back. undefined when the scene has no point at all.
export function focusOf(media: Pick<MediaIndex, 'focus' | 'sceneCuts'>, a: number, b: number): number | undefined {
  const points = media.focus ?? [];
  const inside = points.filter((p) => p.t + 0.5 > a && p.t - 0.5 < b);
  if (inside.length) return Math.round(median(inside.map((p) => p.x)) * 1000) / 1000;
  const mid = (a + b) / 2;
  const start = media.sceneCuts.filter((t) => t <= mid).at(-1) ?? -Infinity;
  const end = media.sceneCuts.find((t) => t > mid) ?? Infinity;
  const near = points.filter((p) => p.t >= start && p.t < end).sort((p, q) => Math.abs(p.t - mid) - Math.abs(q.t - mid))[0];
  return near?.x;
}
