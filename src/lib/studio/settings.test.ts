/** The saved AI-model settings: precedence, validation, the file, and that a key never leaves in a description. */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLLMConfig } from "../../../packages/editor/src/llm-config.ts";
import { editorEnv } from "./kinds/edit-run.ts";
import { applyPatch, createSettingsStore, describeLLM, mergeLLMEnv, parsePatch, type SavedLLM, SettingsError } from "./settings.ts";

const root = mkdtempSync(join(tmpdir(), "settings-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const none: SavedLLM = { models: {} };
const KEY = "sk-ant-test-0123456789";

describe("environment beats the saved file, field by field", () => {
  test("a saved value fills only what the environment leaves unset", () => {
    const saved: SavedLLM = { provider: "openai", models: { openai: { critic: "gpt-5-mini" } }, ollamaHost: "http://127.0.0.1:9", openaiKey: "sk-saved-0123456789" };
    expect(mergeLLMEnv({}, saved)).toMatchObject({ MAESTRO_LLM: "openai", MAESTRO_MODEL_CRITIC: "gpt-5-mini", OLLAMA_HOST: "http://127.0.0.1:9", OPENAI_API_KEY: "sk-saved-0123456789" });
    const merged = mergeLLMEnv({ MAESTRO_LLM: "anthropic", OPENAI_API_KEY: "sk-env-0123456789", OLLAMA_HOST: " " }, saved);
    expect(merged.MAESTRO_LLM).toBe("anthropic");
    expect(merged.OPENAI_API_KEY).toBe("sk-env-0123456789");
    expect(merged.OLLAMA_HOST).toBe("http://127.0.0.1:9");
    // The saved choices belong to the provider that is in force: the environment named another one.
    expect(merged.MAESTRO_MODEL_CRITIC).toBeUndefined();
  });

  test("an environment MAESTRO_MODEL stands for every agent and switches the saved per-agent choices off", () => {
    const saved: SavedLLM = { provider: "openai", models: { openai: { critic: "gpt-5-mini" } } };
    const merged = mergeLLMEnv({ MAESTRO_MODEL: "gpt-5" }, saved);
    expect(merged.MAESTRO_MODEL_CRITIC).toBeUndefined();
    expect(parseLLMConfig(merged).provider).toBe("openai");
  });

  test("the page is told where each value comes from", () => {
    const saved: SavedLLM = { provider: "ollama", models: { ollama: { cutter: "gpt-oss:20b-cloud" } } };
    const v = describeLLM({ MAESTRO_MODEL_CRITIC: "kimi-k3.1-pro:cloud" }, saved);
    expect(v.provider).toEqual({ id: "ollama", source: "saved" });
    // Ollama Cloud goes direct by default, so ids read back without the local app's -cloud / :cloud suffix.
    expect(v.models.cutter).toEqual({ model: "gpt-oss:20b", source: "saved" });
    expect(v.models.critic).toEqual({ model: "kimi-k3.1-pro", source: "env" });
    expect(v.models.captioner).toEqual({ model: "gpt-oss:20b", source: "default" });
    const app = describeLLM({ OLLAMA_CLOUD_VIA: "local", MAESTRO_MODEL_CRITIC: "kimi-k3.1-pro" }, saved);
    expect(app.models.cutter).toEqual({ model: "gpt-oss:20b-cloud", source: "saved" });
    expect(app.models.critic).toEqual({ model: "kimi-k3.1-pro:cloud", source: "env" });
    expect(app.models.captioner).toEqual({ model: "gpt-oss:20b-cloud", source: "default" });
    expect(describeLLM({ MAESTRO_LLM: "pi" }, saved).models.critic).toEqual({ model: null, source: "default" });
    expect(describeLLM({ MAESTRO_LLM: "nonsense" }, none).config_error).toContain("unknown LLM provider");
  });

  test("a description carries no key, only whether one is set and by what", () => {
    const v = describeLLM({ OPENAI_API_KEY: "sk-env-0123456789" }, { models: {}, anthropicKey: KEY });
    expect(v.keys).toEqual({ anthropic: "saved", openai: "env", ollama: null });
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect(JSON.stringify(v)).not.toContain("sk-env-0123456789");
  });
});

describe("a change is validated before it is saved", () => {
  const patch = (body: Record<string, unknown>) => applyPatch(none, parsePatch(body));

  test("a host that is not this computer needs an explicit yes, and a local model never takes one", () => {
    expect(() => patch({ ollama_host: "10.0.0.5:11434" })).toThrow(/not on this computer/);
    expect(patch({ ollama_host: "10.0.0.5:11434", allow_remote_host: true }).ollamaHost).toBe("http://10.0.0.5:11434");
    expect(patch({ ollama_host: "localhost:11434" }).ollamaHost).toBe("http://localhost:11434");
    expect(() => patch({ provider: "ollama-local", ollama_host: "10.0.0.5:11434", allow_remote_host: true })).toThrow(/must run on this computer/);
  });

  test("an address with a password, a query, another scheme or no host is refused", () => {
    for (const bad of ["http://user:pw@127.0.0.1:11434", "http://127.0.0.1:11434/?x=1", "ftp://127.0.0.1", "http://", "javascript:alert(1)"]) {
      expect(() => parsePatch({ ollama_host: bad })).toThrow(SettingsError);
    }
  });

  test("unknown fields, providers, agents and model names are refused", () => {
    expect(() => parsePatch({ provider: "gemini" })).toThrow(/provider must be one of/);
    expect(() => parsePatch({ anthropic_key: "short" })).toThrow(/Anthropic key/);
    expect(() => parsePatch({ anthropic_key: "has a space 0123456789" })).toThrow(/Anthropic key/);
    expect(() => parsePatch({ models: { openai: { director: "gpt-5" } } })).toThrow(/unknown agent/);
    expect(() => parsePatch({ models: { openai: { critic: "gpt 5; rm -rf" } } })).toThrow(/not a model name/);
    expect(() => parsePatch({ port: 1 })).toThrow(/Unknown field/);
    expect(() => parsePatch({})).toThrow(/Expected one of/);
  });

  test("a model choice is kept per provider, and null puts an agent back on its default", () => {
    let s = patch({ provider: "openai", models: { openai: { critic: "gpt-5-mini" }, ollama: { critic: "kimi-k3.1-pro:cloud" } } });
    expect(s.models).toEqual({ openai: { critic: "gpt-5-mini" }, ollama: { critic: "kimi-k3.1-pro:cloud" } });
    s = applyPatch(s, parsePatch({ models: { openai: { critic: null } } }));
    expect(s.models).toEqual({ ollama: { critic: "kimi-k3.1-pro:cloud" } });
    expect(applyPatch({ ...s, openaiKey: "sk-x-0123456789" }, parsePatch({ openai_key: null })).openaiKey).toBeUndefined();
  });
});

describe("the settings file", () => {
  test("is private, written atomically, and read again at the next job with no restart", () => {
    const file = join(root, "a", "settings.json");
    const store = createSettingsStore(file);
    expect(store.read().saved).toEqual(none);
    store.update(parsePatch({ provider: "anthropic", anthropic_key: KEY }));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(root, "a"))).toEqual(["settings.json"]);
    expect(JSON.parse(readFileSync(file, "utf8")).llm.anthropicKey).toBe(KEY);

    // What the job reads when it starts: the saved key and provider reach the editor child, a simulated run gets none.
    const live = editorEnv(false, store.llmEnv({ PATH: "/bin" }));
    expect(live).toMatchObject({ PATH: "/bin", MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: KEY });
    expect(editorEnv(true, store.llmEnv({ PATH: "/bin" }))).toEqual({ PATH: "/bin" });
    store.update(parsePatch({ provider: "pi" }));
    expect(editorEnv(false, store.llmEnv({ PATH: "/bin" })).MAESTRO_LLM).toBe("pi");
    // The environment still wins.
    expect(store.llmEnv({ ANTHROPIC_API_KEY: "sk-env-0123456789" }).ANTHROPIC_API_KEY).toBe("sk-env-0123456789");
  });

  test("a hand-edited file is read leniently, and a file that is not JSON is never overwritten", () => {
    const file = join(root, "b.json");
    writeFileSync(file, JSON.stringify({ llm: { provider: "pi", ollamaHost: "not a url", anthropicKey: "x", models: { pi: { critic: "a/b", cutter: 5 } } } }));
    expect(createSettingsStore(file).read().saved).toEqual({ provider: "pi", models: { pi: { critic: "a/b" } } });

    writeFileSync(file, "{ nope");
    const store = createSettingsStore(file);
    expect(store.read().problem).toContain("not valid JSON");
    expect(() => store.update(parsePatch({ provider: "pi" }))).toThrow(/not valid JSON/);
    expect(readFileSync(file, "utf8")).toBe("{ nope");
  });

  test("a store with no file keeps its settings in memory and writes nothing", () => {
    const store = createSettingsStore(null);
    store.update(parsePatch({ provider: "pi" }));
    expect(store.read().saved.provider).toBe("pi");
    expect(existsSync(join(root, "null"))).toBe(false);
  });
});

describe("Ollama Cloud: direct with a key, or through the app on this computer", () => {
  const OKEY = "ollama-key-0123456789";
  const patch = (body: Record<string, unknown>, from: SavedLLM = none) => applyPatch(from, parsePatch(body));

  test("direct is the default and the page is told the fixed address, both connections and where the choice comes from", () => {
    const v = describeLLM({}, { provider: "ollama", models: {} });
    expect(v.ollama_connection).toEqual({ value: "direct", source: "default" });
    const ollama = v.providers.find((p) => p.id === "ollama")!;
    expect(ollama.billing).toBe("plan");
    expect(ollama.connections?.map((c) => [c.id, c.address, c.key, c.defaults.critic])).toEqual([
      ["direct", "https://ollama.com/v1", "ollama", "kimi-k3.1-pro"],
      ["local-app", null, null, "kimi-k3.1-pro:cloud"],
    ]);
    expect(v.providers.find((p) => p.id === "ollama-local")!.connections).toBeNull();
    // A host that was set before this existed still means the app on it, until the connection is chosen.
    expect(describeLLM({ OLLAMA_HOST: "127.0.0.1:11434" }, { models: {} }).ollama_connection).toEqual({ value: "local-app", source: "default" });
    expect(describeLLM({}, { models: {}, ollamaHost: "http://127.0.0.1:11434" }).ollama_connection.value).toBe("local-app");
    expect(describeLLM({ OLLAMA_HOST: "127.0.0.1:11434" }, { models: {}, ollamaVia: "direct" }).ollama_connection).toEqual({ value: "direct", source: "saved" });
    expect(describeLLM({ OLLAMA_CLOUD_VIA: "local" }, { models: {}, ollamaVia: "direct" }).ollama_connection).toEqual({ value: "local-app", source: "env" });
  });

  test("the connection and the key are saved, reach the editor child, and the key is never described", () => {
    const saved = patch({ provider: "ollama", ollama_connection: "direct", ollama_key: OKEY });
    expect(saved).toMatchObject({ ollamaVia: "direct", ollamaKey: OKEY });
    const env = mergeLLMEnv({ PATH: "/bin" }, saved);
    expect(env).toMatchObject({ OLLAMA_CLOUD_VIA: "direct", OLLAMA_API_KEY: OKEY });
    expect(editorEnv(false, env)).toMatchObject({ OLLAMA_CLOUD_VIA: "direct", OLLAMA_API_KEY: OKEY });
    expect(editorEnv(true, env)).toEqual({ PATH: "/bin" });
    expect(parseLLMConfig(env)).toMatchObject({ provider: "ollama", connection: "direct", baseUrl: "https://ollama.com/v1", apiKey: OKEY });
    const v = describeLLM({}, saved);
    expect(v.keys.ollama).toBe("saved");
    expect(JSON.stringify(v)).not.toContain(OKEY);
    expect(describeLLM({ OLLAMA_API_KEY: "ollama-env-0123456789" }, saved).keys.ollama).toBe("env");
    expect(patch({ ollama_key: null }, saved).ollamaKey).toBeUndefined();
    expect(patch({ ollama_connection: null }, saved).ollamaVia).toBeUndefined();
    expect(() => parsePatch({ ollama_key: "short" })).toThrow(/Ollama key/);
    expect(() => parsePatch({ ollama_connection: "cloud" })).toThrow(/ollama_connection must be one of/);
  });

  test("the key is never in the environment of the local model, which never gets it", () => {
    const env = mergeLLMEnv({}, patch({ provider: "ollama-local", ollama_key: OKEY }));
    expect(JSON.stringify(parseLLMConfig(env))).not.toContain(OKEY);
    const app = mergeLLMEnv({}, patch({ provider: "ollama", ollama_connection: "local-app", ollama_key: OKEY }));
    expect(JSON.stringify(parseLLMConfig(app))).not.toContain(OKEY);
  });

  test("the local app address is accepted with or without /v1 or a trailing slash, and saved once", () => {
    for (const typed of ["127.0.0.1:11434", "http://127.0.0.1:11434/", "http://127.0.0.1:11434/v1", "http://127.0.0.1:11434/v1/", "127.0.0.1:11434/v1"]) {
      expect(patch({ ollama_host: typed }).ollamaHost).toBe("http://127.0.0.1:11434");
    }
    expect(patch({ ollama_host: "https://proxy.example/ollama/v1", allow_remote_host: true }).ollamaHost).toBe("https://proxy.example/ollama");
    const s = patch({ provider: "ollama", ollama_connection: "local-app", ollama_host: "http://127.0.0.1:11434/v1" });
    expect((parseLLMConfig(mergeLLMEnv({}, s)) as { baseUrl: string }).baseUrl).toBe("http://127.0.0.1:11434/v1");
  });

  test("the local app route cannot be pointed at ollama.com, where its missing key would fail", () => {
    expect(() => patch({ provider: "ollama", ollama_connection: "local-app", ollama_host: "https://ollama.com/v1", allow_remote_host: true })).toThrow(/ollama\.com itself/);
  });
});
