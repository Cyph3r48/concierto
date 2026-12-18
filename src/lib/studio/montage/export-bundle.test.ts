import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconstruct, validateBundle } from "../../../../packages/bundle/src/index.ts";
import { createStudioServer } from "../../../tools/studio/ui.ts";
import { createStudioProject, hashEditInputs, mutateProject, readProject, type StudioTake } from "../../studio-project.ts";
import { applyScript, applyTakePatch } from "../project-edits.ts";
import { ExportRefusal, exportBundle, rationalFps } from "./export-bundle.ts";

const root = mkdtempSync(join(tmpdir(), "export-bundle-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const mp4 = (tag: number) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from("isomiso2"), Buffer.alloc(300, tag)]);
const mp3 = () => Buffer.concat([Buffer.from("ID3"), Buffer.alloc(300, 9)]);

const SECRET = "DUMMY-VIDLAB-KEY-123";
const SIGNED = "https://cdn.vidlab.ai/out.mp4?X-Amz-Signature=abcdef0123";
const CUTS = [
  { id: "c1", file: "takes/c1/local-1.mp4", src_dur: 4, onset: 0.3, offset: 3.6, t_in: 0.1666666667, t_out: 3.6, dur: 3.4333333333, start: 0 },
  { id: "c2", file: "takes/c2/local-1.mp4", src_dur: 4, onset: 0.3, offset: 3.6, t_in: 0.1666666667, t_out: 3.6, dur: 3.4333333333, start: 3.4333333333 },
];
const CAPTIONS = [
  { start: 0.083, end: 0.743, clip: "c1", words: [{ text: "Meet" }, { text: "Concierto" }] },
  { start: 0.743, end: 2.063, clip: "c1", words: [{ text: "the" }, { text: "studio" }] },
  { start: 3.516, end: 5.0, clip: "c2", words: [{ text: "Every" }, { text: "clip" }] },
];

/** A project as the Montage leaves it: picked takes on disk, the engine's work files, a recorded master. */
async function builtProject(name: string, extra: { music?: boolean; sts?: boolean } = {}) {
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

const probe = async () => 20;

describe("export-bundle", () => {
  test("writes a bundle the importer accepts, whose tracks match the engine's cut", async () => {
    const { projectsDir, key, dir } = await builtProject("roundtrip", { music: true });
    const out = await exportBundle(key, { projectsDir, probeDuration: probe });
    expect(out.relativeDir).toBe("export/bundle-r1");
    expect(out.dir).toBe(join(dir, "export", "bundle-r1"));

    const result = validateBundle(out.dir);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const edit = reconstruct(result.bundle, result.root);

    // Track ordering: picture, voice, music, bottom to top.
    expect(edit.tracks.map((t) => [t.id, t.kind])).toEqual([["video", "video"], ["voice", "audio"], ["music", "audio"]]);
    // Trim points: microsecond rounding of the engine's frame-snapped in/out.
    const [video, voice, music] = edit.tracks;
    expect(video!.items.map((i) => [i.srcIn, i.srcOut])).toEqual(CUTS.map((c) => [Math.round(c.t_in * 1e6), Math.round(c.t_out * 1e6)]));
    // Placement matches the engine's timeline start to the millisecond (rounded, not drifting).
    for (const [i, c] of CUTS.entries()) expect(Math.abs(video!.items[i]!.at - c.start * 1e6)).toBeLessThan(1000);
    expect(Math.abs(edit.duration - 6.8667e6)).toBeLessThan(1000);
    // Audio alignment: voice is the same slice at the same time as its picture; fades are the engine's 12 ms.
    expect(voice!.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at])).toEqual(video!.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at]));
    expect(voice!.items.every((i) => i.fadeIn === 12_000 && i.fadeOut === 12_000)).toBe(true);
    // Music: bed target -22 LUFS over a measured -18.4 LUFS file is -3.6 dB; faded in and out; spans the timeline.
    expect(music!.items.map((i) => [i.at, i.end, i.gainDb, i.fadeIn, i.fadeOut])).toEqual([[0, edit.duration, -3.6, 600_000, 1_600_000]]);
    // Caption timing: cues are the timeline's, in microseconds, and the SRT agrees (the importer checked that).
    expect(edit.captions.cues.map((c) => [c.start, c.end, c.text])).toEqual(CAPTIONS.map((c) => [Math.round(c.start * 1e6), Math.round(c.end * 1e6), c.words.map((w) => w.text).join(" ")]));
    expect(readFileSync(join(out.dir, "captions", "captions.srt"), "utf8")).toContain("00:00:00,083 --> 00:00:00,743\nMeet Concierto");
    expect(edit.canvas).toEqual({ width: 1080, height: 1920 });
    expect(edit.frameRate).toEqual({ num: 30, den: 1 });
    expect(edit.reference.loudnessLufs).toBe(-14);
    expect(result.unsupported.join("\n")).toMatch(/ducked|ducking/);
  });

  test("the manifest holds no key, signed link, job id, prompt or absolute path", async () => {
    process.env.VIDLAB_API_KEY = SECRET;
    try {
      const { projectsDir, key, dir } = await builtProject("leaks", { music: true });
      const out = await exportBundle(key, { projectsDir, probeDuration: probe });
      const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
      for (const file of files(out.dir).filter((f) => /\.(json|srt)$/.test(f))) {
        const text = readFileSync(file, "utf8");
        for (const forbidden of [SECRET, "X-Amz-Signature", "job-secret-1", "vidlab.ai", root, dir, "/home/", "http://", "https://"]) expect(text).not.toContain(forbidden);
      }
      const manifest = JSON.parse(readFileSync(join(out.dir, "manifest.json"), "utf8"));
      const walk = (v: unknown, path: string): void => {
        if (typeof v === "string" && !path.includes("cues") && !path.includes("unsupported")) expect(v.startsWith("/")).toBe(false);
        if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
      };
      walk(manifest, "$");
      expect(Object.keys(manifest).sort()).toEqual(["assets", "canvas", "captions", "frameRate", "producedBy", "projectId", "render", "revision", "schema", "timebase", "tracks", "unsupported"]);
    } finally {
      delete process.env.VIDLAB_API_KEY;
    }
  });

  test("each export is a new revision beside the earlier ones", async () => {
    const { projectsDir, key, dir } = await builtProject("revisions");
    const a = await exportBundle(key, { projectsDir });
    const b = await exportBundle(key, { projectsDir });
    expect([a.bundle.revision, b.bundle.revision]).toEqual([1, 2]);
    expect(readdirSync(join(dir, "export")).sort()).toEqual(["bundle-r1", "bundle-r2"]);
    expect(validateBundle(a.dir).ok && validateBundle(b.dir).ok).toBe(true);
  });

  test("with Speech-to-Speech on, the voice track is the converted voice", async () => {
    const { projectsDir, key } = await builtProject("sts", { sts: true });
    const out = await exportBundle(key, { projectsDir, probeDuration: async () => 6.9 });
    const voice = out.bundle.tracks.find((t) => t.id === "voice")!;
    expect(voice.items).toHaveLength(1);
    expect(voice.items[0]).toMatchObject({ assetId: "voice-converted", at: 0 });
    expect(out.bundle.unsupported.join("\n")).toContain("converted voice");
  });

  test("a project with no Montage render is refused with what to do", async () => {
    const projectsDir = join(root, "unbuilt");
    createStudioProject({ slug: "unbuilt", format: "ugc-ads", projectsDir, date: "2026-01-01", title: "u", brief: { goal: "g", product: "p" } });
    await expect(exportBundle("2026-01-01-unbuilt", { projectsDir })).rejects.toThrow(/Build the Montage first/);
  });

  test("a Montage that is stale is refused, so the bundle never disagrees with the project", async () => {
    const { projectsDir, key } = await builtProject("stale");
    await mutateProject(key, (p) => void (p.sequences[0]!.caption = "changed after the build"), { projectsDir });
    await expect(exportBundle(key, { projectsDir })).rejects.toBeInstanceOf(ExportRefusal);
  });

  test("a take file that escapes the project is refused", async () => {
    const { projectsDir, key } = await builtProject("escape");
    await mutateProject(key, (p) => {
      p.sequences[0]!.takes[0]!.file = "../../outside.mp4";
      p.edit.built_from = hashEditInputs(p);
    }, { projectsDir });
    await expect(exportBundle(key, { projectsDir })).rejects.toThrow();
  });

  test("frame rates become rationals", () => {
    expect(rationalFps(30)).toEqual({ num: 30, den: 1 });
    expect(rationalFps(29.97)).toEqual({ num: 30000, den: 1001 });
    expect(rationalFps(25)).toEqual({ num: 25, den: 1 });
    expect(rationalFps(12.5)).toEqual({ num: 25, den: 2 });
  });
});

describe("POST /api/projects/:key/export-bundle", () => {
  test("exports and answers with relative paths only; a refusal is a 409", async () => {
    const { projectsDir, key } = await builtProject("api");
    const unbuilt = createStudioProject({ slug: "api-unbuilt", format: "ugc-ads", projectsDir, date: "2026-01-01", title: "u", brief: { goal: "g", product: "p" } }).project.dirName;
    const server = createStudioServer({ port: 0, projectsDir, watch: false, dbPath: ":memory:", libraryDir: join(root, "lib") });
    try {
      const post = (k: string) => fetch(`${server.url}/api/projects/${k}/export-bundle`, { method: "POST", headers: { origin: server.url } });
      const ok = await post(key);
      expect(ok.status).toBe(201);
      const body = await ok.json();
      expect(body).toMatchObject({ revision: 1, dir: "export/bundle-r1", assets: 2, tracks: 2, cues: 3 });
      expect(JSON.stringify(body)).not.toContain(root);
      expect(validateBundle(join(projectsDir, key, "export", "bundle-r1")).ok).toBe(true);

      expect((await post(unbuilt)).status).toBe(409);
      const crossSite = await fetch(`${server.url}/api/projects/${key}/export-bundle`, { method: "POST", headers: { origin: "https://evil.example" } });
      expect(crossSite.status).toBe(403);
    } finally {
      await server.stop();
    }
  });
});
