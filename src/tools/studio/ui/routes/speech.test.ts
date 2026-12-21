/** Speech recognition in Settings: the status route and the `speech.fetch` job, against a stand-in for uv (nothing is downloaded). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job, SpeechFetchResult, SpeechStatus } from "../../../../../apps/studio/src/lib/contract.ts";
import type { SpeechTools } from "../../../../../packages/editor/src/speech.ts";
import { createStudioServer, type StudioServerHandle } from "../../ui.ts";

let root: string;
let server: StudioServerHandle;
// The download is a stand-in that "caches" when it succeeds, the way the real one fills the Hugging Face cache.
const fake = { cached: false, failWith: null as string | null, lines: ["model.bin:  20%|##", "model.bin:  60%|######", "model.bin: 100%|##########"], envs: [] as NodeJS.ProcessEnv[] };
const speech: SpeechTools = {
  problem: async () => (fake.cached ? null : 'Speech recognition is not downloaded yet (it needs faster-whisper and the Whisper "small" model). Open Settings.'),
  download: async (env, onLine) => {
    fake.envs.push(env);
    for (const l of fake.lines) onLine(l);
    if (fake.failWith) throw new Error(fake.failWith);
    fake.cached = true;
  },
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "speech-routes-"));
  server = createStudioServer({ port: 0, projectsDir: join(root, "projects"), watch: false, dbPath: ":memory:", libraryDir: join(root, "library"), editsDir: join(root, "edits"), settingsFile: join(root, "settings.json"), services: { speech } });
});
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

const get = <T>(path: string) => fetch(`${server.url}${path}`).then((r) => r.json() as Promise<T>);
const post = (path: string, body: unknown) => fetch(`${server.url}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify(body) });

describe("speech recognition", () => {
  test("the status says it is not downloaded, in words, until it is", async () => {
    expect(await get<SpeechStatus>("/api/settings/speech")).toEqual({ ready: false, model: "small", detail: expect.stringContaining("not downloaded yet") });
  });

  test("the download job reports progress that only moves forward, and afterwards the status is ready", async () => {
    const marks: number[] = [];
    const off = server.app.bus.subscribe((e) => e.type === "job" && e.data.kind === "speech.fetch" && marks.push(e.data.progress));
    const res = await post("/api/jobs", { kind: "speech.fetch", input: {} });
    expect(res.status).toBe(202);
    const done = await server.app.runner.wait(((await res.json()) as { job: Job }).job.id);
    off();
    expect(done.state).toBe("succeeded");
    expect(done.result as SpeechFetchResult).toEqual({ model: "small" });
    expect(marks).toEqual([...marks].sort((a, b) => a - b));
    expect(Math.max(...marks)).toBeGreaterThan(0.9);
    expect(await get<SpeechStatus>("/api/settings/speech")).toEqual({ ready: true, model: "small", detail: null });
  });

  test("a download that fails fails the job with the reason, can be retried, and leaves speech not ready", async () => {
    fake.cached = false;
    fake.failWith = "Connection refused";
    const done = await server.app.runner.wait(((await (await post("/api/jobs", { kind: "speech.fetch", input: {} })).json()) as { job: Job }).job.id);
    expect(done).toMatchObject({ state: "failed", retryable: true, error: "Connection refused" });
    expect((await get<SpeechStatus>("/api/settings/speech")).ready).toBe(false);
    fake.failWith = null;
    server.app.runner.retry(done.id);
    expect((await server.app.runner.wait(done.id)).state).toBe("succeeded");
  });

  test("a download that claims success but did not fill the cache is a failure, not a silent pass", async () => {
    fake.cached = false;
    const original = speech.download;
    speech.download = async () => undefined;
    const done = await server.app.runner.wait(((await (await post("/api/jobs", { kind: "speech.fetch", input: {} })).json()) as { job: Job }).job.id);
    speech.download = original;
    expect(done.state).toBe("failed");
    expect(done.error).toContain("not downloaded yet");
  });

  test("the job takes no input and another origin cannot start it", async () => {
    expect((await post("/api/jobs", { kind: "speech.fetch", input: { model: "large" } })).status).toBe(400);
    const res = await fetch(`${server.url}/api/jobs`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ kind: "speech.fetch", input: {} }) });
    expect(res.status).toBe(403);
  });
});
