// EDL + captions -> one ffmpeg command. Also frame sampling and loudness measurement for the Critic.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { run, probeDuration } from './proc.ts';
import { fitFilter, frameOf } from './frame.ts';
import { fitLayer } from './layers.ts';
import { mapCues, tlDuration, toAss } from './timeline.ts';
import type { ProjectState, Render } from './types.ts';

export interface Frame { t: number; path: string }
export interface Loudness { lufs: number; truePeak: number }

// The seam the director and Critic use, so tests can stub ffmpeg.
export interface RenderTools {
  render(s: ProjectState, kind: Render['kind'], onProgress?: (p: number) => void): Promise<Render>;   // p is 0..1
  sampleFrames(r: Render, n: number): Promise<Frame[]>;
  loudness(r: Render): Promise<Loudness>;
}

const PROXY_SHORT_SIDE = 540;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

// The output frame (src/frame.ts). A proxy is the same shape with its short side at 540: 960x540 for a landscape cut,
// 540x960 for a vertical one, so the Critic can still read the captions.
export function outputSize(s: Pick<ProjectState, 'stylePack' | 'media' | 'output'>, kind: Render['kind']) {
  const frame = frameOf(s);
  if (kind === 'final') return frame;
  const k = PROXY_SHORT_SIDE / Math.min(frame.width, frame.height);
  return { width: even(frame.width * k), height: even(frame.height * k) };
}

export function buildArgs(s: ProjectState, kind: Render['kind'], out: string, assFile: string): string[] {
  const media = s.media;
  const edl = s.edls.at(-1);
  if (!media || !edl) throw new Error('render needs a media index and an EDL');
  const { width, height } = outputSize(s, kind);
  const fps = s.output ? `${s.output.frameRate.num}/${s.output.frameRate.den}` : `${media.fps}`;
  // One input per asset the cut uses. Every clip is brought to the output frame and to 48 kHz stereo before the concat.
  const used = s.assets.filter((a) => edl.clips.some((c) => c.assetId === a.id));
  const parts: string[] = [];
  edl.clips.forEach((c, i) => {
    const k = used.findIndex((a) => a.id === c.assetId);
    parts.push(`[${k}:v]trim=start=${c.srcIn}:end=${c.srcOut},setpts=PTS-STARTPTS,${fitFilter({ width, height }, !!s.stylePack.frame, c.focusX)},fps=${fps}[v${i}]`);
    parts.push(used[k].hasAudio
      ? `[${k}:a]atrim=start=${c.srcIn}:end=${c.srcOut},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=end=${c.srcOut - c.srcIn},asetpts=PTS-STARTPTS[a${i}]`);
  });
  const ins = edl.clips.map((_, i) => `[v${i}][a${i}]`).join('');
  parts.push(`${ins}concat=n=${edl.clips.length}:v=1:a=1[vc][ac]`);
  parts.push(`[vc]subtitles=${basename(assFile)}[vo]`);
  // Passed-through audio goes in after the voice and before the loudness pass, so the target covers the whole mix.
  const layerInputs: string[] = [];
  const mixed: string[] = [];
  for (const layer of s.layers) {
    for (const it of fitLayer(layer, tlDuration(edl), s.origin?.timeline ?? tlDuration(edl)).items) {
      const path = layer.assets.find((a) => a.id === it.assetId)!.path;
      if (!layerInputs.includes(path)) layerInputs.push(path);
      const k = used.length + layerInputs.indexOf(path);
      const ms = Math.round(it.at * 1000);
      const len = it.srcOut - it.srcIn;
      parts.push(`[${k}:a]atrim=start=${it.srcIn}:end=${it.srcOut},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=${it.gainDb}dB`
        + (it.fadeIn > 0 ? `,afade=t=in:st=0:d=${it.fadeIn}` : '') + (it.fadeOut > 0 ? `,afade=t=out:st=${len - it.fadeOut}:d=${it.fadeOut}` : '')
        + `,adelay=${ms}|${ms}[l${mixed.length}]`);
      mixed.push(`[l${mixed.length}]`);
    }
  }
  if (mixed.length) parts.push(`[ac]${mixed.join('')}amix=inputs=${mixed.length + 1}:normalize=0:duration=first[am]`);
  parts.push(`[${mixed.length ? 'am' : 'ac'}]loudnorm=I=${s.stylePack.audio.lufs}:TP=-1.5:LRA=11[ao]`);
  const encode = kind === 'proxy'
    ? ['-c:v', 'libx264', '-preset', 'fast', '-crf', '28']
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
  return ['-y', '-v', 'error', ...[...used.map((a) => a.path), ...layerInputs].flatMap((p) => ['-i', p]), '-filter_complex', parts.join(';'), '-map', '[vo]', '-map', '[ao]',
    ...encode, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
    // loudnorm ends its audio about 100 ms after the picture; the render is as long as the cut.
    '-t', String(tlDuration(edl)), '-movflags', '+faststart', out];
}

// ffmpeg's `-progress pipe:1` prints key=value lines; out_time_us is the output position so far.
export function progressParser(expected: number, onProgress: (p: number) => void): (chunk: string) => void {
  let pending = '';
  return (chunk) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      const m = line.match(/^out_time_us=(\d+)$/);
      if (m && expected > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / expected));
    }
  };
}

async function render(s: ProjectState, kind: Render['kind'], onProgress?: (p: number) => void): Promise<Render> {
  const edl = s.edls.at(-1);
  if (!s.media || !edl) throw new Error('render needs a media index and an EDL');
  const id = `r${s.renders.length + 1}`;
  const dir = join(s.dir, 'renders');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${kind}-${id}.mp4`);
  const assFile = join(dir, `${kind}-${id}.ass`);
  writeFileSync(assFile, toAss(mapCues(edl, s.captions ?? []), s.stylePack.captions, outputSize(s, kind)));
  const args = buildArgs(s, kind, path, assFile);
  if (!onProgress) await run('ffmpeg', args, { cwd: dir });
  else {
    await run('ffmpeg', ['-progress', 'pipe:1', '-nostats', ...args], { cwd: dir, onStdout: progressParser(tlDuration(edl), onProgress) });
    onProgress(1);
  }
  return { id, kind, edlVersion: edl.version, path };
}

async function sampleFrames(r: Render, n: number): Promise<Frame[]> {
  const dur = await probeDuration(r.path);
  const dir = join(dirname(r.path), `frames-${r.id}`);
  mkdirSync(dir, { recursive: true });
  const frames: Frame[] = [];
  for (let i = 0; i < n; i++) {
    const t = (dur * (i + 0.5)) / n;
    const path = join(dir, `f${String(i).padStart(2, '0')}.jpg`);
    await run('ffmpeg', ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', r.path, '-frames:v', '1', '-q:v', '4', path]);
    frames.push({ t, path });
  }
  return frames;
}

async function loudness(r: Render): Promise<Loudness> {
  const { stderr } = await run('ffmpeg', ['-nostats', '-v', 'info', '-i', r.path, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const lufs = summary.match(/I:\s+(-?[\d.]+|-inf) LUFS/)?.[1];
  const peak = summary.match(/Peak:\s+(-?[\d.]+|-inf) dBFS/)?.[1];
  if (lufs === undefined || peak === undefined) throw new Error('could not parse ebur128 output');
  return { lufs: Number(lufs), truePeak: Number(peak) };
}

export const liveRender: RenderTools = { render, sampleFrames, loudness };
