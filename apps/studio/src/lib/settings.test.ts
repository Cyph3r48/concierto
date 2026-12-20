import { describe, expect, test } from "bun:test";
import type { Job, LLMModelList, LLMSettings } from "./contract.ts";
import { parseRoute } from "./router.ts";
import { connectionOf, defaultsOf, draftFor, patchFromDraft, pullFor, sightOf } from "./settings.ts";

const settings = (over: Partial<LLMSettings> = {}): LLMSettings => ({
  providers: [],
  provider: { id: "anthropic", source: "default" },
  models: { storyEditor: { model: "claude-opus-5-5", source: "default" }, cutter: { model: "claude-sonnet-5-5", source: "default" }, captioner: { model: "claude-haiku-5-5", source: "default" }, critic: { model: "claude-opus-5-5", source: "default" } },
  saved_models: {},
  ollama_host: { value: "http://127.0.0.1:11434", source: "default", loopback: true },
  ollama_connection: { value: "direct", source: "default" },
  keys: { anthropic: null, openai: null, ollama: null },
  config_error: null,
  file: null,
  machine: { memory_gb: 15, free_gb: 4, cpus: 8 },
  ...over,
});

describe("saving the draft", () => {
  test("an untouched draft sends nothing", () => {
    const s = settings();
    expect(patchFromDraft(s, draftFor(s, s.provider.id))).toEqual({});
  });

  test("a changed provider, one agent's model, a key and a host are sent; a cleared model is null", () => {
    const s = settings({ saved_models: { ollama: { critic: "kimi-k3.1-pro:cloud", cutter: "x:cloud" } } });
    const d = { ...draftFor(s, "ollama"), host: "10.0.0.5:11434", allowRemote: true, anthropicKey: " sk-ant-0123456789 " };
    d.models.critic = "";
    d.models.captioner = "gpt-oss:20b-cloud";
    expect(patchFromDraft(s, d)).toEqual({
      provider: "ollama",
      models: { ollama: { critic: null, captioner: "gpt-oss:20b-cloud" } },
      ollama_host: "10.0.0.5:11434",
      allow_remote_host: true,
      anthropic_key: "sk-ant-0123456789",
    });
  });

  test("what the environment sets is never sent", () => {
    const s = settings({
      provider: { id: "openai", source: "env" },
      models: { storyEditor: { model: "gpt-5", source: "env" }, cutter: { model: "gpt-5", source: "env" }, captioner: { model: "gpt-5", source: "env" }, critic: { model: "gpt-5", source: "env" } },
      keys: { anthropic: null, openai: "env", ollama: null },
      ollama_host: { value: "http://127.0.0.1:1", source: "env", loopback: true },
    });
    const d = { ...draftFor(s, "openai"), provider: "pi", host: "x:1", openaiKey: "sk-0123456789" };
    d.models.critic = "gpt-5-mini";
    expect(patchFromDraft(s, { ...d, provider: "openai" })).toEqual({});
  });
});

describe("Ollama Cloud's two connections", () => {
  const defaults = (critic: string) => ({ storyEditor: "gpt-oss:120b", cutter: "gpt-oss:120b", captioner: "gpt-oss:20b", critic });
  const info = {
    id: "ollama", label: "Ollama Cloud", blurb: "", billing: "plan" as const, key: null, ollama: "cloud" as const, pi: null, known: [], recommend: [],
    defaults: defaults("kimi-k3.1-pro"),
    connections: [
      { id: "direct" as const, label: "Direct", address: "https://ollama.com/v1", key: "ollama" as const, defaults: defaults("kimi-k3.1-pro") },
      { id: "local-app" as const, label: "App", address: null, key: null, defaults: defaults("kimi-k3.1-pro:cloud") },
    ],
  };

  test("the connection in force decides the key field and the defaults shown", () => {
    const direct = settings();
    expect(connectionOf(info, direct)).toMatchObject({ id: "direct", key: "ollama", address: "https://ollama.com/v1" });
    expect(defaultsOf(info, direct).critic).toBe("kimi-k3.1-pro");
    const app = settings({ ollama_connection: { value: "local-app", source: "saved" } });
    expect(connectionOf(info, app)).toMatchObject({ id: "local-app", key: null });
    expect(defaultsOf(info, app).critic).toBe("kimi-k3.1-pro:cloud");
    expect(connectionOf({ ...info, connections: null }, direct)).toBeNull();
  });

  test("a typed Ollama key is sent, unless the environment sets it", () => {
    const s = settings({ provider: { id: "ollama", source: "default" } });
    expect(patchFromDraft(s, { ...draftFor(s, "ollama"), ollamaKey: " ollama-key-0123456789 " })).toEqual({ ollama_key: "ollama-key-0123456789" });
    const env = settings({ keys: { anthropic: null, openai: null, ollama: "env" } });
    expect(patchFromDraft(env, { ...draftFor(env, "anthropic"), ollamaKey: "ollama-key-0123456789" })).toEqual({});
  });
});

describe("what a model can see", () => {
  const list: LLMModelList = { provider: "ollama-local", source: "live", error: null, other_count: 0, models: [{ id: "qwen3-vl:4b", vision: true, tools: true, size: 1 }, { id: "llama3.2:1b", vision: false, tools: true, size: 1 }, { id: "odd", vision: null, tools: null, size: 1 }] };
  test("yes, no, unknown, and not installed", () => {
    expect(sightOf(list, "qwen3-vl:4b")).toEqual({ sees: true });
    expect(sightOf(list, "llama3.2:1b")).toMatchObject({ sees: false });
    expect(sightOf(list, "odd").sees).toBeNull();
    expect(sightOf(list, "gone:1b")).toMatchObject({ sees: null, why: expect.stringContaining("not downloaded") });
    expect(sightOf(null, "x").sees).toBeNull();
    expect(sightOf(list, null).sees).toBeNull();
  });
});

describe("downloads", () => {
  const job = (id: string, state: Job["state"], created_at: string, model = "qwen3-vl:4b"): Job => ({ id, kind: "ollama.pull", state, created_at, input: { model } }) as Job;
  test("the running one wins, else the latest, and other models' downloads are not mine", () => {
    const jobs = [job("a", "failed", "2026-01-01"), job("b", "succeeded", "2026-01-02"), job("c", "running", "2026-01-00"), job("d", "running", "2026-01-03", "other:1b")];
    expect(pullFor(jobs, "qwen3-vl:4b")?.id).toBe("c");
    expect(pullFor(jobs.filter((j) => j.id !== "c"), "qwen3-vl:4b")?.id).toBe("b");
    expect(pullFor([], "qwen3-vl:4b")).toBeNull();
  });
});

test("/settings is its own page", () => {
  expect(parseRoute("/settings")).toMatchObject({ settings: true, key: null, maestro: null });
  expect(parseRoute("/maestro").settings).toBe(false);
});
