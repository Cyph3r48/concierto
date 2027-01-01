// Where the speaker is across a picture that a vertical pack has to crop.
// Faces come first (scripts/faces.py: a small detector in this repo, offline, run with the packages speech recognition already needs). With two people in
// the shot, the one whose mouth moves is the speaker. A second with no face in it falls back to motion: a talking head is the thing that
// moves in front of a background that holds still, so the middle of the picture's motion, column by column, is a good guess.
// It runs while the Archivist indexes the footage. The Critic's "speaker-in-frame" ticket is the net under it.
import { fileURLToPath } from 'node:url';
import { run, runBytes } from './proc.ts';
import { WHISPER_DEPS } from './speech.ts';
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

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

export type Face = [x: number, w: number, talk: number];   // as scripts/faces.py prints it
const SMALL = 0.4;     // a face under this share of the widest one in the picture is someone in the background
const TAKEOVER = 1.5;  // another face becomes the speaker when its mouth moves this much more, over three seconds
const round3 = (x: number) => Math.round(x * 1000) / 1000;

// One point per second that shows a face: the middle of the speaker's. `pictures` is `FPS` per second.
export function speakerPoints(pictures: Face[][]): FocusPoint[] {
  // A track is one face followed from picture to picture. It ends when nothing is near its last place for a second.
  const tracks: { at: number; x: number; faces: { i: number; f: Face }[] }[] = [];
  pictures.forEach((faces, i) => {
    const widest = Math.max(...faces.map((f) => f[1]));
    for (const f of faces.filter((f) => f[1] >= widest * SMALL)) {
      const track = tracks.filter((t) => t.at < i && i - t.at <= FPS && Math.abs(t.x - f[0]) < f[1] / 2).sort((p, q) => Math.abs(p.x - f[0]) - Math.abs(q.x - f[0]))[0];
      if (track) { track.faces.push({ i, f }); track.at = i; track.x = f[0]; } else tracks.push({ at: i, x: f[0], faces: [{ i, f }] });
    }
  });
  const out: FocusPoint[] = [];
  let speaker: (typeof tracks)[number] | undefined;
  for (let sec = 0; sec * FPS < pictures.length; sec++) {
    const during = (t: (typeof tracks)[number], from: number, to: number) => t.faces.filter(({ i }) => i >= from * FPS && i < to * FPS);
    const here = tracks.filter((t) => during(t, sec, sec + 1).length);
    if (!here.length) continue;
    const talk = (t: (typeof tracks)[number]) => { const fs = during(t, sec - 1, sec + 2); return fs.reduce((n, { f }) => n + f[2], 0) / fs.length; };
    const size = (t: (typeof tracks)[number]) => Math.max(...during(t, sec, sec + 1).map(({ f }) => f[1]));
    const loudest = here.reduce((p, q) => (talk(q) > talk(p) || (talk(q) === talk(p) && size(q) > size(p)) ? q : p));
    if (!speaker || !here.includes(speaker) || talk(loudest) > talk(speaker) * TAKEOVER) speaker = loudest;
    out.push({ t: sec + 0.5, x: round3(median(during(speaker, sec, sec + 1).map(({ f }) => f[0]))), face: true });
  }
  return out;
}

async function findFaces(source: string): Promise<Face[][]> {
  const script = fileURLToPath(new URL('../scripts/faces.py', import.meta.url));
  const { stdout } = await run('uv', ['run', ...WHISPER_DEPS, 'python', script, source, String(FPS)]);
  return JSON.parse(stdout);
}

// Points in asset time. The motion is read whatever happens, so an edit still works where the face packages are not downloaded.
export async function detectFocus(source: string, faces = findFaces): Promise<FocusPoint[]> {
  const [frames, pictures] = await Promise.all([
    runBytes('ffmpeg', ['-v', 'error', '-i', source, '-an', '-vf', `fps=${FPS},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', '-']),
    faces(source).catch((): Face[][] => []),
  ]);
  const found = speakerPoints(pictures);
  const seen = new Set(found.map((p) => p.t));
  return [...found, ...focusPoints(frames).filter((p) => !seen.has(p.t))].sort((p, q) => p.t - q.t);
}

const JUMP = 0.12;   // a speaker this far across the picture from the last one is someone else, not the same person leaning

// Reel times inside a..b where the speaker changes place and stays there for two seconds: on the camera cut that
// moved them, else on the nearest start of a word.
// A crop has one position, so the clip is cut there and each side gets its own. Only faces count: motion wanders too much.
export function speakerChanges(media: Pick<MediaIndex, 'focus' | 'words' | 'sceneCuts'>, a: number, b: number): number[] {
  const points = (media.focus ?? []).filter((p) => p.face && p.t > a && p.t < b);
  const out: number[] = [];
  let from = points[0]?.x;
  for (let i = 1; i + 1 < points.length; i++) {
    const [p, next] = [points[i], points[i + 1]];
    if (Math.abs(p.x - from) > JUMP && Math.abs(next.x - p.x) <= JUMP) {
      const t = p.t - 0.5;
      const near = (ts: number[]) => ts.filter((x) => Math.abs(x - t) <= 1).sort((x, y) => Math.abs(x - t) - Math.abs(y - t))[0];
      const at = near(media.sceneCuts) ?? near(media.words.map((w) => w.start)) ?? t;
      if (at - (out.at(-1) ?? a) >= 1 && b - at >= 1) { out.push(at); from = p.x; }
    } else if (Math.abs(p.x - from) <= JUMP) from = p.x;
  }
  return out;
}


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
