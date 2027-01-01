/** The Maestro routes: Send to Maestro, footage import, scene history and the result render. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EditRunResult, Job, MaestroLLMStatus, SceneHistory } from "../../../../../apps/studio/src/lib/contract.ts";
import { fakeEditor, SCRIPT } from "../../../../lib/studio/kinds/edit-run.fixture.ts";
import { builtProject } from "../../../../lib/studio/montage/built-project.fixture.ts";
import { createStudioProject } from "../../../../lib/studio-project.ts";
import { createStudioServer, type StudioServerHandle } from "../../ui.ts";

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const needsFfmpeg = hasFfmpeg ? test : test.skip;

let root: string;
let server: StudioServerHandle;
let key: string;
let unbuilt: string;
let clip: Blob;

const origin = () => ({ origin: server.url });
const post = (path: string, body: unknown, headers: Record<string, string> = origin()) => fetch(`${server.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const upload = (body: BodyInit, headers: Record<string, string> = origin()) => fetch(`${server.url}/api/maestro/footage`, { method: "POST", headers: { "content-type": "application/octet-stream", ...headers }, body });
const finished = async (job: Job) => server.app.runner.wait(job.id);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "maestro-routes-"));
  const built = await builtProject(root, "built");
  key = built.key;
  unbuilt = createStudioProject({ slug: "unbuilt", format: "ugc-ads", projectsDir: built.projectsDir, date: "2026-01-01", title: "u", brief: { goal: "g", product: "p" } }).project.dirName;
  if (hasFfmpeg) {
    const out = join(root, "clip.mp4");
    Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x284:rate=15:duration=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", out]);
    clip = new Blob([readFileSync(out)]);
  }
  server = createStudioServer({ port: 0, projectsDir: built.projectsDir, watch: false, dbPath: ":memory:", libraryDir: join(root, "library"), editsDir: join(root, "edits"), services: { editor: fakeEditor({ everyMs: 5 }) } });
});
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("Send to Maestro", () => {
  test("exports the Montage as a bundle, queues the edit-run on it and says which bundle", async () => {
    const res = await post(`/api/projects/${key}/maestro`, { brief: "Make the hook land in one second" });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { job: Job; revision: number; bundle: string };
    expect(body).toMatchObject({ revision: 1, bundle: "export/bundle-r1" });
    expect(body.job).toMatchObject({ kind: "edit-run", project_key: key, input: { brief: "Make the hook land in one second", pack: "ugc-vertical", bundle: "export/bundle-r1" } });
    expect(JSON.stringify(body)).not.toContain(root);

    const done = await finished(body.job);
    expect(done.state).toBe("succeeded");
    expect((done.result as EditRunResult).score).toBe(81);

    // Each send is a new bundle revision beside the earlier ones; the Montage's own files are untouched.
    const again = (await (await post(`/api/projects/${key}/maestro`, {})).json()) as { job: Job; bundle: string };
    expect(again.bundle).toBe("export/bundle-r2");
    expect(again.job.input.brief).toContain("Tighten this UGC ad");
    await finished(again.job);
    expect(readdirSync(join(server.projectsDir, key, "final"))).toEqual(["final.mp4"]);
  });

  test("a project with no Montage is refused with what to do, and leaves no bundle behind", async () => {
    const res = await post(`/api/projects/${unbuilt}/maestro`, { brief: "x" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("Build the Montage first");
    expect(existsSync(join(server.projectsDir, unbuilt, "export"))).toBe(false);
  });

  test("a bad brief, a bad pack or an unapproved live run is refused before anything is exported", async () => {
    const before = readdirSync(join(server.projectsDir, key, "export")).length;
    expect((await post(`/api/projects/${key}/maestro`, { pack: "../x" })).status).toBe(400);
    expect((await post(`/api/projects/${key}/maestro`, { brief: 7 })).status).toBe(400);
    expect((await post(`/api/projects/${key}/maestro`, { argv: "--x" })).status).toBe(400);
    const live = await post(`/api/projects/${key}/maestro`, { brief: "x", simulate: false });
    expect(live.status).toBe(400);
    expect((await live.json()).error).toContain("paid model");
    expect(readdirSync(join(server.projectsDir, key, "export")).length).toBe(before);
  });

  test("another origin and an unknown project are refused", async () => {
    expect((await post(`/api/projects/${key}/maestro`, {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(`/api/projects/nope/maestro`, {})).status).toBe(404);
  });
});

describe("a standalone edit from imported footage", () => {
  let job: Job;

  needsFfmpeg("a video is imported, named by an id, and edited with no project", async () => {
    const res = await upload(clip);
    expect(res.status).toBe(201);
    const { footage } = (await res.json()) as { footage: string };
    expect(footage).toMatch(/^f_[0-9a-f]{12}$/);

    const queued = await post("/api/jobs", { kind: "edit-run", input: { brief: "Cut it for a founder story", footage } });
    expect(queued.status).toBe(202);
    job = ((await queued.json()) as { job: Job }).job;
    expect(job.project_key).toBeNull();
    const done = await finished(job);
    expect(done.state).toBe("succeeded");
    job = done;
    expect(readdirSync(join(server.app.editsDir, job.id, "bundle"))).toContain("manifest.json");
  });

  needsFfmpeg("the imported video can be watched, with ranges, and only by a real id", async () => {
    const { footage } = (await (await upload(clip)).json()) as { footage: string };
    const part = await fetch(`${server.url}/api/maestro/footage/${footage}`, { headers: { range: "bytes=0-9" } });
    expect([part.status, part.headers.get("content-type"), (await part.arrayBuffer()).byteLength]).toEqual([206, "video/mp4", 10]);
    expect((await fetch(`${server.url}/api/maestro/footage/f_000000000000`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/maestro/footage/${encodeURIComponent("../footage")}`)).status).toBe(400);
  });

  test("a file that is not a video is refused and leaves nothing behind", async () => {
    const before = readdirSync(join(server.app.editsDir, "footage", ".incoming")).length;
    const res = await upload("<html>sign in</html>");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("not a video");
    expect(readdirSync(join(server.app.editsDir, "footage", ".incoming")).length).toBe(before);
    expect((await upload("")).status).toBe(400);
    expect((await upload(clip ?? "x", { origin: "https://evil.example" })).status).toBe(403);
  });

  test("a job that names footage that was never imported fails with words, not a stack", async () => {
    const queued = await post("/api/jobs", { kind: "edit-run", input: { brief: "x", footage: "f_000000000000" } });
    const failed = await finished(((await queued.json()) as { job: Job }).job);
    expect(failed).toMatchObject({ state: "failed", retryable: false });
    expect(failed.error).toContain("footage is gone");
  });

  test("the job's scene events replay in order, with the seq the live stream will continue from", async () => {
    if (!job) return;
    const res = await fetch(`${server.url}/api/maestro/jobs/${job.id}/scene`);
    const history = (await res.json()) as SceneHistory;
    expect(history.next).toBe(SCRIPT.length);
    expect(history.events.map((e) => e.kind)).toEqual(SCRIPT.map((e) => e.kind));
  });

  test("the result render streams, with ranges", async () => {
    if (!job) return;
    const url = `${server.url}/api/maestro/jobs/${job.id}/render`;
    const whole = await fetch(url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    const total = Number(whole.headers.get("content-length"));
    const part = await fetch(url, { headers: { range: "bytes=0-15" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 0-15/${total}`);
    expect((await part.arrayBuffer()).byteLength).toBe(16);
  });
});

describe("the live models' readiness", () => {
  const saved = { ...process.env };
  const VARS = ["MAESTRO_LLM", "MAESTRO_MODEL_CRITIC", "MAESTRO_MODEL_CUTTER", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"];
  afterAll(() => {
    for (const k of VARS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  });
  const status = async () => (await fetch(`${server.url}/api/maestro/llm`)).json() as Promise<MaestroLLMStatus>;

  test("names the provider and model of every agent and whether each is ready, without ever returning a key", async () => {
    process.env.MAESTRO_LLM = "openai";
    process.env.OPENAI_API_KEY = "sk-test-secret-value";
    const s = await status();
    expect(s).toMatchObject({ ok: true, billing: "per-call", billing_label: "OpenAI (billed per use)", providers: [{ provider: "openai", ok: true }] });
    expect(s.agents.map((a) => [a.role, a.provider, a.model, a.ok])).toEqual([["storyEditor", "openai", "gpt-5", true], ["cutter", "openai", "gpt-5-mini", true], ["captioner", "openai", "gpt-5-nano", true], ["critic", "openai", "gpt-5", true]]);
    delete process.env.OPENAI_API_KEY;
    expect(await status()).toMatchObject({ ok: false, detail: "OpenAI: OPENAI_API_KEY is not set", providers: [{ provider: "openai", ok: false, detail: "OPENAI_API_KEY is not set" }] });
    process.env.OPENAI_API_KEY = "sk-test-secret-value";
    expect(JSON.stringify(await status())).not.toContain("secret");
  });

  test("agents on different providers are each checked by their own provider, and billed by the strictest", async () => {
    process.env.MAESTRO_LLM = "openai";
    process.env.OPENAI_API_KEY = "sk-test-secret-value";
    process.env.MAESTRO_MODEL_CRITIC = "anthropic/claude-opus-5-5";
    delete process.env.ANTHROPIC_API_KEY;
    const s = await status();
    expect(s.ok).toBe(false);
    expect(s.detail).toBe("Claude: ANTHROPIC_API_KEY is not set");
    expect(s.providers.map((p) => [p.provider, p.ok]).sort()).toEqual([["anthropic", false], ["openai", true]]);
    expect(s.agents.map((a) => [a.role, a.provider, a.ok])).toEqual([["storyEditor", "openai", true], ["cutter", "openai", true], ["captioner", "openai", true], ["critic", "anthropic", false]]);
    expect(s).toMatchObject({ billing: "per-call", billing_label: "OpenAI (billed per use), Claude (billed per use)" });
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-secret";
    expect((await status()).ok).toBe(true);
    // With no per-call agent left, the edit is not billed per call (Ollama Cloud with no key is checked without any network).
    process.env.MAESTRO_LLM = "ollama";
    process.env.MAESTRO_MODEL_CRITIC = "ollama/kimi-k3.1-pro";
    expect(await status()).toMatchObject({ billing: "plan", ok: false, billing_label: "Ollama Cloud (plan limits)" });
  });

  test("an unknown provider is reported in words, not a 500", async () => {
    process.env.MAESTRO_LLM = "nope";
    const s = await status();
    expect(s.ok).toBe(false);
    expect(s.agents).toEqual([]);
    expect(s.detail).toContain("unknown LLM provider");
  });
});

describe("reading an edit", () => {
  test("only an edit-run job's own events and render are served, and only once there is a render", async () => {
    const running = await server.app.runner.enqueue({ kind: "debug.sleep", input: { ms: 1 } });
    for (const path of [`/api/maestro/jobs/${running.id}/scene`, `/api/maestro/jobs/${running.id}/render`]) expect((await fetch(`${server.url}${path}`)).status).toBe(404);
    expect(await (await fetch(`${server.url}/api/maestro/jobs/../../../etc/passwd/render`)).text()).not.toContain("root:"); // the client folds the dots; with a built app the SPA answers
    for (const id of ["j_..%2F..%2Fx", "nope"]) {
      const res = await fetch(`${server.url}/api/maestro/jobs/${id}/render`);
      expect([400, 403, 404]).toContain(res.status);
    }
    const slow = createStudioServer({ port: 0, projectsDir: server.projectsDir, watch: false, dbPath: ":memory:", libraryDir: join(root, "l2"), editsDir: join(root, "edits2"), services: { editor: fakeEditor({ before: () => new Promise((r) => setTimeout(r, 300)) }) } });
    try {
      const queued = await fetch(`${slow.url}/api/projects/${key}/maestro`, { method: "POST", headers: { origin: slow.url, "content-type": "application/json" }, body: "{}" });
      const { job } = (await queued.json()) as { job: Job };
      expect((await fetch(`${slow.url}/api/maestro/jobs/${job.id}/render`)).status).toBe(404);
      await slow.app.runner.wait(job.id);
      expect((await fetch(`${slow.url}/api/maestro/jobs/${job.id}/render`, { method: "HEAD" })).status).toBe(200);
    } finally {
      await slow.stop();
    }
  });

  test("the job list can be filtered to edit jobs", async () => {
    const all = ((await (await fetch(`${server.url}/api/jobs`)).json()) as { jobs: Job[] }).jobs;
    const edits = ((await (await fetch(`${server.url}/api/jobs?kind=edit-run`)).json()) as { jobs: Job[] }).jobs;
    expect(edits.length).toBeGreaterThan(0);
    expect(edits.every((j) => j.kind === "edit-run")).toBe(true);
    expect(all.length).toBeGreaterThan(edits.length);
    expect((await fetch(`${server.url}/api/jobs?kind=${encodeURIComponent("x; drop")}`)).status).toBe(400);
  });
});
