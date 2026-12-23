/** The saved AI-model settings: precedence, validation, the file, and that a key never leaves in a description. */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LLM_ROLES, parseLLMConfig, resolveRole } from "../../../packages/editor/src/llm-config.ts";
import { editorEnv } from "./kinds/edit-run.ts";
import { applyPatch, createSettingsStore, describeLLM, mergeLLMEnv, parsePatch, parseSaved, type SavedLLM, SettingsError } from "./settings.ts";

const root = mkdtempSync(join(tmpdir(), "settings-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const none: SavedLLM = { agents: {}, connections: {} };
/** Every agent on one provider, as the page's "use one provider for every agent" saves it. */
const everyone = (provider: "anthropic" | "openai" | "chatgpt" | "ollama" | "ollama-local" | "pi", models: Partial<Record<(typeof LLM_ROLES)[number], string>> = {}): SavedLLM["agents"] => Object.fromEntries(LLM_ROLES.map((r) => [r, { provider, ...(models[r] ? { model: models[r] } : {}) }]));
const KEY = "sk-ant-test-0123456789";

describe("environment beats the saved file, field by field", () => {
  test("a saved value fills only what the environment leaves unset", () => {
    const saved: SavedLLM = { agents: { ...everyone("openai"), critic: { provider: "openai", model: "gpt-5-mini" } }, connections: { ollamaHost: "http://127.0.0.1:9", openaiKey: "sk-saved-0123456789" } };
    expect(mergeLLMEnv({}, saved)).toMatchObject({ MAESTRO_MODEL_STORY_EDITOR: "openai/", MAESTRO_MODEL_CRITIC: "openai/gpt-5-mini", OLLAMA_HOST: "http://127.0.0.1:9", OPENAI_API_KEY: "sk-saved-0123456789" });
    const merged = mergeLLMEnv({ MAESTRO_MODEL_CUTTER: "anthropic/claude-opus-5-5", OPENAI_API_KEY: "sk-env-0123456789", OLLAMA_HOST: " " }, saved);
    // The environment names the Cutter, so the Cutter is not the saved one; the others still are.
    expect(merged.MAESTRO_MODEL_CUTTER).toBe("anthropic/claude-opus-5-5");
    expect(merged.MAESTRO_MODEL_CAPTIONER).toBe("openai/");
    expect(merged.OPENAI_API_KEY).toBe("sk-env-0123456789");
    expect(merged.OLLAMA_HOST).toBe("http://127.0.0.1:9");
  });

  test("an environment MAESTRO_LLM or MAESTRO_MODEL stands for every agent and switches the saved agents off", () => {
    const saved: SavedLLM = { agents: everyone("openai", { critic: "gpt-5-mini" }), connections: {} };
    for (const env of [{ MAESTRO_MODEL: "gpt-5" }, { MAESTRO_LLM: "chatgpt" }]) {
      const merged = mergeLLMEnv(env, saved);
      for (const r of LLM_ROLES) expect(merged[`MAESTRO_MODEL_${r.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`]).toBeUndefined();
    }
    expect(parseLLMConfig(mergeLLMEnv({ MAESTRO_LLM: "chatgpt" }, saved)).roles.critic.provider).toBe("chatgpt");
  });

  test("each agent can run on a different provider, and the editor reads them back as saved", () => {
    const saved: SavedLLM = { agents: { storyEditor: { provider: "chatgpt", model: "gpt-6.2-sol" }, cutter: { provider: "ollama", model: "gpt-oss:120b" }, captioner: { provider: "ollama-local", model: "qwen3-vl:4b" }, critic: { provider: "anthropic" } }, connections: {} };
    const config = parseLLMConfig(mergeLLMEnv({}, saved));
    expect(LLM_ROLES.map((r) => [config.roles[r].provider, resolveRole(config, r).model])).toEqual([["chatgpt", "gpt-6.2-sol"], ["ollama", "gpt-oss:120b"], ["ollama-local", "qwen3-vl:4b"], ["anthropic", "claude-opus-5-5"]]);
    // an agent nothing was saved for runs on Claude's default
    expect(parseLLMConfig(mergeLLMEnv({}, none)).roles.captioner).toEqual({ provider: "anthropic", model: undefined });
  });

  test("the page is told, for each agent, its provider, model, and where it comes from", () => {
    const saved: SavedLLM = { agents: { ...everyone("ollama"), cutter: { provider: "ollama", model: "gpt-oss:20b-cloud" }, critic: { provider: "chatgpt", model: "gpt-6.2-sol" } }, connections: {} };
    const v = describeLLM({ MAESTRO_MODEL_CAPTIONER: "pi/openai-codex/gpt-6-luna" }, saved);
    // Ollama Cloud goes direct by default, so ids read back without the local app's -cloud / :cloud suffix.
    expect(v.agents.cutter).toEqual({ provider: "ollama", model: "gpt-oss:20b", source: "saved", env_var: null });
    expect(v.agents.storyEditor).toEqual({ provider: "ollama", model: "gpt-oss:120b", source: "saved", env_var: null });
    expect(v.agents.critic).toEqual({ provider: "chatgpt", model: "gpt-6.2-sol", source: "saved", env_var: null });
    expect(v.agents.captioner).toEqual({ provider: "pi", model: "openai-codex/gpt-6-luna", source: "env", env_var: "MAESTRO_MODEL_CAPTIONER" });
    const app = describeLLM({ OLLAMA_CLOUD_VIA: "local" }, saved);
    expect(app.agents.cutter.model).toBe("gpt-oss:20b-cloud");
    expect(app.agents.storyEditor.model).toBe("gpt-oss:120b-cloud");
    // Nothing saved and nothing set: Claude's defaults. MAESTRO_LLM for everyone names itself as the reason.
    expect(describeLLM({}, none).agents.storyEditor).toEqual({ provider: "anthropic", model: "claude-opus-5-5", source: "default", env_var: null });
    expect(describeLLM({ MAESTRO_LLM: "pi" }, saved).agents.critic).toEqual({ provider: "pi", model: null, source: "env", env_var: "MAESTRO_LLM" });
    expect(describeLLM({ MAESTRO_LLM: "nonsense" }, none).config_error).toContain("unknown LLM provider");
  });

  test("a description carries no key, only whether one is set and by what", () => {
    const v = describeLLM({ OPENAI_API_KEY: "sk-env-0123456789" }, { agents: {}, connections: { anthropicKey: KEY } });
    expect(v.connections.keys).toEqual({ anthropic: "saved", openai: "env", ollama: null });
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect(JSON.stringify(v)).not.toContain("sk-env-0123456789");
  });
});

describe("a change is validated before it is saved", () => {
  const patch = (body: Record<string, unknown>) => applyPatch(none, parsePatch(body));

  test("a host that is not this computer needs an explicit yes, and a local model never takes one", () => {
    expect(() => patch({ ollama_host: "10.0.0.5:11434" })).toThrow(/not on this computer/);
    expect(patch({ ollama_host: "10.0.0.5:11434", allow_remote_host: true }).connections.ollamaHost).toBe("http://10.0.0.5:11434");
    expect(patch({ ollama_host: "localhost:11434" }).connections.ollamaHost).toBe("http://localhost:11434");
    expect(() => patch({ agents: { critic: { provider: "ollama-local" } }, ollama_host: "10.0.0.5:11434", allow_remote_host: true })).toThrow(/must run on this computer/);
    // Another machine is fine while no agent runs on the local model.
    expect(patch({ agents: { critic: { provider: "ollama" } }, ollama_host: "10.0.0.5:11434", allow_remote_host: true }).connections.ollamaHost).toBe("http://10.0.0.5:11434");
  });

  test("an address with a password, a query, another scheme or no host is refused", () => {
    for (const bad of ["http://user:pw@127.0.0.1:11434", "http://127.0.0.1:11434/?x=1", "ftp://127.0.0.1", "http://", "javascript:alert(1)"]) {
      expect(() => parsePatch({ ollama_host: bad })).toThrow(SettingsError);
    }
  });

  test("unknown fields, providers, agents and model names are refused", () => {
    expect(() => parsePatch({ agents: { critic: { provider: "gemini" } } })).toThrow(/agents\.critic\.provider must be one of/);
    expect(() => parsePatch({ agents: { critic: { model: "x" } } })).toThrow(/provider must be one of/);
    expect(() => parsePatch({ provider: "openai" })).toThrow(/Unknown field/);
    expect(() => parsePatch({ models: { openai: {} } })).toThrow(/Unknown field/);
    expect(() => parsePatch({ anthropic_key: "short" })).toThrow(/Anthropic key/);
    expect(() => parsePatch({ anthropic_key: "has a space 0123456789" })).toThrow(/Anthropic key/);
    expect(() => parsePatch({ agents: { director: { provider: "openai" } } })).toThrow(/unknown agent/);
    expect(() => parsePatch({ agents: { critic: { provider: "openai", model: "gpt 5; rm -rf" } } })).toThrow(/not a model name/);
    expect(() => parsePatch({ agents: [] })).toThrow(/agents must be an object/);
    expect(() => parsePatch({ port: 1 })).toThrow(/Unknown field/);
    expect(() => parsePatch({})).toThrow(/Expected one of/);
  });

  test("an agent's provider and model are kept together, null puts it back on the default, and a model of null means the provider's default", () => {
    let s = patch({ agents: { critic: { provider: "openai", model: "gpt-5-mini" }, cutter: { provider: "ollama", model: "kimi-k3.1-pro:cloud" }, captioner: { provider: "pi" } } });
    expect(s.agents).toEqual({ critic: { provider: "openai", model: "gpt-5-mini" }, cutter: { provider: "ollama", model: "kimi-k3.1-pro:cloud" }, captioner: { provider: "pi" } });
    s = applyPatch(s, parsePatch({ agents: { critic: { provider: "anthropic", model: null }, cutter: null } }));
    expect(s.agents).toEqual({ critic: { provider: "anthropic" }, captioner: { provider: "pi" } });
    expect(parsePatch({ agents: { critic: { provider: "chatgpt", model: "openai-codex/gpt-6-sol" } } }).agents).toEqual({ critic: { provider: "chatgpt", model: "gpt-6-sol" } });   // saved bare
    expect(applyPatch({ ...s, connections: { openaiKey: "sk-x-0123456789" } }, parsePatch({ openai_key: null })).connections.openaiKey).toBeUndefined();
  });
});

describe("a saved file from before agents could differ is migrated when it is read", () => {
  test("one provider for every agent, with its models, becomes an agent each; keys, host and connection carry over", () => {
    const v1 = { version: 1, llm: { provider: "ollama", models: { ollama: { critic: "kimi-k3.1-pro:cloud", cutter: "gpt-oss:20b" }, openai: { critic: "gpt-5-mini" } }, ollamaHost: "http://127.0.0.1:11434/v1", ollamaVia: "local-app", anthropicKey: KEY, openaiKey: "sk-saved-0123456789", ollamaKey: "ollama-key-0123456789" } };
    expect(parseSaved(v1)).toEqual({
      agents: { storyEditor: { provider: "ollama" }, cutter: { provider: "ollama", model: "gpt-oss:20b" }, captioner: { provider: "ollama" }, critic: { provider: "ollama", model: "kimi-k3.1-pro:cloud" } },
      connections: { ollamaHost: "http://127.0.0.1:11434", ollamaVia: "local-app", anthropicKey: KEY, openaiKey: "sk-saved-0123456789", ollamaKey: "ollama-key-0123456789" },
    });
  });

  test("a file with no provider saved keeps Claude's models for the agents it named, and invents nothing for the rest", () => {
    expect(parseSaved({ llm: { models: { anthropic: { critic: "claude-sonnet-5-5" } }, openaiKey: "sk-saved-0123456789" } })).toEqual({ agents: { critic: { provider: "anthropic", model: "claude-sonnet-5-5" } }, connections: { openaiKey: "sk-saved-0123456789" } });
    expect(parseSaved({ llm: { ollamaVia: "direct" } })).toEqual({ agents: {}, connections: { ollamaVia: "direct" } });
    expect(parseSaved({ llm: { provider: "chatgpt", models: { chatgpt: { critic: "openai-codex/gpt-6-sol" } } } }).agents.critic).toEqual({ provider: "chatgpt", model: "gpt-6-sol" });
  });

  test("a version 2 file is read as it is, leniently", () => {
    const v2 = { version: 2, llm: { agents: { critic: { provider: "chatgpt", model: "gpt-6.2-sol" }, cutter: { provider: "gemini" }, captioner: { provider: "pi", model: 5 } }, connections: { openaiKey: "x", ollamaHost: "not a url", ollamaVia: "direct" } } };
    expect(parseSaved(v2)).toEqual({ agents: { critic: { provider: "chatgpt", model: "gpt-6.2-sol" }, captioner: { provider: "pi" } }, connections: { ollamaVia: "direct" } });
    expect(parseSaved(null)).toEqual(none);
    expect(parseSaved({ version: 2 })).toEqual(none);
  });

  test("the first save after reading an old file writes version 2, and the file reads back the same", () => {
    const file = join(root, "migrate.json");
    writeFileSync(file, JSON.stringify({ version: 1, llm: { provider: "openai", models: { openai: { critic: "gpt-5-mini" } }, openaiKey: "sk-saved-0123456789" } }));
    const store = createSettingsStore(file);
    expect(store.read().saved.agents.critic).toEqual({ provider: "openai", model: "gpt-5-mini" });
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1);   // reading changes nothing on disk
    store.update(parsePatch({ agents: { cutter: { provider: "ollama", model: "gpt-oss:120b" } } }));
    const written = JSON.parse(readFileSync(file, "utf8"));
    expect(written.version).toBe(2);
    expect(written.llm.connections.openaiKey).toBe("sk-saved-0123456789");
    expect(written.llm.provider).toBeUndefined();
    expect(written.llm.models).toBeUndefined();
    expect(written.llm.agents.critic).toEqual({ provider: "openai", model: "gpt-5-mini" });
    expect(written.llm.agents.cutter).toEqual({ provider: "ollama", model: "gpt-oss:120b" });
    expect(createSettingsStore(file).read().saved).toEqual(store.read().saved);
  });
});

describe("the settings file", () => {
  test("is private, written atomically, and read again at the next job with no restart", () => {
    const file = join(root, "a", "settings.json");
    const store = createSettingsStore(file);
    expect(store.read().saved).toEqual(none);
    store.update(parsePatch({ agents: { critic: { provider: "anthropic" } }, anthropic_key: KEY }));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(root, "a"))).toEqual(["settings.json"]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ version: 2, llm: { agents: { critic: { provider: "anthropic" } }, connections: { anthropicKey: KEY } } });

    // What the job reads when it starts: the saved key and agents reach the editor child, a simulated run gets none.
    const live = editorEnv(false, store.llmEnv({ PATH: "/bin" }));
    expect(live).toMatchObject({ PATH: "/bin", MAESTRO_MODEL_CRITIC: "anthropic/", ANTHROPIC_API_KEY: KEY });
    expect(editorEnv(true, store.llmEnv({ PATH: "/bin" }))).toEqual({ PATH: "/bin" });
    store.update(parsePatch({ agents: { critic: { provider: "pi" } } }));
    expect(editorEnv(false, store.llmEnv({ PATH: "/bin" })).MAESTRO_MODEL_CRITIC).toBe("pi/");
    // The environment still wins.
    expect(store.llmEnv({ ANTHROPIC_API_KEY: "sk-env-0123456789" }).ANTHROPIC_API_KEY).toBe("sk-env-0123456789");
  });

  test("a hand-edited file is read leniently, and a file that is not JSON is never overwritten", () => {
    const file = join(root, "b.json");
    writeFileSync(file, JSON.stringify({ version: 2, llm: { agents: { critic: { provider: "pi", model: "a/b" }, cutter: { provider: "pi", model: 5 } }, connections: { ollamaHost: "not a url", anthropicKey: "x" } } }));
    expect(createSettingsStore(file).read().saved).toEqual({ agents: { critic: { provider: "pi", model: "a/b" }, cutter: { provider: "pi" } }, connections: {} });

    writeFileSync(file, "{ nope");
    const store = createSettingsStore(file);
    expect(store.read().problem).toContain("not valid JSON");
    expect(() => store.update(parsePatch({ agents: { critic: { provider: "pi" } } }))).toThrow(/not valid JSON/);
    expect(readFileSync(file, "utf8")).toBe("{ nope");
  });

  test("a store with no file keeps its settings in memory and writes nothing", () => {
    const store = createSettingsStore(null);
    store.update(parsePatch({ agents: { critic: { provider: "pi" } } }));
    expect(store.read().saved.agents.critic).toEqual({ provider: "pi" });
    expect(existsSync(join(root, "null"))).toBe(false);
  });
});

describe("Ollama Cloud: direct with a key, or through the app on this computer", () => {
  const OKEY = "ollama-key-0123456789";
  const patch = (body: Record<string, unknown>, from: SavedLLM = none) => applyPatch(from, parsePatch(body));

  test("direct is the default and the page is told the fixed address, both connections and where the choice comes from", () => {
    const v = describeLLM({}, { agents: everyone("ollama"), connections: {} });
    expect(v.connections.ollama_connection).toEqual({ value: "direct", source: "default" });
    const ollama = v.providers.find((p) => p.id === "ollama")!;
    expect(ollama.billing).toBe("plan");
    expect(ollama.connections?.map((c) => [c.id, c.address, c.key, c.defaults.critic])).toEqual([
      ["direct", "https://ollama.com/v1", "ollama", "kimi-k3.1-pro"],
      ["local-app", null, null, "kimi-k3.1-pro:cloud"],
    ]);
    expect(v.providers.find((p) => p.id === "ollama-local")!.connections).toBeNull();
    // A host that was set before this existed still means the app on it, until the connection is chosen.
    expect(describeLLM({ OLLAMA_HOST: "127.0.0.1:11434" }, none).connections.ollama_connection).toEqual({ value: "local-app", source: "default" });
    expect(describeLLM({}, { agents: {}, connections: { ollamaHost: "http://127.0.0.1:11434" } }).connections.ollama_connection.value).toBe("local-app");
    expect(describeLLM({ OLLAMA_HOST: "127.0.0.1:11434" }, { agents: {}, connections: { ollamaVia: "direct" } }).connections.ollama_connection).toEqual({ value: "direct", source: "saved" });
    expect(describeLLM({ OLLAMA_CLOUD_VIA: "local" }, { agents: {}, connections: { ollamaVia: "direct" } }).connections.ollama_connection).toEqual({ value: "local-app", source: "env" });
  });

  test("the connection and the key are saved, reach the editor child, and the key is never described", () => {
    const saved = patch({ agents: { cutter: { provider: "ollama" } }, ollama_connection: "direct", ollama_key: OKEY });
    expect(saved.connections).toMatchObject({ ollamaVia: "direct", ollamaKey: OKEY });
    const env = mergeLLMEnv({ PATH: "/bin" }, saved);
    expect(env).toMatchObject({ OLLAMA_CLOUD_VIA: "direct", OLLAMA_API_KEY: OKEY });
    expect(editorEnv(false, env)).toMatchObject({ OLLAMA_CLOUD_VIA: "direct", OLLAMA_API_KEY: OKEY });
    expect(editorEnv(true, env)).toEqual({ PATH: "/bin" });
    expect(resolveRole(parseLLMConfig(env), "cutter")).toMatchObject({ provider: "ollama", connection: "direct", baseUrl: "https://ollama.com/v1", apiKey: OKEY });
    const v = describeLLM({}, saved);
    expect(v.connections.keys.ollama).toBe("saved");
    expect(JSON.stringify(v)).not.toContain(OKEY);
    expect(describeLLM({ OLLAMA_API_KEY: "ollama-env-0123456789" }, saved).connections.keys.ollama).toBe("env");
    expect(patch({ ollama_key: null }, saved).connections.ollamaKey).toBeUndefined();
    expect(patch({ ollama_connection: null }, saved).connections.ollamaVia).toBeUndefined();
    expect(() => parsePatch({ ollama_key: "short" })).toThrow(/Ollama key/);
    expect(() => parsePatch({ ollama_connection: "cloud" })).toThrow(/ollama_connection must be one of/);
  });

  test("the key is never in the environment of the local model, which never gets it", () => {
    const env = mergeLLMEnv({}, patch({ agents: { critic: { provider: "ollama-local" } }, ollama_key: OKEY }));
    expect(JSON.stringify(resolveRole(parseLLMConfig(env), "critic"))).not.toContain(OKEY);
    const app = mergeLLMEnv({}, patch({ agents: { critic: { provider: "ollama" } }, ollama_connection: "local-app", ollama_key: OKEY }));
    expect(JSON.stringify(resolveRole(parseLLMConfig(app), "critic"))).not.toContain(OKEY);
  });

  test("the local app address is accepted with or without /v1 or a trailing slash, and saved once", () => {
    for (const typed of ["127.0.0.1:11434", "http://127.0.0.1:11434/", "http://127.0.0.1:11434/v1", "http://127.0.0.1:11434/v1/", "127.0.0.1:11434/v1"]) {
      expect(patch({ ollama_host: typed }).connections.ollamaHost).toBe("http://127.0.0.1:11434");
    }
    expect(patch({ ollama_host: "https://proxy.example/ollama/v1", allow_remote_host: true }).connections.ollamaHost).toBe("https://proxy.example/ollama");
    const s = patch({ agents: { critic: { provider: "ollama" } }, ollama_connection: "local-app", ollama_host: "http://127.0.0.1:11434/v1" });
    expect((resolveRole(parseLLMConfig(mergeLLMEnv({}, s)), "critic") as { baseUrl: string }).baseUrl).toBe("http://127.0.0.1:11434/v1");
  });

  test("the local app route cannot be pointed at ollama.com, where its missing key would fail", () => {
    expect(() => patch({ agents: { critic: { provider: "ollama" } }, ollama_connection: "local-app", ollama_host: "https://ollama.com/v1", allow_remote_host: true })).toThrow(/ollama\.com itself/);
  });
});

describe("Studio provider keys in the same file", () => {
  const VID = "DUMMY-VIDLAB-0123456789";
  const APY = "DUMMY-APIFY-0123456789";
  const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));

  test("saving one half keeps the other, and an empty `studio` is left out", () => {
    const file = join(root, "keys.json");
    const store = createSettingsStore(file);
    store.updateProviderKeys({ vidlab: VID });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    store.update(parsePatch({ agents: { critic: { provider: "pi" } }, anthropic_key: KEY }));
    expect(readJson(file).studio).toEqual({ vidlab: VID });
    expect(store.updateProviderKeys({ apify: APY })).toEqual({ vidlab: VID, apify: APY });
    expect(readJson(file)).toMatchObject({ version: 2, llm: { agents: { critic: { provider: "pi" } }, connections: { anthropicKey: KEY } }, studio: { vidlab: VID, apify: APY } });
    expect(createSettingsStore(file).providerKeys()).toEqual({ vidlab: VID, apify: APY });
    store.updateProviderKeys({ vidlab: null, apify: null });
    expect("studio" in readJson(file)).toBe(false);
    expect(store.read().saved.connections.anthropicKey).toBe(KEY);
  });

  test("saving a key migrates a version 1 file without losing its model settings", () => {
    const file = join(root, "keys-v1.json");
    writeFileSync(file, JSON.stringify({ version: 1, llm: { provider: "openai", models: { openai: { critic: "gpt-5-mini" } }, openaiKey: "sk-saved-0123456789" } }));
    createSettingsStore(file).updateProviderKeys({ vidlab: VID });
    expect(readJson(file)).toMatchObject({ version: 2, llm: { agents: { critic: { provider: "openai", model: "gpt-5-mini" } }, connections: { openaiKey: "sk-saved-0123456789" } }, studio: { vidlab: VID } });
  });

  test("a file that is not JSON is not written over", () => {
    const file = join(root, "keys-bad.json");
    writeFileSync(file, "{ nope");
    const store = createSettingsStore(file);
    expect(store.providerKeys()).toEqual({});
    expect(() => store.updateProviderKeys({ vidlab: VID })).toThrow(expect.objectContaining({ status: 409 }));
    expect(readFileSync(file, "utf8")).toBe("{ nope");
  });

  test("the memory store keeps both, and the keys reach neither llmEnv, the editor child nor the model settings view", () => {
    const store = createSettingsStore(null);
    store.updateProviderKeys({ vidlab: VID, apify: APY });
    store.update(parsePatch({ agents: { critic: { provider: "pi" } } }));
    expect(store.providerKeys()).toEqual({ vidlab: VID, apify: APY });
    expect(store.read().saved.agents.critic).toEqual({ provider: "pi" });
    const env = store.llmEnv({ PATH: "/bin" });
    const everything = JSON.stringify([env, editorEnv(false, env), describeLLM({}, store.read().saved), store.read()]);
    expect(everything).not.toContain("DUMMY-");
  });
});
