import { describe, expect, test } from "bun:test";
import type { Job, LLMModelList, LLMProviderInfo, LLMSettings } from "./contract.ts";
import { parseRoute } from "./router.ts";
import { allOnProvider, blockedReason, choiceValue, connectionOf, defaultsOf, draftFor, parseChoice, patchFromDraft, pickerGroups, pullFor, sharedProvider, sightOf, speechFetchFor } from "./settings.ts";

const roles = ["storyEditor", "cutter", "captioner", "critic"] as const;
const claude = { storyEditor: "claude-opus-5-5", cutter: "claude-sonnet-5-5", captioner: "claude-haiku-5-5", critic: "claude-opus-5-5" };
const agent = (provider: string, model: string | null, source: "env" | "saved" | "default" = "default", env_var: string | null = null) => ({ provider, model, source, env_var });

const info = (id: string, label: string, over: Partial<LLMProviderInfo> = {}): LLMProviderInfo => ({
  id, label, blurb: "", billing: "per-call", key: null, connections: null, ollama: null, pi: null, defaults: { storyEditor: null, cutter: null, captioner: null, critic: null }, known: [], recommend: [], ...over,
});
const providers = [
  info("anthropic", "Claude", { key: "anthropic", defaults: claude }),
  info("openai", "OpenAI", { key: "openai", defaults: { storyEditor: "gpt-5", cutter: "gpt-5-mini", captioner: "gpt-5-nano", critic: "gpt-5" } }),
  info("chatgpt", "ChatGPT subscription", { billing: "plan", pi: "openai-codex", defaults: { storyEditor: "gpt-6.2-sol", cutter: "gpt-6.1-terra", captioner: "gpt-6-luna", critic: "gpt-6.2-sol" } }),
  info("ollama", "Ollama Cloud", { billing: "plan", ollama: "cloud" }),
  info("ollama-local", "Local model", { billing: "free", ollama: "local", defaults: { storyEditor: "qwen3-vl:4b", cutter: "qwen3-vl:4b", captioner: "qwen3-vl:4b", critic: "qwen3-vl:4b" } }),
  info("pi", "Pi coding agent", { billing: "plan" }),
];

const settings = (over: Partial<LLMSettings> = {}): LLMSettings => ({
  providers,
  agents: Object.fromEntries(roles.map((r) => [r, agent("anthropic", claude[r])])) as LLMSettings["agents"],
  connections: {
    ollama_host: { value: "http://127.0.0.1:11434", source: "default", loopback: true },
    ollama_connection: { value: "direct", source: "default" },
    keys: { anthropic: null, openai: null, ollama: null },
  },
  readiness: {},
  config_error: null,
  file: null,
  machine: { memory_gb: 15, free_gb: 4, cpus: 8 },
  ...over,
});
const agents = (over: Partial<LLMSettings["agents"]>): LLMSettings["agents"] => ({ ...settings().agents, ...over });

describe("saving the draft", () => {
  test("an untouched draft sends nothing", () => {
    const s = settings();
    expect(patchFromDraft(s, draftFor(s))).toEqual({});
  });

  test("a changed provider and model for one agent, a key and a host are sent; only the agents that changed", () => {
    const s = settings({ agents: agents({ critic: agent("ollama", "kimi-k3.1-pro", "saved") }) });
    const d = { ...draftFor(s), host: "10.0.0.5:11434", allowRemote: true, anthropicKey: " sk-ant-0123456789 " };
    d.agents.captioner = { provider: "chatgpt", model: "gpt-6-luna" };
    d.agents.critic = { provider: "ollama", model: "gpt-oss:120b" };
    expect(patchFromDraft(s, d)).toEqual({
      agents: { captioner: { provider: "chatgpt", model: "gpt-6-luna" }, critic: { provider: "ollama", model: "gpt-oss:120b" } },
      ollama_host: "10.0.0.5:11434",
      allow_remote_host: true,
      anthropic_key: "sk-ant-0123456789",
    });
  });

  test("Pi's own model is sent as no model, and moving an agent to another provider with the same model name still counts as a change", () => {
    const s = settings({ agents: agents({ cutter: agent("pi", null, "saved") }) });
    const d = draftFor(s);
    expect(d.agents.cutter).toEqual({ provider: "pi", model: "" });
    expect(patchFromDraft(s, d)).toEqual({});
    d.agents.cutter = { provider: "chatgpt", model: "" };
    expect(patchFromDraft(s, d)).toEqual({ agents: { cutter: { provider: "chatgpt", model: null } } });
    const same = settings({ agents: agents({ cutter: agent("openai", "gpt-5") }) });
    const e = draftFor(same);
    e.agents.cutter = { provider: "ollama", model: "gpt-5" };
    expect(patchFromDraft(same, e)).toEqual({ agents: { cutter: { provider: "ollama", model: "gpt-5" } } });
  });

  test("what the environment sets is never sent", () => {
    const s = settings({
      agents: agents({ storyEditor: agent("openai", "gpt-5", "env", "MAESTRO_LLM"), cutter: agent("openai", "gpt-5-mini", "env", "MAESTRO_LLM") }),
      connections: { ollama_host: { value: "http://127.0.0.1:1", source: "env", loopback: true }, ollama_connection: { value: "direct", source: "default" }, keys: { anthropic: null, openai: "env", ollama: null } },
    });
    const d = draftFor(s);
    d.agents.storyEditor = { provider: "pi", model: "" };
    d.agents.critic = { provider: "openai", model: "gpt-5-mini" };
    Object.assign(d, { host: "x:1", openaiKey: "sk-0123456789" });
    expect(patchFromDraft(s, d)).toEqual({ agents: { critic: { provider: "openai", model: "gpt-5-mini" } } });
  });

  test("a quick save (one connection, one key removed) keeps what was typed for the address and the keys, and shows the agents as now saved", () => {
    const s = settings();
    const typed = { ...draftFor(s), host: "10.0.0.5:11434", ollamaKey: "typed-key-0123456789" };
    const after = draftFor(settings({ agents: agents({ critic: agent("pi", null, "saved") }) }), typed);
    expect(after).toMatchObject({ host: "10.0.0.5:11434", ollamaKey: "typed-key-0123456789" });
    expect(after.agents.critic).toEqual({ provider: "pi", model: "" });
  });
});

describe("one provider for every agent", () => {
  test("every agent the environment does not decide moves to that provider's default for it", () => {
    const s = settings({ agents: agents({ critic: agent("openai", "gpt-5", "env", "MAESTRO_MODEL_CRITIC") }) });
    const d = allOnProvider(s, draftFor(s), "chatgpt");
    expect(roles.map((r) => d.agents[r])).toEqual([
      { provider: "chatgpt", model: "gpt-6.2-sol" }, { provider: "chatgpt", model: "gpt-6.1-terra" }, { provider: "chatgpt", model: "gpt-6-luna" }, { provider: "openai", model: "gpt-5" },
    ]);
    expect(sharedProvider(d)).toBeNull();
    expect(sharedProvider(allOnProvider(settings(), draftFor(settings()), "pi"))).toBe("pi");
    expect(allOnProvider(settings(), draftFor(settings()), "pi").agents.critic).toEqual({ provider: "pi", model: "" });
    expect(patchFromDraft(settings(), allOnProvider(settings(), draftFor(settings()), "openai"))).toEqual({
      agents: { storyEditor: { provider: "openai", model: "gpt-5" }, cutter: { provider: "openai", model: "gpt-5-mini" }, captioner: { provider: "openai", model: "gpt-5-nano" }, critic: { provider: "openai", model: "gpt-5" } },
    });
    expect(allOnProvider(settings(), draftFor(settings()), "nope")).toEqual(draftFor(settings()));
  });

  test("Ollama Cloud's defaults follow the connection in force", () => {
    const defaults = (critic: string) => ({ storyEditor: "gpt-oss:120b", cutter: "gpt-oss:120b", captioner: "gpt-oss:20b", critic });
    const ollama = info("ollama", "Ollama Cloud", {
      billing: "plan", ollama: "cloud", defaults: defaults("kimi-k3.1-pro"),
      connections: [{ id: "direct", label: "Direct", address: "https://ollama.com/v1", key: "ollama", defaults: defaults("kimi-k3.1-pro") }, { id: "local-app", label: "App", address: null, key: null, defaults: defaults("kimi-k3.1-pro:cloud") }],
    });
    const direct = settings({ providers: [ollama] });
    expect(connectionOf(ollama, direct)).toMatchObject({ id: "direct", key: "ollama", address: "https://ollama.com/v1" });
    expect(defaultsOf(ollama, direct).critic).toBe("kimi-k3.1-pro");
    const app = settings({ providers: [ollama], connections: { ...settings().connections, ollama_connection: { value: "local-app", source: "saved" } } });
    expect(connectionOf(ollama, app)).toMatchObject({ id: "local-app", key: null });
    expect(allOnProvider(app, draftFor(app), "ollama").agents.critic.model).toBe("kimi-k3.1-pro:cloud");
    expect(connectionOf({ ...ollama, connections: null }, direct)).toBeNull();
  });

  test("a typed Ollama key is sent, unless the environment sets it", () => {
    const s = settings();
    expect(patchFromDraft(s, { ...draftFor(s), ollamaKey: " ollama-key-0123456789 " })).toEqual({ ollama_key: "ollama-key-0123456789" });
    const env = settings({ connections: { ...s.connections, keys: { anthropic: null, openai: null, ollama: "env" } } });
    expect(patchFromDraft(env, { ...draftFor(env), ollamaKey: "ollama-key-0123456789" })).toEqual({});
  });
});

describe("the picker of agents", () => {
  const list = (provider: string, models: [string, boolean | null][]): LLMModelList => ({ provider, source: "live", error: null, other_count: 0, models: models.map(([id, vision]) => ({ id, vision, tools: true, size: null })) });
  const lists = {
    anthropic: list("anthropic", [["claude-opus-5-5", true], ["claude-sonnet-5-5", true]]),
    chatgpt: list("chatgpt", [["gpt-6.2-sol", true], ["gpt-text-only", false]]),
    "ollama-local": list("ollama-local", [["qwen3-vl:4b", true], ["llama3.2:1b", false]]),
  };

  test("one list groups every provider's models as `Provider · model · sees images`", () => {
    const groups = pickerGroups(settings(), lists, { provider: "anthropic", model: "claude-opus-5-5" });
    expect(groups.map((g) => g.provider)).toEqual(["anthropic", "openai", "chatgpt", "ollama", "ollama-local", "pi"]);
    expect(groups[0]!.options.map((o) => [o.value, o.label])).toEqual([
      ["anthropic/claude-opus-5-5", "Claude · claude-opus-5-5 · sees images"],
      ["anthropic/claude-sonnet-5-5", "Claude · claude-sonnet-5-5 · sees images"],
    ]);
    expect(groups.find((g) => g.provider === "chatgpt")!.options.map((o) => o.label)).toEqual(["ChatGPT subscription · gpt-6.2-sol · sees images", "ChatGPT subscription · gpt-text-only"]);
    expect(groups.find((g) => g.provider === "pi")!.options.map((o) => [o.value, o.label])).toEqual([["pi/", "Pi · its own model"]]);
  });

  test("an agent's current choice is always an option, flagged when its provider's list does not have it", () => {
    const groups = pickerGroups(settings(), lists, { provider: "ollama-local", model: "gone:1b" });
    const local = groups.find((g) => g.provider === "ollama-local")!;
    expect(local.options.at(-1)).toMatchObject({ value: "ollama-local/gone:1b", label: "Local model · gone:1b (not in the list)", unlisted: true });
    // a model with a slash round-trips
    expect(parseChoice(choiceValue({ provider: "pi", model: "openai-codex/gpt-6.2-sol" }))).toEqual({ provider: "pi", model: "openai-codex/gpt-6.2-sol" });
    expect(parseChoice("pi/")).toEqual({ provider: "pi", model: "" });
  });

  test("a provider that cannot be used is blocked with its reason; one that is up but lacks a model is not", () => {
    const s = settings({ readiness: { anthropic: { ok: false, detail: "ANTHROPIC_API_KEY is not set" }, chatgpt: { ok: true, detail: "signed in" }, "ollama-local": { ok: false, detail: "these models are not downloaded: gone:1b", missing: ["gone:1b"] } } });
    expect(blockedReason(s, "anthropic")).toBe("ANTHROPIC_API_KEY is not set");
    expect(blockedReason(s, "chatgpt")).toBeNull();
    expect(blockedReason(s, "ollama-local")).toBeNull();
    expect(blockedReason(s, "openai")).toBeNull();   // not asked yet: not blocked
    const groups = pickerGroups(s, lists, { provider: "chatgpt", model: "gpt-6.2-sol" });
    expect(groups.filter((g) => g.blocked).map((g) => g.provider)).toEqual(["anthropic"]);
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
    expect(sightOf(list, "").sees).toBeNull();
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

describe("the speech download", () => {
  const job = (id: string, state: Job["state"], created_at: string, kind = "speech.fetch"): Job => ({ id, kind, state, created_at, input: {} }) as Job;
  test("the running one wins, else the latest, and model pulls are not speech", () => {
    const jobs = [job("a", "failed", "2026-01-01"), job("b", "succeeded", "2026-01-02"), job("p", "running", "2026-01-04", "ollama.pull")];
    expect(speechFetchFor(jobs)?.id).toBe("b");
    expect(speechFetchFor([...jobs, job("c", "running", "2026-01-00")])?.id).toBe("c");
    expect(speechFetchFor([])).toBeNull();
  });
});

test("/settings is its own page", () => {
  expect(parseRoute("/settings")).toMatchObject({ settings: true, key: null, maestro: null });
  expect(parseRoute("/maestro").settings).toBe(false);
});
