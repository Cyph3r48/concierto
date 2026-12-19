/**
 * A project as the Montage leaves it, for tests: picked takes on disk, the engine's work files and
 * a recorded master. The media files are fake (magic bytes only), which is all the bundle exporter
 * and the importer read; a test that needs real video makes its own with ffmpeg.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createStudioProject, hashEditInputs, mutateProject, readProject, type StudioTake } from "../../studio-project.ts";
import { applyScript, applyTakePatch } from "../project-edits.ts";

export const mp4 = (tag: number) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from("isomiso2"), Buffer.alloc(300, tag)]);
export const mp3 = () => Buffer.concat([Buffer.from("ID3"), Buffer.alloc(300, 9)]);

export const SECRET = "DUMMY-VIDLAB-KEY-123";
export const SIGNED = "https://cdn.vidlab.ai/out.mp4?X-Amz-Signature=abcdef0123";
export const CUTS = [
  { id: "c1", file: "takes/c1/local-1.mp4", src_dur: 4, onset: 0.3, offset: 3.6, t_in: 0.1666666667, t_out: 3.6, dur: 3.4333333333, start: 0 },
  { id: "c2", file: "takes/c2/local-1.mp4", src_dur: 4, onset: 0.3, offset: 3.6, t_in: 0.1666666667, t_out: 3.6, dur: 3.4333333333, start: 3.4333333333 },
];
export const CAPTIONS = [
  { start: 0.083, end: 0.743, clip: "c1", words: [{ text: "Meet" }, { text: "Concierto" }] },
  { start: 0.743, end: 2.063, clip: "c1", words: [{ text: "the" }, { text: "studio" }] },
  { start: 3.516, end: 5.0, clip: "c2", words: [{ text: "Every" }, { text: "clip" }] },
];

export async function builtProject(root: string, name: string, extra: { music?: boolean; sts?: boolean } = {}) {
  const projectsDir = join(root, name);
  const { project } = createStudioProject({ slug: name, format: "ugc-ads", projectsDir, date: "2026-01-01", title: name, brief: { goal: "g", product: "p" } });
  const key = project.dirName;
  await mutateProject(key, (p) => applyScript(p, CUTS.map((c) => ({ title: c.id, line: "x", caption: null, visual: "v", duration_s: 4 }))), { projectsDir });
  const dir = readProject(key, { projectsDir }).projectDir;
  for (const [i, c] of CUTS.entries()) {
    mkdirSync(join(dir, "takes", c.id), { recursive: true });
    writeFileSync(join(dir, c.file), mp4(i + 1));
    const take: StudioTake = {
      take_id: "local-1", model: "local-file", job_id: "job-secret-1", prompt: `see ${SIGNED}`, file: c.file, proxy_file: null, status: "completed", duration_s: 4, fps: 30, has_audio: true,
      credits: null, qa_score: null, qa_notes: null, picked: false, in_s: null, out_s: null, note: SIGNED, created_at: "2026-01-01T00:00:00.000Z", provider: "vidlab", price_usd: 0,
    };
    await mutateProject(key, (p) => {
      p.sequences[i]!.takes.push(take);
      applyTakePatch(p, c.id, "local-1", { picked: true });
    }, { projectsDir });
  }
  if (extra.music) {
    mkdirSync(join(dir, "audio"), { recursive: true });
    writeFileSync(join(dir, "audio", "bed.mp3"), mp3());
    await mutateProject(key, (p) => void p.music.tracks.push({ id: "bed", file: "audio/bed.mp3", model: null, prompt: SIGNED, price_usd: null, picked: true }), { projectsDir });
  }
  mkdirSync(join(dir, "edit", "work"), { recursive: true });
  mkdirSync(join(dir, "final"), { recursive: true });
  if (extra.sts) writeFileSync(join(dir, "edit", "work", "voice_elevenlabs.mp3"), mp3());
  writeFileSync(join(dir, "final", "final.mp4"), mp4(7));
  writeFileSync(join(dir, "edit", "work", "cuts.json"), JSON.stringify(CUTS));
  writeFileSync(join(dir, "edit", "work", "timeline.json"), JSON.stringify({ width: 1080, height: 1920, fps: 30, duration: 6.867, style: { font_px: 62, y_px: 1410, preset: "tiktok-native" }, clips: [], captions: CAPTIONS, overlays: [] }));
  writeFileSync(join(dir, "edit", "work", "build.json"), JSON.stringify({ measured: { bgm_lufs: -18.4, final: { width: 1080, height: 1920, fps: 30, duration: 6.866667, lufs: -14, tp: -9.2 } } }));
  await mutateProject(key, (p) => {
    if (extra.sts) p.voice.sts.enabled = true;
    p.final.raw_file = "final/final.mp4";
    p.edit.built_from = hashEditInputs(p);
  }, { projectsDir });
  return { projectsDir, key, dir };
}

