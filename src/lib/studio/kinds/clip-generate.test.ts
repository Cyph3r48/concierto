/** `clip.generate` through the real server and job runner, with a stand-in VidLab: nothing is sent or charged. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { CatalogModel, CatalogParam, Job } from "../../../../apps/studio/src/lib/contract.ts";
import { clipPriceUsd } from "../../../../apps/studio/src/lib/wiring.ts";
import { createStudioServer, type StudioServerHandle } from "../../../tools/studio/ui.ts";
import { createStudioProject, mutateProject, readProject, type StudioAsset } from "../../studio-project.ts";
import { applyScript } from "../project-edits.ts";
import type { Generation, GenerationRequest, VidlabClient } from "../providers/vidlab.ts";
import type { MediaTools } from "../media-tools.ts";

const param = (over: Partial<CatalogParam> = {}): CatalogParam => ({ required: false, values: null, min: null, max: null, integer: false, file: false, keys: null, ...over });
const model = (id: string, params: Record<string, CatalogParam>): CatalogModel => ({ id, name: id, kind: "video", maker: null, unit: "per_second", description: "", prices: { "*": 0.04 }, params, featured: true, status: "operational" });
/** As VidLab listed it on 2026-12-24. */
const TALKER = model("vidlab-video-flash", { prompt: param({ max: 2000 }), images: param({ max: 15, file: true }), audio: param({ file: true }), text: param({ max: 400 }), accent: param({ max: 80 }), aspect_ratio: param({ values: ["9:16", "16:9"] }), image_mode: param({ values: ["first_frame", "reference"] }) });
const OTHER = model("vidra-3.0", { prompt: param({ required: true, max: 5000 }), images: param({ max: 4, file: true }), audios: param({ max: 1, file: true }), image_mode: param({ values: ["reference"] }), aspect_ratio: param({ values: ["9:16"] }), duration: param({ min: 4, max: 15 }) });

const root = mkdtempSync(join(tmpdir(), "clip-generate-"));
const projectsDir = join(root, "projects");
const sent: GenerationRequest[] = [];
const uploads: string[] = [];
/** While true a generation never ends, so a job can be canceled in the middle. */
let hang = false;
const link = (file: string) => ({ url: `https://signed.example/${basename(file)}?sig=SIGNED`, sha256: "0", cached: false });
const done = (id: string): Generation => ({ id, status: "succeeded", model: null, price_usd: 0.4, outputs: [{ url: "https://signed.example/out.mp4", mime: "video/mp4" }], error: null });
const vidlab = {
  models: async () => [TALKER, OTHER],
  upload: async (file: string) => (uploads.push(basename(file)), link(file)),
  uploaded: async (file: string) => link(file),
  quote: async () => ({ quoted_usd: 0.4, reserved_usd: 0.4, enough_credit: true, available_usd: 10 }),
  generate: async (r: GenerationRequest) => (sent.push({ model: r.model, input: r.input }), { ...done(`g${sent.length}`), status: "running" as const }),
  get: async (id: string) => done(id),
  wait: async (id: string, o?: { signal?: AbortSignal }) => {
    if (hang) await new Promise((_, no) => o?.signal?.addEventListener("abort", () => no(new Error("aborted"))));
    return done(id);
  },
  download: async (_id: string, dest: string) => (mkdirSync(dirname(dest), { recursive: true }), writeFileSync(dest, "mp4"), { bytes: 3, mime: "video/mp4" }),
  cachedBalance: () => null,
} as unknown as VidlabClient;
const media = { probe: async () => ({ duration_s: 10, fps: 30, has_audio: true }), clipProxy: async () => {} } as unknown as MediaTools;

let server: StudioServerHandle;
beforeAll(() => {
  server = createStudioServer({ port: 0, projectsDir, libraryDir: join(root, "library"), editsDir: join(root, "edits"), watch: false, services: { vidlab, media, keyEnv: () => undefined } });
});
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

const asset = (id: string, kind: StudioAsset["kind"]): StudioAsset =>
  ({ id, kind, prompt: "p", model: null, approved: true, rejected: false, note: null, hero_version: 1, seed_refs: [], versions: [{ version: 1, file: `assets/${id}.png`, status: "completed" }] }) as unknown as StudioAsset;

async function clip(slug: string, refs: string[], line = "This is the softest cream I own.") {
  const { project: made, projectDir } = createStudioProject({ slug, format: "ugc-ads", projectsDir, date: "2026-01-01", title: slug, brief: { goal: "g", product: "p" } });
  mkdirSync(join(projectDir, "assets"), { recursive: true });
  mkdirSync(join(projectDir, "takes"), { recursive: true });
  for (const id of ["creator", "jar", "scene"]) writeFileSync(join(projectDir, "assets", `${id}.png`), id);
  writeFileSync(join(projectDir, "takes", "voice-ref.wav"), "wav");
  await mutateProject(made.dirName, (p) => applyScript(p, [{ title: "Hook", line, caption: null, visual: "She holds the jar", duration_s: 6 }]), { projectsDir });
  await mutateProject(made.dirName, (p) => {
    p.assets = [asset("creator", "character"), asset("jar", "product"), asset("scene", "keyframe")];
    p.voice.ref_file = "takes/voice-ref.wav";
    Object.assign(p.sequences[0]!, { image_refs: refs, audio_ref: "voice" });
  }, { projectsDir });
  return { key: made.dirName, seq_id: readProject(made.dirName, { projectsDir }).project.sequences[0]!.id };
}
const post = (path: string, body: unknown) => fetch(`${server.url}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify(body) });

async function generate(c: { key: string; seq_id: string }, models: string[]) {
  sent.length = uploads.length = 0;
  const res = await post("/api/jobs", { kind: "clip.generate", project: c.key, input: { seq_id: c.seq_id, models }, confirm: true });
  const { job } = (await res.json()) as { job: Job };
  if (!job) throw new Error(`refused: ${res.status}`);
  const ended = await until(job.id, (j) => j.state === "succeeded" || j.state === "failed");
  return { job: ended, takes: takesOf(c.key) };
}
const takesOf = (key: string) => readProject(key, { projectsDir }).project.sequences[0]!.takes;
async function until(id: string, ok: (job: Job) => boolean): Promise<Job> {
  for (let i = 0; i < 200; i++) {
    const { job } = (await (await fetch(`${server.url}/api/jobs/${id}`)).json()) as { job: Job };
    if (ok(job)) return job;
    await Bun.sleep(20);
  }
  throw new Error("the job did not get there");
}

test("Talking Video is sent the script, the scene to open on and the voice, and nothing else", async () => {
  const { job, takes } = await generate(await clip("talk", ["creator", "jar", "scene"]), [TALKER.id]);
  expect(job.error).toBeNull();
  expect(sent).toEqual([{ model: TALKER.id, input: { text: "This is the softest cream I own.", images: [link("scene.png").url], audio: link("voice-ref.wav").url, aspect_ratio: "9:16" } }]);
  expect(uploads.sort()).toEqual(["scene.png", "voice-ref.wav"]);
  expect(takes).toHaveLength(1);
  expect(takes[0]).toMatchObject({ status: "completed", prompt: "This is the softest cream I own.", price_usd: 0.4, params: { talking: true, images: ["@Image3=scene@v1"], audio: "@Audio1=voice-ref" } });
  // A signed link is a credential for six hours: it must not be kept in project.json.
  expect(JSON.stringify(takes)).not.toContain("SIGNED");
});

test("a clip's accent is saved, sent to Talking Video only, kept by the next clip, and can be cleared", async () => {
  const c = await clip("accent", ["creator"]);
  const patch = (accent: string) => fetch(`${server.url}/api/projects/${c.key}/sequences/${c.seq_id}`, { method: "PATCH", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify({ accent }) });
  expect((await patch("x".repeat(81))).status).toBe(400);
  expect((await patch(" Slight Southern American ")).status).toBe(200);
  const { takes } = await generate(c, [TALKER.id, OTHER.id]);
  expect(sent.find((s) => s.model === TALKER.id)!.input.accent).toBe("Slight Southern American");
  expect(sent.find((s) => s.model === OTHER.id)!.input.accent).toBeUndefined();
  expect(takes.find((t) => t.model === TALKER.id)!.params!.accent).toBe("Slight Southern American");

  const next = { title: "Next", line: "Two", caption: null, visual: "", duration_s: 6 };
  await mutateProject(c.key, (p) => applyScript(p, [{ ...next, id: c.seq_id }, next]), { projectsDir });
  expect(readProject(c.key, { projectsDir }).project.sequences.map((s) => s.accent)).toEqual(["Slight Southern American", "Slight Southern American"]);
  expect((await patch("")).status).toBe(200);
  expect(readProject(c.key, { projectsDir }).project.sequences[0]!.accent).toBeUndefined();
});

test("without a scene it opens on the creator, wherever they are wired", async () => {
  await generate(await clip("creator", ["jar", "creator"]), [TALKER.id]);
  expect(sent[0]!.input.images).toEqual([link("creator.png").url]);
});

test("only a product wired: refused before anything is sent", async () => {
  const c = await clip("jar-only", ["jar"]);
  sent.length = 0;
  const res = await post("/api/jobs/quote", { kind: "clip.generate", project: c.key, input: { seq_id: c.seq_id, models: [TALKER.id] } });
  expect(res.status).toBe(400);
  expect(await res.text()).toContain("wire a scene or a creator");
  expect(sent).toHaveLength(0);
});

test("a silent clip on the same model, and any other model, keep the prompt and every reference", async () => {
  await generate(await clip("silent", ["creator", "jar"], ""), [TALKER.id]);
  expect(sent[0]!.input).toMatchObject({ image_mode: "reference", images: [link("creator.png").url, link("jar.png").url] });
  expect(sent[0]!.input.text).toBeUndefined();

  await generate(await clip("bakeoff", ["creator", "jar"]), [TALKER.id, OTHER.id]);
  const other = sent.find((s) => s.model === OTHER.id)!.input;
  expect(other.prompt).toContain("Spoken line");
  expect(other.images).toHaveLength(2);
  expect(other.audios).toEqual([link("voice-ref.wav").url]);
  expect(sent.find((s) => s.model === TALKER.id)!.input.prompt).toBeUndefined();
});

test("the listed price is for the 10 seconds it always makes, not the clip's length", () => {
  expect(clipPriceUsd(TALKER, 6)).toBe(0.4);
  expect(clipPriceUsd(OTHER, 6)).toBe(0.24);
});

test("a clip already started is collected on retry, even when its wiring can no longer make one", async () => {
  const c = await clip("retry", ["creator"]);
  sent.length = 0;
  hang = true;
  const { job } = (await (await post("/api/jobs", { kind: "clip.generate", project: c.key, input: { seq_id: c.seq_id, models: [TALKER.id] }, confirm: true })).json()) as { job: Job };
  for (let i = 0; i < 200 && !takesOf(c.key).length; i++) await Bun.sleep(20);
  await post(`/api/jobs/${job.id}/cancel`, {});
  await until(job.id, (j) => j.state === "canceled");
  hang = false;
  await mutateProject(c.key, (p) => void (p.sequences[0]!.image_refs = ["jar"]), { projectsDir });
  const again = (await (await post(`/api/jobs/${job.id}/retry`, { confirm: true })).json()) as { job: Job };
  const ended = await until(again.job.id, (j) => j.state === "succeeded" || j.state === "failed");
  expect(ended.error).toBeNull();
  expect(takesOf(c.key)).toMatchObject([{ status: "completed" }]);
  expect(sent).toHaveLength(1);
});
