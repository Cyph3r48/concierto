// The edit, written back as a ugc-bundle/1 folder with producedBy "editor" and the next revision. This is the export
// boundary: seconds become whole microseconds here and nowhere else. The result counts only once the bundle importer
// has validated the folder it wrote.
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { basename } from 'node:path';
import { detectMedia, validateBundle, writeBundle } from '../../bundle/src/index.ts';
import type { Bundle, CaptionCue as BundleCue, Track, TrackItem, WriteAsset } from '../../bundle/src/index.ts';
import { frameOf } from './frame.ts';
import { fitLayer } from './layers.ts';
import { mapCues, tlDuration } from './timeline.ts';
import type { Asset, ProjectState } from './types.ts';
import { placeEndToEnd, secToUs, trimToUs } from './units.ts';

export type ExportResult = { ok: true; bundle: Bundle; dir: string; warnings: string[] } | { ok: false; errors: string[] };

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

function frameRate(s: ProjectState): { num: number; den: number } {
  if (s.output) return s.output.frameRate;
  const num = Math.round(s.media!.fps * 1000);
  return { num: num / gcd(num, 1000), den: 1000 / gcd(num, 1000) };
}

const stamp = (us: number) => {
  const ms = Math.round(us / 1000);
  const p = (n: number, w: number) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3_600_000), 2)}:${p(Math.floor(ms / 60_000) % 60, 2)}:${p(Math.floor(ms / 1000) % 60, 2)},${p(ms % 1000, 3)}`;
};

function kindOf(path: string): WriteAsset['kind'] {
  const head = Buffer.alloc(64);
  const fd = openSync(path, 'r');
  try { readSync(fd, head, 0, 64, 0); } finally { closeSync(fd); }
  return detectMedia(head)?.kind === 'audio' ? 'audio' : 'video';
}

// A result bundle left by an earlier run of the same job (it crashed before saying done): returned as it stands when
// the importer still passes it and the editor made it, so a retry converges instead of failing on "already exists".
export function existingResult(outDir: string): ExportResult | undefined {
  if (!existsSync(outDir)) return undefined;
  const checked = validateBundle(outDir);
  if (!checked.ok) return { ok: false, errors: [`${basename(outDir)} exists and fails the importer: ${checked.errors.map((e) => e.message).join('; ')}`] };
  if (checked.bundle.producedBy !== 'editor') return { ok: false, errors: [`${basename(outDir)} exists and was not written by the editor`] };
  return { ok: true, bundle: checked.bundle, dir: outDir, warnings: checked.warnings.map((w) => `${w.at}: ${w.message}`) };
}

// `measured` is what the final render really is: its length and integrated loudness, measured by the caller.
export function exportResult(s: ProjectState, outDir: string, measured: { duration: number; lufs: number }): ExportResult {
  const edl = s.edls.at(-1);
  const render = s.renders.findLast((r) => r.kind === 'final');
  if (!edl || !render) return { ok: false, errors: ['there is no final render and cut to write out yet'] };
  const unsupported = [...(s.origin?.unsupported ?? [])];

  // Picture and the clips' own audio, from the final EDL.
  const assets = new Map<string, WriteAsset>();
  const byId = new Map<string, Asset>(s.assets.map((a) => [a.id, a]));
  const trims = edl.clips.map((c) => trimToUs(c.srcIn, c.srcOut, secToUs(byId.get(c.assetId)!.duration)));
  const placed = placeEndToEnd(trims);
  const video: TrackItem[] = [];
  const voice: TrackItem[] = [];
  edl.clips.forEach((c, i) => {
    const a = byId.get(c.assetId)!;
    assets.set(a.id, { id: a.id, source: a.path, kind: 'video', duration: secToUs(a.duration), hasAudio: a.hasAudio });
    video.push({ id: `v-${c.id}`, assetId: a.id, ...placed[i] });
    if (a.hasAudio) voice.push({ id: `a-${c.id}`, assetId: a.id, ...placed[i] });
  });
  const tracks: Track[] = [{ id: 'video', kind: 'video', items: video }];
  if (voice.length) tracks.push({ id: 'voice', kind: 'audio', items: voice });
  const timelineEnd = placed.at(-1)!.at + (placed.at(-1)!.srcOut - placed.at(-1)!.srcIn);

  // Passed-through audio, laid onto the new length exactly as the render did.
  for (const layer of s.layers) {
    const fit = fitLayer(layer, tlDuration(edl), s.origin?.timeline ?? tlDuration(edl));
    if (fit.note) unsupported.push(fit.note);
    let free = 0;   // rounding two seconds values can overlap two neighbours by a microsecond; the later one starts where the earlier ends
    const items: TrackItem[] = fit.items.map((it, n) => {
      const a = layer.assets.find((x) => x.id === it.assetId)!;
      if (!assets.has(a.id)) { const kind = kindOf(a.path); assets.set(a.id, { id: a.id, source: a.path, kind, duration: secToUs(a.duration), ...(kind === 'video' ? { hasAudio: true } : {}) }); }
      const trim = trimToUs(it.srcIn, it.srcOut, secToUs(a.duration));
      const at = Math.max(secToUs(it.at), free);
      free = at + (trim.srcOut - trim.srcIn);
      return { id: `${layer.id}-${n + 1}`, assetId: a.id, ...trim, at,
        ...(it.gainDb ? { gainDb: it.gainDb } : {}), ...(it.fadeIn > 0 ? { fadeIn: secToUs(it.fadeIn) } : {}), ...(it.fadeOut > 0 ? { fadeOut: secToUs(it.fadeOut) } : {}) };
    });
    if (items.length) tracks.push({ id: layer.id, kind: 'audio', items });
  }
  // The bundle has no crop to carry: its picture track names the uncropped source, and the render is the only place the reframe lives.
  if (edl.clips.some((c) => c.focusX !== undefined)) unsupported.push(`reframe: the picture is cropped to fill the ${frameOf(s).width}x${frameOf(s).height} frame around the speaker in the render only; the clips in this bundle are the uncropped footage and carry no crop`);
  if (s.layers.length) unsupported.push(`audio layers are mixed at their own gain with no ducking under the voice; the loudness pass then levels the whole mix to ${s.stylePack.audio.lufs} LUFS`);

  // Captions: from source time through the final EDL to timeline time, one after another with no overlap.
  const cues: BundleCue[] = [];
  for (const q of mapCues(edl, s.captions ?? [])) {
    const start = Math.max(secToUs(q.start), cues.at(-1)?.end ?? 0);
    const end = Math.min(secToUs(q.end), timelineEnd);
    if (end > start) cues.push({ start, end, text: q.text, style: 'main' });
  }
  if ((s.captions ?? []).some((c) => c.emphasis.length)) unsupported.push('captions: emphasis colours and the font are burned into the render; the cues carry text and timing only');

  const written = writeBundle(outDir, {
    projectId: s.origin?.projectId ?? basename(s.dir), revision: (s.origin?.revision ?? 0) + 1, producedBy: 'editor',
    canvas: frameOf(s), frameRate: frameRate(s),
    assets: [...assets.values()], tracks,
    captions: { cues, styles: { main: { pack: s.stylePack.name, font: s.stylePack.captions.font, position: s.stylePack.captions.position } }, srtText: cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n') },
    render: { source: render.path, duration: secToUs(measured.duration), loudnessLufs: measured.lufs },
    unsupported: [...new Set(unsupported)],
  });
  if (!written.ok) return { ok: false, errors: written.errors.map((e) => `${e.at}: ${e.message}`) };
  // The writer already ran the importer; run it again on the folder that is left so the verdict is about what is on disk.
  const checked = validateBundle(written.dir);
  if (!checked.ok) return { ok: false, errors: checked.errors.map((e) => `${e.at}: ${e.message}`) };
  return { ok: true, bundle: checked.bundle, dir: written.dir, warnings: checked.warnings.map((w) => `${w.at}: ${w.message}`) };
}
