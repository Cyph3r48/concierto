/**
 * Export a built Montage as a `ugc-bundle/1` folder for the editor: the approved source media,
 * the rendered MP4, the caption cues as SRT, and `manifest.json`.
 *
 * The manifest is made from an allow-list of fields (ids, relative paths, microsecond times).
 * It never copies project.json wholesale, so no prompt, job id, provider id, signed link or
 * absolute path of this machine can reach it. It needs no running Studio and no key to read.
 *
 * The tracks come from what the engine measured (`edit/work/cuts.json`, `build.json`), not from
 * a second guess at the cut, so they match the master by construction.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Bundle, type CaptionCue as BundleCue, type Track, type TrackItem, type WriteAsset, type WriteResult, writeBundle } from "../../../../packages/bundle/src/index.ts";
import { assertInsideDir, probeMedia } from "../../studio-media.ts";
import { appendProjectEvent, hashEditInputs, readProject } from "../../studio-project.ts";
import { readCues, toSrt } from "./cues.ts";

/** Why an export cannot run. The message says what to do next. */
export class ExportRefusal extends Error {}

export interface ExportOptions {
  projectsDir?: string;
  /** Where to write the bundle. Default: `<project>/export/bundle-r<N>`. Must not exist. */
  outDir?: string;
  /** Length in seconds of a media file the engine did not measure (music, converted voice). */
  probeDuration?: (file: string) => Promise<number>;
}

export interface ExportOutcome {
  bundle: Bundle;
  /** The bundle folder, absolute. For the caller to open; never written into the manifest. */
  dir: string;
  /** `export/bundle-r<N>` relative to the project, for a response that must not name this machine. */
  relativeDir: string | null;
}

const us = (seconds: number) => Math.round(seconds * 1_000_000);
const AUDIO_FADE_US = 12_000; // AUDIO_FADE_IN/OUT in montage.py
const BGM_FADE_IN_US = 600_000;
const BGM_FADE_OUT_US = 1_600_000;

const NTSC: Array<[number, number, number]> = [
  [23.976, 24000, 1001],
  [29.97, 30000, 1001],
  [59.94, 60000, 1001],
];

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** 30 -> 30/1, 29.97 -> 30000/1001, anything else to three decimals in lowest terms. */
export function rationalFps(fps: number): { num: number; den: number } {
  const ntsc = NTSC.find(([f]) => Math.abs(fps - f) < 0.005);
  if (ntsc) return { num: ntsc[1], den: ntsc[2] };
  const num = Math.round(fps * 1000);
  const g = gcd(num, 1000);
  return { num: num / g, den: 1000 / g };
}

function readJson<T>(file: string, what: string): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    throw new ExportRefusal(`${what} is missing or unreadable. Build the Montage first.`);
  }
}

interface Cut {
  id: string;
  file: string;
  src_dur: number;
  t_in: number;
  t_out: number;
  dur: number;
}
interface BuildFile {
  measured?: { bgm_lufs?: number | null; final?: { width: number; height: number; fps: number; duration: number; lufs: number } };
}
interface TimelineFile {
  width: number;
  height: number;
  style?: { font_px: number; y_px: number; preset: string };
}

function nextRevision(exportDir: string): number {
  if (!existsSync(exportDir)) return 1;
  const taken = readdirSync(exportDir).flatMap((n) => {
    const m = /^bundle-r(\d{1,6})$/.exec(n);
    return m ? [Number(m[1])] : [];
  });
  return Math.max(0, ...taken) + 1;
}

const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);

export async function exportBundle(projectRef: string, options: ExportOptions = {}): Promise<ExportOutcome> {
  const { project, projectDir } = readProject(projectRef, { projectsDir: options.projectsDir });
  const inside = (rel: string) => assertInsideDir(projectDir, rel);
  const probeDuration = options.probeDuration ?? (async (file: string) => (await probeMedia(file)).duration_s);

  if (!project.final.raw_file || !existsSync(inside(project.final.raw_file))) throw new ExportRefusal("This project has no Montage render yet. Build the Montage first.");
  if (project.edit.built_from !== hashEditInputs(project)) throw new ExportRefusal("The Montage is out of date: the script, takes, music or edit settings changed since it was built. Rebuild it, then export.");

  const work = join(projectDir, "edit", "work");
  const cuts = readJson<Cut[]>(join(work, "cuts.json"), "edit/work/cuts.json");
  const build = readJson<BuildFile>(join(work, "build.json"), "edit/work/build.json");
  const timeline = readJson<TimelineFile>(join(work, "timeline.json"), "edit/work/timeline.json");
  const final = build.measured?.final;
  if (!final || !Array.isArray(cuts) || cuts.length === 0) throw new ExportRefusal("The Montage build has no measured cut. Rebuild it, then export.");

  // Approved source media: the winning take of every clip, as the engine cut it.
  const assets: WriteAsset[] = [];
  const video: TrackItem[] = [];
  const voice: TrackItem[] = [];
  let at = 0;
  for (const cut of cuts) {
    const seq = project.sequences.find((s) => s.id === cut.id);
    const take = seq?.takes.find((t) => t.picked);
    if (!seq || !take?.file || take.file !== cut.file) throw new ExportRefusal(`Clip ${cut.id} no longer matches the built cut. Rebuild the Montage, then export.`);
    const id = safeId(`${cut.id}-${take.take_id}`);
    if (assets.some((a) => a.id === id)) throw new ExportRefusal(`Two clips map to the asset id ${id}.`);
    assets.push({ id, source: inside(take.file), kind: "video", duration: us(cut.src_dur), ...(take.has_audio === null ? {} : { hasAudio: take.has_audio }) });
    const srcIn = us(cut.t_in);
    const srcOut = us(cut.t_out);
    // Placed end to end by whole microseconds, so rounding can never make two items overlap.
    video.push({ id: `v-${cut.id}`, assetId: id, srcIn, srcOut, at });
    voice.push({ id: `a-${cut.id}`, assetId: id, srcIn, srcOut, at, fadeIn: AUDIO_FADE_US, fadeOut: AUDIO_FADE_US });
    at += srcOut - srcIn;
  }
  const timelineEnd = at;
  const tracks: Track[] = [{ id: "video", kind: "video", items: video }];

  const unsupported: string[] = [
    `loudness: each voice clip is levelled and the final mix is normalised to ${project.edit.final_lufs} LUFS with a ${project.edit.final_tp} dBTP limiter; those gains exist only in the render`,
    `captions: burned into the render with the ${project.edit.captions.preset} preset; the cues and style carry text and timing only`,
  ];

  // Voice: the clips' own audio, or the converted voice when Speech-to-Speech is on.
  const convertedFile = "edit/work/voice_elevenlabs.mp3";
  if (project.voice.sts.enabled && existsSync(inside(convertedFile))) {
    const seconds = await probeDuration(inside(convertedFile));
    assets.push({ id: "voice-converted", source: inside(convertedFile), kind: "audio", duration: us(seconds) });
    const length = Math.min(us(seconds), timelineEnd);
    tracks.push({ id: "voice", kind: "audio", items: [{ id: "a-voice", assetId: "voice-converted", srcIn: 0, srcOut: length, at: 0 }] });
    unsupported.push("voice: replaced by the converted voice for the whole timeline; the clips' own audio is not on the audio track");
  } else {
    tracks.push({ id: "voice", kind: "audio", items: voice });
  }

  // Music: the picked bed, tiled to the length of the timeline.
  const picked = project.music.tracks.find((t) => t.picked);
  if (picked) {
    const rel = picked.file;
    const seconds = await probeDuration(inside(rel));
    const length = us(seconds);
    if (length <= 0) throw new ExportRefusal("The picked music track has no length.");
    const id = safeId(`music-${picked.id}`);
    assets.push({ id, source: inside(rel), kind: "audio", duration: length });
    const bgmLufs = build.measured?.bgm_lufs;
    const gainDb = typeof bgmLufs === "number" ? Math.round((project.music.bgm_lufs - bgmLufs) * 100) / 100 : undefined;
    const items: TrackItem[] = [];
    for (let start = 0, n = 1; start < timelineEnd; start += length, n++) {
      const srcOut = Math.min(length, timelineEnd - start);
      const first = start === 0;
      const last = start + srcOut >= timelineEnd;
      items.push({ id: `m-${n}`, assetId: id, srcIn: 0, srcOut, at: start, ...(gainDb === undefined ? {} : { gainDb }), ...(first ? { fadeIn: BGM_FADE_IN_US } : {}), ...(last ? { fadeOut: Math.min(BGM_FADE_OUT_US, srcOut) } : {}) });
    }
    tracks.push({ id: "music", kind: "audio", items });
    if (project.music.duck) unsupported.push("music: ducked under the voice by sidechain compression in the render; the item gain does not include the ducking");
  }
  if (project.edit.overlay.enabled && project.edit.overlay.events.length) unsupported.push(`overlay: ${project.edit.overlay.events.length} motion overlay event(s) exist only in the render`);

  if (project.edit.end_text) unsupported.push("end text: the closing line near the top exists only in the render");

  // Captions, from the same timeline the master was built from (montage/cues.ts).
  const cues = readCues(projectDir);
  const style = timeline.style ?? { font_px: project.edit.captions.font_px, y_px: project.edit.captions.y_px, preset: project.edit.captions.preset };
  const bundleCues: BundleCue[] = cues.map((c) => ({ start: us(c.start_s), end: us(c.end_s), text: c.text, style: "main" }));

  const exportDir = join(projectDir, "export");
  const revision = nextRevision(exportDir);
  const dir = options.outDir ?? join(exportDir, `bundle-r${revision}`);
  if (!options.outDir) mkdirSync(exportDir, { recursive: true });

  const written: WriteResult = writeBundle(dir, {
    projectId: project.dirName,
    revision,
    producedBy: "studio",
    canvas: { width: timeline.width, height: timeline.height },
    frameRate: rationalFps(final.fps),
    assets,
    tracks,
    captions: { cues: bundleCues, styles: { main: { preset: style.preset, fontPx: style.font_px, yPx: style.y_px } }, srtText: toSrt(cues) },
    render: { source: inside(project.final.raw_file), duration: us(final.duration), loudnessLufs: final.lufs },
    unsupported,
  });
  if (!written.ok) throw new ExportRefusal(`The bundle failed its own check: ${written.errors.map((e) => `${e.at}: ${e.message}`).join("; ")}`);

  appendProjectEvent(projectDir, { type: "bundle_exported", actor: "export-bundle", detail: { revision, assets: written.bundle.assets.length } });
  return { bundle: written.bundle, dir, relativeDir: options.outDir ? null : `export/bundle-r${revision}` };
}
