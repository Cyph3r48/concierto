/** The Settings routes, against a fake Ollama (no real model, no network, no real key). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job, LLMModelList, LLMModelLists, LLMSettings, LLMTestReport, MaestroLLMStatus, ProviderKeysStatus } from "../../../../../apps/studio/src/lib/contract.ts";
import { LLM_ROLES, parseLLMConfig } from "../../../../../packages/editor/src/llm-config.ts";
import { fakePi, OLLAMA_COM, routeOriginsTo } from "../../../../../packages/editor/test/fake-llm.ts";
import { createStudioServer, guardRequest, ROUTES, type StudioServerHandle } from "../../ui.ts";
import { redact } from "./settings.ts";

let root: string;
let server: StudioServerHandle;
let ollama: ReturnType<typeof Bun.serve>;
// A fake `pi` first on PATH for the whole file: the readiness check runs `pi`, and a test must never ask the real one about a real login.
const piPath = process.env.PATH;
const pi = fakePi();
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
  writeFileSync(join(pi.bin, "models.txt"), PI_MODELS);
  process.env.PATH = `${pi.bin}:${piPath}`;
  server = createStudioServer({ port: 0, projectsDir: join(root, "projects"), watch: false, dbPath: ":memory:", libraryDir: join(root, "library"), editsDir: join(root, "edits"), settingsFile: join(root, "data", "settings.json"), services: { models: async () => null } });
  // Readiness asks Ollama at the saved address, so aim it at the fake before any test asks.
  return fetch(`${server.url}/api/settings/llm`, { method: "PUT", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify({ ollama_host: `127.0.0.1:${ollama.port}`, ollama_connection: "direct" }) });
});
afterAll(async () => {
  process.env.PATH = piPath;
  await server.stop();
  ollama.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const origin = () => ({ origin: server.url });
const get = <T>(path: string) => fetch(`${server.url}${path}`).then((r) => r.json() as Promise<T>);
const send = (method: string, path: string, body: unknown, headers: Record<string, string> = origin()) => fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const put = (body: unknown) => send("PUT", "/api/settings/llm", body);
const useOllama = () => put({ ollama_host: `127.0.0.1:${ollama.port}` });
/** Every agent on one provider, as the page's "use one provider for every agent" sends it. `models` names the agents that get a model of their own. */
const everyone = (provider: string, models: Record<string, string | null> = {}) => ({ agents: Object.fromEntries(LLM_ROLES.map((r) => [r, { provider, model: models[r] ?? null }])) });
const report = async (body: unknown) => (await (await send("POST", "/api/settings/llm/test", body)).json()) as LLMTestReport;

describe("reading and changing the settings", () => {
  test("a fresh install shows Claude for every agent, every provider, no key, and what each provider needs", async () => {
    const s = await get<LLMSettings>("/api/settings/llm");
    expect(LLM_ROLES.map((r) => s.agents[r])).toEqual(LLM_ROLES.map((r) => ({ provider: "anthropic", model: { storyEditor: "claude-opus-5-5", cutter: "claude-sonnet-5-5", captioner: "claude-haiku-5-5", critic: "claude-opus-5-5" }[r], source: "default", env_var: null })));
    expect(s.providers.map((p) => p.id)).toEqual(["anthropic", "openai", "chatgpt", "ollama", "ollama-local", "pi"]);
    expect(s.providers.find((p) => p.id === "chatgpt")).toMatchObject({ label: "ChatGPT subscription", key: null, pi: "openai-codex", defaults: { storyEditor: "gpt-6.2-sol", cutter: "gpt-6.1-terra", captioner: "gpt-6-luna", critic: "gpt-6.2-sol" } });
    expect(s.providers.find((p) => p.id === "openai")!.blurb).toContain("For your ChatGPT plan, choose ChatGPT subscription.");
    expect(s.connections.keys).toEqual({ anthropic: null, openai: null, ollama: null });
    // Every provider is asked, used or not: no keys yet, a fake Pi signed in, a fake Ollama that has the local model.
    expect(Object.keys(s.readiness).sort()).toEqual(["anthropic", "chatgpt", "ollama", "ollama-local", "openai", "pi"]);
    expect(s.readiness.anthropic).toEqual({ ok: false, detail: "ANTHROPIC_API_KEY is not set" });
    expect(s.readiness.openai!.ok).toBe(false);
    expect(s.readiness.ollama!.detail).toContain("OLLAMA_API_KEY is not set");
    expect(s.readiness.chatgpt).toMatchObject({ ok: true, detail: expect.stringContaining("signed in to ChatGPT") });
    expect(s.readiness.pi!.ok).toBe(true);
    expect(s.readiness["ollama-local"]).toMatchObject({ ok: true, detail: expect.stringContaining("Ollama is up") });
  });

  test("a key is write-only: saved privately, never returned, clearable", async () => {
    const res = await put({ anthropic_key: KEY, ...everyone("anthropic") });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(KEY);
    const saved = JSON.parse(text) as LLMSettings;
    expect(saved.connections.keys.anthropic).toBe("saved");
    expect(saved.readiness.anthropic).toMatchObject({ ok: true });
    expect(JSON.stringify(await get("/api/settings/llm"))).not.toContain(KEY);
    expect(JSON.stringify(await get("/api/maestro/llm"))).not.toContain(KEY);
    expect(await get("/api/maestro/llm")).toMatchObject({ ok: true, providers: [{ provider: "anthropic", ok: true }] });

    const file = join(root, "data", "settings.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toContain(KEY);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ version: 2, llm: { connections: { anthropicKey: KEY }, agents: { critic: { provider: "anthropic" } } } });

    expect(((await (await put({ anthropic_key: null })).json()) as LLMSettings).connections.keys.anthropic).toBeNull();
    expect(readFileSync(file, "utf8")).not.toContain(KEY);
  });

  test("a bad change is refused with words and changes nothing", async () => {
    for (const body of [{ agents: { critic: { provider: "gemini" } } }, { anthropic_key: "short" }, { ollama_host: "10.0.0.5:11434" }, { agents: { critic: { provider: "ollama-local" } }, ollama_host: "http://u:p@127.0.0.1:1" }, { provider: "openai" }, { extra: 1 }]) {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error.length).toBeGreaterThan(10);
    }
    expect((await get<LLMSettings>("/api/settings/llm")).agents.critic.provider).toBe("anthropic");
    expect((await fetch(`${server.url}/api/settings/llm`, { method: "PUT", headers: { ...origin(), "content-type": "text/plain" }, body: "x" })).status).toBe(415);
  });

  test("each agent can be saved on its own provider, and the page and the editor read the same mix back", async () => {
    const res = await put({ agents: { storyEditor: { provider: "chatgpt", model: "gpt-6.2-sol" }, cutter: { provider: "ollama", model: "gpt-oss:120b" }, captioner: { provider: "ollama-local", model: "qwen3-vl:4b" }, critic: { provider: "anthropic", model: null } } });
    expect(res.status).toBe(200);
    const s = (await res.json()) as LLMSettings;
    expect(LLM_ROLES.map((r) => [s.agents[r].provider, s.agents[r].model, s.agents[r].source])).toEqual([["chatgpt", "gpt-6.2-sol", "saved"], ["ollama", "gpt-oss:120b", "saved"], ["ollama-local", "qwen3-vl:4b", "saved"], ["anthropic", "claude-opus-5-5", "saved"]]);
    expect(JSON.parse(readFileSync(join(root, "data", "settings.json"), "utf8")).llm.agents).toEqual({
      storyEditor: { provider: "chatgpt", model: "gpt-6.2-sol" }, cutter: { provider: "ollama", model: "gpt-oss:120b" }, captioner: { provider: "ollama-local", model: "qwen3-vl:4b" }, critic: { provider: "anthropic" },
    });
    // The Cutter (Ollama Cloud direct) has no key and the Critic (Claude) has none: both named, the other two ready.
    const status = await get<MaestroLLMStatus>("/api/maestro/llm");
    expect(status.agents.map((a) => [a.role, a.provider, a.ok])).toEqual([["storyEditor", "chatgpt", true], ["cutter", "ollama", false], ["captioner", "ollama-local", true], ["critic", "anthropic", false]]);
    expect(status.billing).toBe("per-call");
    expect(status.billing_label).toBe("ChatGPT subscription (plan limits), Ollama Cloud (plan limits), Local model (free, on this computer), Claude (billed per use)");
    await put(everyone("anthropic"));
  });

  test("an environment variable wins and the page is told which one", async () => {
    await put(everyone("openai"));
    const before = { llm: process.env.MAESTRO_LLM, cutter: process.env.MAESTRO_MODEL_CUTTER };
    process.env.MAESTRO_LLM = "pi";
    try {
      const s = await get<LLMSettings>("/api/settings/llm");
      expect(LLM_ROLES.map((r) => [s.agents[r].provider, s.agents[r].source, s.agents[r].env_var])).toEqual(LLM_ROLES.map(() => ["pi", "env", "MAESTRO_LLM"]));
    } finally {
      if (before.llm === undefined) delete process.env.MAESTRO_LLM;
      else process.env.MAESTRO_LLM = before.llm;
    }
    // One agent's own variable decides that agent alone.
    process.env.MAESTRO_MODEL_CUTTER = "chatgpt/gpt-6-luna";
    try {
      const s = await get<LLMSettings>("/api/settings/llm");
      expect(s.agents.cutter).toEqual({ provider: "chatgpt", model: "gpt-6-luna", source: "env", env_var: "MAESTRO_MODEL_CUTTER" });
      expect(s.agents.critic).toMatchObject({ provider: "openai", source: "saved" });
    } finally {
      delete process.env.MAESTRO_MODEL_CUTTER;
    }
    expect((await get<LLMSettings>("/api/settings/llm")).agents.critic).toMatchObject({ provider: "openai", source: "saved" });
    await put(everyone("anthropic"));
  });
});

describe("the model lists", () => {
  test("Ollama Cloud and the local model list different halves of the same server, with what each can do", async () => {
    expect((await useOllama()).status).toBe(200);
    // The saved connection is the Ollama app here, so Ollama Cloud's list is the app's hosted models.
    expect((await put({ ollama_connection: "local-app" })).status).toBe(200);
    const cloud = await get<LLMModelList>("/api/settings/llm/models?provider=ollama");
    expect(cloud.source).toBe("live");
    expect(cloud.models.map((m) => [m.id, m.vision])).toEqual([["gpt-oss:20b-cloud", false], ["kimi-k3.1-pro:cloud", true]]);
    expect(cloud.other_count).toBe(2);
    const local = await get<LLMModelList>("/api/settings/llm/models?provider=ollama-local");
    expect(local.models.map((m) => [m.id, m.vision, m.size])).toEqual([["qwen3-vl:4b", true, 3_300_000_000], ["llama3.2:1b", false, 1_300_000_000]]);
    await put({ ollama_connection: "direct" });
  });

  test("with no provider, every provider's list comes at once, so one picker can offer them all", async () => {
    await put({ ollama_connection: "local-app" });
    const all = await get<LLMModelLists>("/api/settings/llm/models");
    expect(Object.keys(all.lists).sort()).toEqual(["anthropic", "chatgpt", "ollama", "ollama-local", "openai", "pi"]);
    expect(all.lists.anthropic!.models.map((m) => m.id)).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(all.lists.openai!.models.map((m) => m.id)).toEqual(["gpt-5", "gpt-5-mini", "gpt-5-nano"]);
    expect(all.lists.chatgpt!.models.map((m) => m.id)).toEqual(["gpt-6-luna", "gpt-6.2-sol", "gpt-text-only"]);
    expect(all.lists.ollama!.models.map((m) => m.id)).toEqual(["gpt-oss:20b-cloud", "kimi-k3.1-pro:cloud"]);
    expect(all.lists["ollama-local"]!.models.map((m) => m.id)).toEqual(["qwen3-vl:4b", "llama3.2:1b"]);
    expect(all.lists.pi!.models).toHaveLength(5);
    expect(JSON.stringify(all)).toEqual(JSON.stringify({ lists: Object.fromEntries(await Promise.all(Object.keys(all.lists).map(async (p) => [p, await get(`/api/settings/llm/models?provider=${p}`)]))) }));
    await put({ ollama_connection: "direct" });
  });

  test("ollama.com is not asked for its models until a key connects it", async () => {
    const asked: string[] = [];
    const net = routeOriginsTo({ [OLLAMA_COM]: { url: `http://127.0.0.1:${ollama.port}` } });
    try {
      const list = await get<LLMModelList>("/api/settings/llm/models?provider=ollama");
      expect(list).toMatchObject({ provider: "ollama", models: [], error: expect.stringContaining("API key") });
      await get("/api/settings/llm/models");
      await get("/api/settings/llm");
      asked.push(...net.asked.filter((u) => u.startsWith("https://ollama.com")));
    } finally {
      net.restore();
    }
    expect(asked).toEqual([]);
  });

  test("Claude and OpenAI are fixed lists; an unreachable Ollama says so, in its own list only; an unknown provider is refused", async () => {
    expect((await get<LLMModelList>("/api/settings/llm/models?provider=openai")).models.map((m) => m.id)).toEqual(["gpt-5", "gpt-5-mini", "gpt-5-nano"]);
    await put({ ollama_host: "127.0.0.1:1" });
    const down = await get<LLMModelList>("/api/settings/llm/models?provider=ollama-local");
    expect(down.models).toEqual([]);
    expect(down.error).toContain("not reachable");
    const all = await get<LLMModelLists>("/api/settings/llm/models");
    expect(all.lists["ollama-local"]!.error).toContain("not reachable");
    expect(all.lists.openai!.error).toBeNull();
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
  test("the picker lists only openai-codex models, as bare ids, with what they can see; Pi's own card still lists every login", async () => {
    const chatgpt = await get<LLMModelList>("/api/settings/llm/models?provider=chatgpt");
    expect(chatgpt).toMatchObject({ source: "live", error: null });
    expect(chatgpt.models.map((m) => [m.id, m.vision])).toEqual([["gpt-6-luna", true], ["gpt-6.2-sol", true], ["gpt-text-only", false]]);
    const all = await get<LLMModelList>("/api/settings/llm/models?provider=pi");
    expect(all.models.map((m) => m.id)).toEqual(["anthropic/claude-opus-5", "openai-codex/gpt-6-luna", "openai-codex/gpt-6.2-sol", "openai-codex/gpt-text-only", "kimi-coding/k3"]);
  });

  test("a model id is saved bare, whether it arrives bare or with the Pi prefix, and the page reads it back bare", async () => {
    const s = (await (await put({ agents: { critic: { provider: "chatgpt", model: "openai-codex/gpt-6-sol" }, cutter: { provider: "chatgpt", model: "gpt-6-luna" } } })).json()) as LLMSettings;
    expect([s.agents.critic.model, s.agents.cutter.model]).toEqual(["gpt-6-sol", "gpt-6-luna"]);
    expect(JSON.parse(readFileSync(join(root, "data", "settings.json"), "utf8")).llm.agents).toMatchObject({ critic: { provider: "chatgpt", model: "gpt-6-sol" }, cutter: { provider: "chatgpt", model: "gpt-6-luna" } });
    await put(everyone("anthropic"));
  });

  test("readiness: signed in, then signed out with the instruction, and it can be asked before any agent uses it", async () => {
    const ready = await report({ provider: "chatgpt" });
    expect(ready).toMatchObject({ ok: true, results: [{ provider: "chatgpt", ok: true, detail: expect.stringContaining("signed in to ChatGPT") }] });
    expect(readFileSync(join(pi.bin, "auth.txt"), "utf8")).toContain("auth check --provider openai-codex --no-refresh");
    writeFileSync(join(pi.bin, "auth-reply.txt"), "not_ready\n");
    writeFileSync(join(pi.bin, "auth-reply-refresh.txt"), "not_ready\n");
    const out = await report({ provider: "chatgpt" });
    expect(out.ok).toBe(false);
    expect(out.results[0]!.detail).toContain('run "pi auth login openai-codex"');
    expect(out.detail).toContain("ChatGPT subscription: You are not signed in");
    // The settings page carries the same reading, for the card and for the agents' picker to disable it.
    const s = await get<LLMSettings>("/api/settings/llm");
    expect(s.readiness.chatgpt).toMatchObject({ ok: false, detail: expect.stringContaining("pi auth login openai-codex") });
    expect(s.agents.critic.provider).not.toBe("chatgpt");   // asking changed nothing
    expect((await send("POST", "/api/settings/llm/test", { provider: "gemini" })).status).toBe(400);
    expect((await send("POST", "/api/settings/llm/test", { provider: "chatgpt", call: true })).status).toBe(400);
    rmSync(join(pi.bin, "auth-reply.txt"));
    rmSync(join(pi.bin, "auth-reply-refresh.txt"));
  });
});

describe("Ollama Cloud direct to ollama.com", () => {
  // A stand-in for ollama.com: every request for that origin is sent here (the real address is never called), and what the key did is recorded.
  const OKEY = "ollama-route-key-0123456789";
  const CLOUD_TAGS = [
    { name: "gpt-oss:120b", capabilities: ["completion", "tools", "thinking"] },
    { name: "gpt-oss:20b", capabilities: ["completion", "tools", "thinking"] },
    { name: "kimi-k3.1-pro", capabilities: ["vision", "thinking", "completion", "tools"] },
    { name: "clef:27b", capabilities: ["decision", "vision"] },
  ];
  const auth: { path: string; authorization: string | null }[] = [];
  let cloud: ReturnType<typeof Bun.serve>;
  let net: ReturnType<typeof routeOriginsTo>;
  beforeAll(() => {
    cloud = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        auth.push({ path, authorization: req.headers.get("authorization") });
        if (path === "/api/tags") return Response.json({ models: CLOUD_TAGS });
        if (path === "/v1/chat/completions") return req.headers.get("authorization") === `Bearer ${OKEY}` ? Response.json({ choices: [{ message: { content: null, tool_calls: [{ function: { name: "submit", arguments: '{"ok":true}' } }] } }] }) : new Response("Unauthorized", { status: 401 });
        return new Response("nope", { status: 404 });
      },
    });
    net = routeOriginsTo({ [OLLAMA_COM]: { url: `http://127.0.0.1:${cloud.port}` } });
  });
  afterAll(() => {
    net.restore();
    cloud.stop(true);
  });

  test("choosing direct with a key: the key is write-only, the address is fixed, and ids read back bare", async () => {
    const res = await put({ ...everyone("ollama", { critic: "kimi-k3.1-pro:cloud" }), ollama_connection: "direct", ollama_key: OKEY });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(OKEY);
    const s = JSON.parse(text) as LLMSettings;
    expect(s.connections.ollama_connection).toEqual({ value: "direct", source: "saved" });
    expect(s.connections.keys.ollama).toBe("saved");
    expect(s.agents.critic).toMatchObject({ provider: "ollama", model: "kimi-k3.1-pro", source: "saved" });
    expect(s.agents.storyEditor).toMatchObject({ provider: "ollama", model: "gpt-oss:120b", source: "saved" });
    expect(s.readiness.ollama).toMatchObject({ ok: true });
    expect(s.providers.find((p) => p.id === "ollama")!.connections![0]!.address).toBe("https://ollama.com/v1");
    expect(JSON.stringify(await get("/api/maestro/llm"))).not.toContain(OKEY);
    expect(readFileSync(join(root, "data", "settings.json"), "utf8")).toContain(OKEY);
  });

  test("the picker lists ollama.com's models that call tools, marks vision, and sends no key to read the list", async () => {
    auth.length = 0;
    const l = await get<LLMModelList>("/api/settings/llm/models?provider=ollama");
    expect(l.models.map((m) => [m.id, m.vision])).toEqual([["gpt-oss:120b", false], ["gpt-oss:20b", false], ["kimi-k3.1-pro", true]]);
    expect(l.other_count).toBe(1);
    expect(auth).toEqual([{ path: "/api/tags", authorization: null }]);
    expect(net.asked).toContain("https://ollama.com/api/tags");
  });

  test("the readiness check says the key is set without sending it, and one tiny call sends it to ollama.com only", async () => {
    auth.length = 0;
    const ready = await report({});
    expect(ready).toMatchObject({ ok: true, results: [{ provider: "ollama", ok: true }] });
    expect(JSON.stringify(ready)).not.toContain(OKEY);
    expect(auth.every((a) => a.authorization === null)).toBe(true);
    const called = await report({ call: true });
    expect(called.results[0]!.call).toMatchObject({ ok: true, model: "gpt-oss:20b" });
    expect(auth.at(-1)).toEqual({ path: "/v1/chat/completions", authorization: `Bearer ${OKEY}` });
    expect(net.asked.filter((u) => !u.startsWith(server.url) && !u.startsWith("https://ollama.com/") && !u.startsWith(`http://127.0.0.1:${ollama.port}`))).toEqual([]);
  });

  test("a wrong key is reported without ever quoting it", async () => {
    await put({ ollama_key: "ollama-wrong-key-0123456789" });
    const called = await report({ call: true });
    expect(called.results[0]!.call).toMatchObject({ ok: false });
    expect(called.results[0]!.call!.detail).toContain("401");
    expect(JSON.stringify(called)).not.toContain("wrong-key");
    await put({ ollama_key: OKEY });
  });

  test("no key: not ready, with the reason, and the local-app choice keeps today's behaviour with no key sent", async () => {
    await put({ ollama_key: null });
    const none = await report({});
    expect(none.ok).toBe(false);
    expect(none.results[0]!.detail).toContain("OLLAMA_API_KEY");
    await put({ ollama_key: OKEY, ollama_connection: "local-app" });
    auth.length = 0;
    seen.length = 0;
    const app = await get<LLMModelList>("/api/settings/llm/models?provider=ollama");
    expect(app.models.map((m) => m.id)).toEqual(["gpt-oss:20b-cloud", "kimi-k3.1-pro:cloud"]);
    expect(auth).toEqual([]);
    expect(seen).toContain("GET /api/tags");
    expect((await get<LLMSettings>("/api/settings/llm")).agents.critic.model).toBe("kimi-k3.1-pro:cloud");
    await put({ ollama_connection: "direct" });
  });

  test("the server decides from the saved agents whether a live edit needs a dollar approval", async () => {
    const live = { kind: "edit-run", input: { brief: "x", footage: "f_000000000000", simulate: false } };
    const enqueue = (input: Record<string, unknown> = {}) => send("POST", "/api/jobs", { ...live, input: { ...live.input, ...input } });
    for (const [provider, billing] of [["anthropic", "per-call"], ["ollama", "plan"], ["ollama-local", "free"], ["chatgpt", "plan"], ["pi", "plan"], ["openai", "per-call"]] as const) {
      await put(everyone(provider));
      expect(await get("/api/maestro/llm")).toMatchObject({ billing });
      const res = await enqueue();
      if (billing === "per-call") {
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toContain("paid model");
        expect((await enqueue({ approved_usd: 2 })).status).toBe(202);
      } else {
        expect(res.status).toBe(202);
      }
    }
    // One per-call agent among plan agents makes the whole edit per-call.
    await put({ agents: { critic: { provider: "anthropic" }, storyEditor: { provider: "chatgpt" }, cutter: { provider: "ollama" }, captioner: { provider: "ollama-local" } } });
    expect(await get("/api/maestro/llm")).toMatchObject({ billing: "per-call" });
    expect((await enqueue()).status).toBe(400);
    await put(everyone("ollama-local"));
  });
});

describe("test connection", () => {
  test("a local model that is not downloaded is not ready and the check calls no model", async () => {
    await put(everyone("ollama-local", { storyEditor: "llama3.2:1b", cutter: "llama3.2:1b", captioner: "llama3.2:1b", critic: "gone:1b" }));
    seen.length = 0;
    const r = await report({});
    expect(r.ok).toBe(false);
    expect(r.results).toMatchObject([{ provider: "ollama-local", ok: false, missing: ["gone:1b"] }]);
    expect(r.detail).toContain("Local model:");
    expect(seen).toEqual(["GET /api/tags"]);
  });

  test("one tiny real call goes to the cheapest agent's model and reports how it went", async () => {
    await put(everyone("ollama-local", { storyEditor: "qwen3-vl:4b", cutter: "qwen3-vl:4b", captioner: "qwen3-vl:4b", critic: "qwen3-vl:4b" }));
    seen.length = 0;
    const ok = (await report({ call: true })).results[0]!;
    expect(ok).toMatchObject({ ok: true, call: { ok: true, model: "qwen3-vl:4b" } });
    expect(seen).toContain("POST /v1/chat/completions");

    state.chat = "plain";
    const bad = (await report({ call: true })).results[0]!;
    state.chat = "ok";
    expect(bad.ok).toBe(true);
    expect(bad.call).toMatchObject({ ok: false, model: "qwen3-vl:4b" });
    expect(bad.call!.detail.length).toBeGreaterThan(5);
  });

  test("agents on two providers are each checked once and each gets one tiny call as its own agent, with its own model", async () => {
    const fake = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/api/tags") return Response.json({ models: [{ name: "gpt-oss:20b" }] });
        if (path === "/v1/chat/completions") {
          calledAs.push({ model: ((await req.json()) as { model: string }).model, authorization: req.headers.get("authorization") });
          return Response.json({ choices: [{ message: { content: null, tool_calls: [{ function: { name: "submit", arguments: '{"ok":true}' } }] } }] });
        }
        return new Response("nope", { status: 404 });
      },
    });
    const calledAs: { model: string; authorization: string | null }[] = [];
    const net = routeOriginsTo({ [OLLAMA_COM]: { url: `http://127.0.0.1:${fake.port}` } });
    try {
      await put({ ollama_key: "ollama-mix-key-0123456789" });
      await put({ agents: { storyEditor: { provider: "ollama", model: "gpt-oss:20b" }, cutter: { provider: "ollama", model: "gpt-oss:20b" }, captioner: { provider: "ollama-local", model: "qwen3-vl:4b" }, critic: { provider: "ollama-local", model: "qwen3-vl:4b" } } });
      seen.length = 0;
      const r = await report({ call: true });
      expect(r.ok).toBe(true);
      expect(r.results.map((x) => [x.provider, x.ok, x.call?.model])).toEqual([["ollama", true, "gpt-oss:20b"], ["ollama-local", true, "qwen3-vl:4b"]]);
      // Ollama Cloud's call went to ollama.com (the fake), keyed; the local model's went to the app, with no key.
      expect(calledAs).toEqual([{ model: "gpt-oss:20b", authorization: "Bearer ollama-mix-key-0123456789" }]);
      expect(seen.filter((x) => x === "POST /v1/chat/completions")).toHaveLength(1);
    } finally {
      net.restore();
      fake.stop(true);
      await put({ ollama_key: null });
    }
  });

  test("a provider with no key fails the check with the reason and makes no call", async () => {
    await put(everyone("openai"));
    const r = await report({ call: true });
    expect(r).toMatchObject({ ok: false, results: [{ provider: "openai", ok: false, detail: "OPENAI_API_KEY is not set" }] });
    expect(r.results[0]!.call).toBeUndefined();
    expect(r.detail).toBe("OpenAI: OPENAI_API_KEY is not set");
    expect((await send("POST", "/api/settings/llm/test", { call: "yes" })).status).toBe(400);
    await put(everyone("ollama-local"));
  });

  test("settings that cannot run are reported in words, with no provider checked", async () => {
    const before = process.env.OLLAMA_CLOUD_VIA;
    await put(everyone("ollama"));
    process.env.OLLAMA_CLOUD_VIA = "sideways";
    try {
      expect(await report({})).toMatchObject({ ok: false, results: [], detail: expect.stringContaining("OLLAMA_CLOUD_VIA") });
      const s = await get<LLMSettings>("/api/settings/llm");
      expect(s.config_error).toContain("OLLAMA_CLOUD_VIA");
      expect(Object.values(s.readiness).every((r) => !r.ok)).toBe(true);
    } finally {
      if (before === undefined) delete process.env.OLLAMA_CLOUD_VIA;
      else process.env.OLLAMA_CLOUD_VIA = before;
      await put(everyone("ollama-local"));
    }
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
    const body = { ...everyone("ollama"), ollama_host: "http://127.0.0.1:1", anthropic_key: "sk-evil-0123456789" };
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
  const config = parseLLMConfig({ MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: "sk-openai-route-0123456789", MAESTRO_MODEL_CRITIC: "openai/gpt-5" });
  expect(redact(`401 invalid x-api-key ${KEY}\n  for ${KEY}`, config)).toBe("401 invalid x-api-key [key] for [key]");
  expect(redact("Bearer sk-openai-route-0123456789 refused", config)).toBe("Bearer [key] refused");   // any provider's key, not just the one that failed
  expect(redact("plain", parseLLMConfig({ MAESTRO_LLM: "pi" }))).toBe("plain");
});

describe("Studio provider keys", () => {
  const VIDLAB = "DUMMY-VIDLAB-0123456789";
  const start = (name: string, keyEnv: (n: string) => string | undefined = () => undefined) =>
    createStudioServer({ port: 0, projectsDir: join(root, `${name}-projects`), watch: false, libraryDir: join(root, `${name}-library`), editsDir: join(root, `${name}-edits`), settingsFile: join(root, `${name}.json`), services: { keyEnv } });
  const put = (s: StudioServerHandle, body: unknown, origin = s.url) => fetch(`${s.url}/api/settings/providers`, { method: "PUT", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });

  test("saved, reported without the key, used by the client, and removed", async () => {
    const s = start("providers");
    try {
      expect(await (await fetch(`${s.url}/api/settings/providers`)).json()).toEqual({ keys: { vidlab: null, apify: null, elevenlabs: null, youtube: null }, problem: null } satisfies ProviderKeysStatus);
      const saved = await put(s, { vidlab: VIDLAB });
      const text = await saved.text();
      expect(saved.status).toBe(200);
      expect(text).not.toContain(VIDLAB);
      expect(JSON.parse(text).keys).toEqual({ vidlab: "saved", apify: null, elevenlabs: null, youtube: null });
      expect(s.app.settings.providerKeys().vidlab).toBe(VIDLAB);
      expect(statSync(join(root, "providers.json")).mode & 0o777).toBe(0o600);
      expect((await (await put(s, { vidlab: null })).json()).keys.vidlab).toBeNull();
    } finally {
      await s.stop();
    }
  });

  test("a variable the owner set wins and is said to", async () => {
    const s = start("providers-env", (n) => (n === "APIFY_TOKEN" ? "DUMMY-APIFY-0123456789" : undefined));
    try {
      const text = await (await fetch(`${s.url}/api/settings/providers`)).text();
      expect(JSON.parse(text).keys).toEqual({ vidlab: null, apify: "env", elevenlabs: null, youtube: null });
      expect(text).not.toContain("DUMMY");
    } finally {
      await s.stop();
    }
  });

  test("another site, an unknown field, a malformed key and an unreadable file are refused, and no answer quotes the key", async () => {
    const s = start("providers-bad");
    try {
      expect((await put(s, { vidlab: VIDLAB }, "https://evil.example")).status).toBe(403);
      expect((await put(s, { openai: VIDLAB })).status).toBe(400);
      const bad = await put(s, { vidlab: "has a space in it" });
      expect(bad.status).toBe(400);
      expect(await bad.text()).not.toContain("has a space");
      expect(s.app.settings.providerKeys()).toEqual({});
      writeFileSync(join(root, "providers-bad.json"), "{ broken");
      expect((await put(s, { vidlab: VIDLAB })).status).toBe(409);
      expect(readFileSync(join(root, "providers-bad.json"), "utf8")).toBe("{ broken");
      expect((await (await fetch(`${s.url}/api/settings/providers`)).json()).problem).toContain("not valid JSON");
    } finally {
      await s.stop();
    }
  });
});
