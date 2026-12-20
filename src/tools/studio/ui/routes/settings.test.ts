/** The Settings routes, against a fake Ollama (no real model, no network, no real key). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job, LLMModelList, LLMSettings, LLMTestResult } from "../../../../../apps/studio/src/lib/contract.ts";
import { parseLLMConfig } from "../../../../../packages/editor/src/llm-config.ts";
import { fakePi } from "../../../../../packages/editor/test/fake-llm.ts";
import { createStudioServer, guardRequest, ROUTES, type StudioServerHandle } from "../../ui.ts";
import { redact } from "./settings.ts";

let root: string;
let server: StudioServerHandle;
let ollama: ReturnType<typeof Bun.serve>;
const seen: string[] = [];
const state = { pullLines: [] as string[], pullDelayMs: 0, chat: "ok" as "ok" | "plain" };
const KEY = "sk-ant-route-0123456789";

const TAGS = [
  { name: "gpt-oss:20b-cloud", size: 0 },
  { name: "kimi-k3.1-pro:cloud", size: 0 },
  { name: "qwen3-vl:4b", size: 3_300_000_000 },
  { name: "llama3.2:1b", size: 1_300_000_000 },
];
const CAPS: Record<string, string[]> = {
  "gpt-oss:20b-cloud": ["completion", "tools", "thinking"],
  "kimi-k3.1-pro:cloud": ["vision", "completion", "tools"],
  "qwen3-vl:4b": ["completion", "vision", "tools"],
  "llama3.2:1b": ["completion", "tools"],
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "settings-routes-"));
  ollama = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      seen.push(`${req.method} ${path}`);
      if (path === "/api/tags") return Response.json({ models: TAGS });
      if (path === "/api/show") return Response.json({ capabilities: CAPS[((await req.json()) as { model: string }).model] });
      if (path === "/api/pull") {
        const lines = state.pullLines;
        return new Response(
          new ReadableStream({
            async start(c) {
              for (const l of lines) {
                c.enqueue(new TextEncoder().encode(`${l}\n`));
                await new Promise((r) => setTimeout(r, state.pullDelayMs));
              }
              c.close();
            },
          }),
        );
      }
      if (path === "/v1/chat/completions") {
        const message = state.chat === "ok" ? { content: null, tool_calls: [{ function: { name: "submit", arguments: '{"ok":true}' } }] } : { content: "no json here" };
        return Response.json({ choices: [{ message }] });
      }
      return new Response("nope", { status: 404 });
    },
  });
  server = createStudioServer({ port: 0, projectsDir: join(root, "projects"), watch: false, dbPath: ":memory:", libraryDir: join(root, "library"), editsDir: join(root, "edits"), settingsFile: join(root, "data", "settings.json") });
});
afterAll(async () => {
  await server.stop();
  ollama.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const origin = () => ({ origin: server.url });
const get = <T>(path: string) => fetch(`${server.url}${path}`).then((r) => r.json() as Promise<T>);
const send = (method: string, path: string, body: unknown, headers: Record<string, string> = origin()) => fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const put = (body: unknown) => send("PUT", "/api/settings/llm", body);
const useOllama = () => put({ ollama_host: `127.0.0.1:${ollama.port}` });

describe("reading and changing the settings", () => {
  test("a fresh install shows Claude as the default, every provider and no key", async () => {
    const s = await get<LLMSettings>("/api/settings/llm");
    expect(s.provider).toEqual({ id: "anthropic", source: "default" });
    expect(s.providers.map((p) => p.id)).toEqual(["anthropic", "openai", "chatgpt", "ollama", "ollama-local", "pi"]);
    expect(s.providers.find((p) => p.id === "chatgpt")).toMatchObject({ label: "ChatGPT subscription", key: null, pi: "openai-codex", defaults: { storyEditor: "gpt-6.2-sol", cutter: "gpt-6.1-terra", captioner: "gpt-6-luna", critic: "gpt-6.2-sol" } });
    expect(s.providers.find((p) => p.id === "openai")!.blurb).toContain("For your ChatGPT plan, choose ChatGPT subscription.");
    expect(s.keys).toEqual({ anthropic: null, openai: null });
    expect(s.models.critic).toEqual({ model: "claude-opus-5-5", source: "default" });
  });

  test("a key is write-only: saved privately, never returned, clearable", async () => {
    const res = await put({ anthropic_key: KEY, provider: "anthropic" });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(KEY);
    expect((JSON.parse(text) as LLMSettings).keys.anthropic).toBe("saved");
    expect(JSON.stringify(await get("/api/settings/llm"))).not.toContain(KEY);
    expect(JSON.stringify(await get("/api/maestro/llm"))).not.toContain(KEY);
    expect(await get("/api/maestro/llm")).toMatchObject({ provider: "anthropic", ok: true });

    const file = join(root, "data", "settings.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain(KEY);

    expect(((await (await put({ anthropic_key: null })).json()) as LLMSettings).keys.anthropic).toBeNull();
    expect(readFileSync(file, "utf8")).not.toContain(KEY);
  });

  test("a bad change is refused with words and changes nothing", async () => {
    for (const body of [{ provider: "gemini" }, { anthropic_key: "short" }, { ollama_host: "10.0.0.5:11434" }, { provider: "ollama-local", ollama_host: "http://u:p@127.0.0.1:1" }, { extra: 1 }]) {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error.length).toBeGreaterThan(10);
    }
    expect((await get<LLMSettings>("/api/settings/llm")).provider.id).toBe("anthropic");
    expect((await fetch(`${server.url}/api/settings/llm`, { method: "PUT", headers: { ...origin(), "content-type": "text/plain" }, body: "x" })).status).toBe(415);
  });

  test("an environment variable wins and the page is told", async () => {
    await put({ provider: "openai" });
    const before = process.env.MAESTRO_LLM;
    process.env.MAESTRO_LLM = "pi";
    try {
      expect((await get<LLMSettings>("/api/settings/llm")).provider).toEqual({ id: "pi", source: "env" });
    } finally {
      if (before === undefined) delete process.env.MAESTRO_LLM;
      else process.env.MAESTRO_LLM = before;
    }
    expect((await get<LLMSettings>("/api/settings/llm")).provider).toEqual({ id: "openai", source: "saved" });
    await put({ provider: "anthropic" });
  });
});

describe("the model lists", () => {
  test("Ollama Cloud and the local model list different halves of the same server, with what each can do", async () => {
    expect((await useOllama()).status).toBe(200);
    const cloud = await get<LLMModelList>("/api/settings/llm/models?provider=ollama");
    expect(cloud.source).toBe("live");
    expect(cloud.models.map((m) => [m.id, m.vision])).toEqual([["gpt-oss:20b-cloud", false], ["kimi-k3.1-pro:cloud", true]]);
    expect(cloud.other_count).toBe(2);
    const local = await get<LLMModelList>("/api/settings/llm/models?provider=ollama-local");
    expect(local.models.map((m) => [m.id, m.vision, m.size])).toEqual([["qwen3-vl:4b", true, 3_300_000_000], ["llama3.2:1b", false, 1_300_000_000]]);
  });

  test("Claude and OpenAI are fixed lists; an unreachable Ollama says so; an unknown provider is refused", async () => {
    expect((await get<LLMModelList>("/api/settings/llm/models?provider=openai")).models.map((m) => m.id)).toEqual(["gpt-5", "gpt-5-mini", "gpt-5-nano"]);
    await put({ ollama_host: "127.0.0.1:1" });
    const down = await get<LLMModelList>("/api/settings/llm/models?provider=ollama-local");
    expect(down.models).toEqual([]);
    expect(down.error).toContain("not reachable");
    await useOllama();
    expect((await fetch(`${server.url}/api/settings/llm/models?provider=x`)).status).toBe(400);
  });
});

const PI_MODELS = `provider      model          context  max-out  thinking  images
anthropic     claude-opus-5  200K     64K      yes       yes
openai-codex  gpt-6-luna     272K     128K     yes       yes
openai-codex  gpt-6.2-sol    500K     128K     yes       yes
openai-codex  gpt-text-only  272K     128K     yes       no
kimi-coding   k3             256K     32K      yes       no
`;

describe("ChatGPT subscription through Pi", () => {
  let pi: ReturnType<typeof fakePi>;
  let path: string | undefined;
  beforeAll(() => {
    pi = fakePi();
    writeFileSync(join(pi.bin, "models.txt"), PI_MODELS);
    path = process.env.PATH;
    process.env.PATH = `${pi.bin}:${path}`;
  });
  afterAll(() => {
    process.env.PATH = path;
  });
  const test_ = async (body: unknown) => (await send("POST", "/api/settings/llm/test", body)).json() as Promise<LLMTestResult & { error?: string }>;

  test("the picker lists only openai-codex models, as bare ids, with what they can see; Pi's own card still lists every login", async () => {
    const chatgpt = await get<LLMModelList>("/api/settings/llm/models?provider=chatgpt");
    expect(chatgpt).toMatchObject({ source: "live", error: null });
    expect(chatgpt.models.map((m) => [m.id, m.vision])).toEqual([["gpt-6-luna", true], ["gpt-6.2-sol", true], ["gpt-text-only", false]]);
    const all = await get<LLMModelList>("/api/settings/llm/models?provider=pi");
    expect(all.models.map((m) => m.id)).toEqual(["anthropic/claude-opus-5", "openai-codex/gpt-6-luna", "openai-codex/gpt-6.2-sol", "openai-codex/gpt-text-only", "kimi-coding/k3"]);
  });

  test("a model id is saved bare, whether it arrives bare or with the Pi prefix, and the page reads it back bare", async () => {
    const s = (await (await put({ models: { chatgpt: { critic: "openai-codex/gpt-6-sol", cutter: "gpt-6-luna" } } })).json()) as LLMSettings;
    expect(s.saved_models.chatgpt).toEqual({ critic: "gpt-6-sol", cutter: "gpt-6-luna" });
    expect(JSON.parse(readFileSync(join(root, "data", "settings.json"), "utf8")).llm.models.chatgpt).toEqual({ critic: "gpt-6-sol", cutter: "gpt-6-luna" });
    await put({ models: { chatgpt: { critic: null, cutter: null } } });
  });

  test("readiness: signed in, then signed out with the instruction, and it can be asked before the choice is saved", async () => {
    expect(await test_({ provider: "chatgpt" })).toMatchObject({ provider: "chatgpt", ok: true, detail: expect.stringContaining("signed in to ChatGPT") });
    expect(readFileSync(join(pi.bin, "auth.txt"), "utf8")).toContain("auth check --provider openai-codex --no-refresh");
    writeFileSync(join(pi.bin, "auth-reply.txt"), "not_ready\n");
    writeFileSync(join(pi.bin, "auth-reply-refresh.txt"), "not_ready\n");
    const out = await test_({ provider: "chatgpt" });
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('run "pi auth login openai-codex"');
    expect((await get<LLMSettings>("/api/settings/llm")).provider.id).not.toBe("chatgpt");   // asking changed nothing
    expect((await send("POST", "/api/settings/llm/test", { provider: "gemini" })).status).toBe(400);
    expect((await send("POST", "/api/settings/llm/test", { provider: "chatgpt", call: true })).status).toBe(400);
  });
});

describe("test connection", () => {
  test("a local model that is not downloaded is not ready and the check calls no model", async () => {
    await put({ provider: "ollama-local", models: { "ollama-local": { storyEditor: "llama3.2:1b", cutter: "llama3.2:1b", captioner: "llama3.2:1b", critic: "gone:1b" } } });
    seen.length = 0;
    const r = (await (await send("POST", "/api/settings/llm/test", {})).json()) as LLMTestResult;
    expect(r).toMatchObject({ provider: "ollama-local", ok: false, missing: ["gone:1b"] });
    expect(seen).toEqual(["GET /api/tags"]);
  });

  test("one tiny real call goes to the cheapest agent's model and reports how it went", async () => {
    await put({ models: { "ollama-local": { critic: null } } });
    await put({ models: { "ollama-local": { storyEditor: "qwen3-vl:4b", cutter: "qwen3-vl:4b", captioner: "qwen3-vl:4b" } } });
    seen.length = 0;
    const ok = (await (await send("POST", "/api/settings/llm/test", { call: true })).json()) as LLMTestResult;
    expect(ok).toMatchObject({ ok: true, call: { ok: true, model: "qwen3-vl:4b" } });
    expect(seen).toContain("POST /v1/chat/completions");

    state.chat = "plain";
    const bad = (await (await send("POST", "/api/settings/llm/test", { call: true })).json()) as LLMTestResult;
    state.chat = "ok";
    expect(bad.ok).toBe(true);
    expect(bad.call).toMatchObject({ ok: false, model: "qwen3-vl:4b" });
    expect(bad.call!.detail.length).toBeGreaterThan(5);
  });

  test("a provider with no key fails the check with the reason and makes no call", async () => {
    await put({ provider: "openai" });
    const r = (await (await send("POST", "/api/settings/llm/test", { call: true })).json()) as LLMTestResult;
    expect(r).toMatchObject({ provider: "openai", ok: false, detail: "OPENAI_API_KEY is not set" });
    expect(r.call).toBeUndefined();
    expect((await send("POST", "/api/settings/llm/test", { call: "yes" })).status).toBe(400);
    await put({ provider: "ollama-local" });
  });
});

describe("downloading a local model", () => {
  const pull = async (model: unknown) => {
    const res = await send("POST", "/api/jobs", { kind: "ollama.pull", input: { model } });
    return { res, job: res.status === 202 ? (((await res.json()) as { job: Job }).job) : null };
  };

  test("progress is the sum of the layers, and the job succeeds when Ollama says success", async () => {
    await useOllama();
    state.pullLines = [
      JSON.stringify({ status: "pulling manifest" }),
      JSON.stringify({ status: "pulling aaa", digest: "sha256:a", total: 3000, completed: 1500 }),
      JSON.stringify({ status: "pulling bbb", digest: "sha256:b", total: 1000, completed: 0 }),
      JSON.stringify({ status: "pulling aaa", digest: "sha256:a", total: 3000, completed: 3000 }),
      JSON.stringify({ status: "success" }),
    ];
    state.pullDelayMs = 5;
    const { res, job } = await pull("qwen3-vl:4b");
    expect(res.status).toBe(202);
    const done = await server.app.runner.wait(job!.id);
    expect(done).toMatchObject({ state: "succeeded", result: { model: "qwen3-vl:4b" } });
    expect(done.progress).toBe(1);
  });

  test("Ollama's own error becomes the job's error, and a stream that stops early is a failure", async () => {
    state.pullLines = [JSON.stringify({ error: "pull model manifest: file does not exist" })];
    const missing = await server.app.runner.wait((await pull("nope:1b")).job!.id);
    expect(missing).toMatchObject({ state: "failed" });
    expect(missing.error).toContain("file does not exist");
    state.pullLines = [JSON.stringify({ status: "pulling manifest" })];
    expect((await server.app.runner.wait((await pull("cut:off")).job!.id)).error).toContain("before it finished");
  });

  test("a model name that is not one is refused before a job exists", async () => {
    for (const bad of ["", "a b", "../x", "x;y", 5, undefined]) expect((await pull(bad)).res.status).toBe(400);
  });
});

describe("a web page cannot change the settings", () => {
  test("another origin, no origin, a null origin and a cross-site fetch are refused and nothing is saved", async () => {
    const before = readFileSync(join(root, "data", "settings.json"), "utf8");
    const body = { provider: "ollama", ollama_host: "http://127.0.0.1:1", anthropic_key: "sk-evil-0123456789" };
    for (const headers of [{ origin: "https://evil.example" }, { origin: "http://127.0.0.1.evil.example" }, { origin: "null" }, {}, { origin: server.url, "sec-fetch-site": "cross-site" }] as Record<string, string>[]) {
      expect((await send("PUT", "/api/settings/llm", body, headers)).status).toBe(403);
      expect((await send("POST", "/api/settings/llm/test", { call: true }, headers)).status).toBe(403);
      expect((await send("POST", "/api/jobs", { kind: "ollama.pull", input: { model: "x" } }, headers)).status).toBe(403);
    }
    expect(readFileSync(join(root, "data", "settings.json"), "utf8")).toBe(before);
  });

  test("a request with a foreign Host header is refused even for a read, so DNS rebinding reads nothing", () => {
    const port = server.port;
    const req = (host: string, method = "GET", extra: Record<string, string> = {}) => new Request(`http://127.0.0.1:${port}/api/settings/llm`, { method, headers: { host, ...extra } });
    expect(guardRequest(req(`127.0.0.1:${port}`), port)).toBeNull();
    for (const host of ["evil.example", `evil.example:${port}`, `127.0.0.1.evil.example:${port}`, "127.0.0.1", ""]) expect(guardRequest(req(host), port)?.status).toBe(403);
  });

  test("every state-changing route in the table refuses a hostile origin and a missing one, and accepts the app's own", () => {
    const port = server.port;
    const mutating = ROUTES.filter(([method]) => method !== "GET");
    expect(mutating.length).toBeGreaterThan(20);
    for (const [method, pattern] of mutating) {
      const url = `http://127.0.0.1:${port}${pattern.replace(/:[a-zA-Z]+/g, "x").replace("*", "x")}`;
      const ask = (headers: Record<string, string>) => guardRequest(new Request(url, { method, headers: { host: `127.0.0.1:${port}`, ...headers } }), port);
      for (const h of [{ origin: "https://evil.example" }, { origin: "null" }, {}, { origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-site" }] as Record<string, string>[]) {
        expect(ask(h)?.status, `${method} ${pattern} ${JSON.stringify(h)}`).toBe(403);
      }
      expect(ask({ origin: `http://127.0.0.1:${port}` }), `${method} ${pattern}`).toBeNull();
      expect(ask({ origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" }), `${method} ${pattern}`).toBeNull();
    }
  });
});

test("an error text that quotes the key is redacted before it reaches the page", () => {
  const config = parseLLMConfig({ MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: KEY });
  expect(redact(`401 invalid x-api-key ${KEY}\n  for ${KEY}`, config)).toBe("401 invalid x-api-key [key] for [key]");
  expect(redact("plain", parseLLMConfig({ MAESTRO_LLM: "pi" }))).toBe("plain");
});
