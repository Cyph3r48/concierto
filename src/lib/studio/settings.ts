/**
 * The saved AI-model settings: which provider and model each agent uses, how Ollama Cloud is reached, the Ollama host and the three API keys.
 *
 * One file, `data/settings.json` (override with STUDIO_SETTINGS), mode 0600, written atomically. `data/` is not in git.
 * The file is `{version: 2, llm: {agents: {<agent>: {provider, model}}, connections: {keys, ollamaHost, ollamaVia}}, studio: {vidlab, apify, elevenlabs}}`
 * (`studio` holds the provider keys of `provider-keys.ts`, and is left out when empty); a version 1 file
 * (one provider for every agent, a model list per provider) is converted when it is read and rewritten as version 2 at the next save.
 * The environment always wins: `MAESTRO_LLM` and `MAESTRO_MODEL` (one provider and model for every agent) and `MAESTRO_MODEL_<AGENT>`
 * beat what the page saved, and the page shows which one is in force. Every other variable beats the saved value for its own field.
 * The editor job reads the file when it starts, so a change needs no restart.
 *
 * Keys are write-only. Nothing here returns one to a caller that serves a browser: `describeLLM` says only whether a key
 * is set and where it came from.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { availableParallelism, freemem, totalmem } from "node:os";
import { dirname, join } from "node:path";
import type { LLMReadiness, LLMSettings } from "../../../apps/studio/src/lib/contract.ts";
import { agentModel, canonicalModel, DEFAULT_OLLAMA_HOST, isLoopbackHost, LLM_ROLES, OLLAMA_CONNECTIONS, ollamaConnection, parseLLMConfig, parseRoles, PROVIDER_TABLE, PROVIDERS, ROLE_MODEL_ENV, stripV1 } from "../../../packages/editor/src/llm-config.ts";
import type { AgentChoice, OllamaConnection, Provider } from "../../../packages/editor/src/llm-config.ts";
import type { LLMRole } from "../../../packages/editor/src/types.ts";
import { PROJECT_ROOT } from "../env.ts";
import { applyProviderKeyPatch, parseSavedProviderKeys, type ProviderKeyPatch, type SavedProviderKeys } from "./provider-keys.ts";
import { KEY_RE, parseKey, SettingsError } from "./settings-input.ts";

export { SettingsError };

/** One agent's saved choice. No `model`: the provider's default. */
export interface SavedAgent {
  provider: Provider;
  model?: string;
}

export interface SavedConnections {
  ollamaHost?: string;
  /** How Ollama Cloud is reached. Unset: direct, unless a host is saved or set (an Ollama app on that host). */
  ollamaVia?: OllamaConnection;
  anthropicKey?: string;
  openaiKey?: string;
  ollamaKey?: string;
}

/** An agent with no saved choice runs on Claude's default model for it. */
export interface SavedLLM {
  agents: Partial<Record<LLMRole, SavedAgent>>;
  connections: SavedConnections;
}

/** What a PUT may change. For an agent, `null` clears the choice; a `model` of `null` or none means the provider's default. */
export interface LLMPatch {
  agents?: Partial<Record<LLMRole, { provider: Provider; model?: string | null } | null>>;
  ollamaHost?: string | null;
  /** The user confirmed that `ollamaHost` is not on this computer. */
  allowRemoteHost?: boolean;
  ollamaVia?: OllamaConnection | null;
  anthropicKey?: string | null;
  openaiKey?: string | null;
  ollamaKey?: string | null;
}

export const DEFAULT_SETTINGS_FILE = join(PROJECT_ROOT, "data", "settings.json");
export const settingsPath = (): string => process.env.STUDIO_SETTINGS?.trim() || DEFAULT_SETTINGS_FILE;

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const isSet = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";

// ---------------------------------------------------------------------------
// Parsing: the file (tolerant) and a request (strict)
// ---------------------------------------------------------------------------

const asString = (v: unknown, ok: RegExp): string | undefined => (typeof v === "string" && ok.test(v) ? v : undefined);

function parseConnections(llm: Record<string, unknown>): SavedConnections {
  const out: SavedConnections = {};
  if (typeof llm.ollamaHost === "string") {
    try {
      out.ollamaHost = normalizeOllamaHost(llm.ollamaHost);
    } catch {
      // a hand-edited host that is not a URL is ignored
    }
  }
  if (OLLAMA_CONNECTIONS.includes(llm.ollamaVia as OllamaConnection)) out.ollamaVia = llm.ollamaVia as OllamaConnection;
  const a = asString(llm.anthropicKey, KEY_RE);
  const o = asString(llm.openaiKey, KEY_RE);
  const k = asString(llm.ollamaKey, KEY_RE);
  if (a) out.anthropicKey = a;
  if (o) out.openaiKey = o;
  if (k) out.ollamaKey = k;
  return out;
}

const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * The file is the owner's to edit, so a field that does not fit is dropped, not fatal. A version 1 file kept one provider for every
 * agent and a model list per provider: each agent becomes that provider with its model there (the other providers' lists are not kept).
 */
export function parseSaved(raw: unknown): SavedLLM {
  const file = asObject(raw);
  const llm = asObject(file.llm);
  const out: SavedLLM = { agents: {}, connections: {} };
  if (file.version === 2 || "agents" in llm || "connections" in llm) {
    const agents = asObject(llm.agents);
    for (const r of LLM_ROLES) {
      const a = asObject(agents[r]);
      if (!PROVIDERS.includes(a.provider as Provider)) continue;
      const provider = a.provider as Provider;
      const model = asString(a.model, MODEL_RE);
      out.agents[r] = model ? { provider, model: canonicalModel(provider, model) } : { provider };
    }
    out.connections = parseConnections(asObject(llm.connections));
    return out;
  }
  const chosen = PROVIDERS.includes(llm.provider as Provider) ? (llm.provider as Provider) : undefined;
  const models = asObject(asObject(llm.models)[chosen ?? "anthropic"]);
  for (const r of LLM_ROLES) {
    const model = asString(models[r], MODEL_RE);
    // An agent the file never chose anything for stays unset: it already means Claude's default.
    if (chosen || model) out.agents[r] = { provider: chosen ?? "anthropic", ...(model ? { model: canonicalModel(chosen ?? "anthropic", model) } : {}) };
  }
  out.connections = parseConnections(llm);
  return out;
}

/** `host:port` or a URL, as http(s) with no credentials, query or fragment. Returns the origin plus any path prefix, with no trailing `/` or `/v1` (the editor adds `/v1`). */
export function normalizeOllamaHost(value: string): string {
  const text = value.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw new SettingsError(`"${text.slice(0, 80)}" is not a host or a URL. Use something like 127.0.0.1:11434.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new SettingsError("The Ollama address must start with http:// or https://.");
  if (url.username || url.password || url.search || url.hash) throw new SettingsError("The Ollama address cannot carry a password, a query or a fragment.");
  return `${url.origin}${stripV1(url.pathname)}`;
}

export function parsePatch(body: Record<string, unknown>): LLMPatch {
  const allowed = ["agents", "ollama_host", "ollama_connection", "allow_remote_host", "anthropic_key", "openai_key", "ollama_key"];
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) throw new SettingsError(`Unknown field(s): ${extra.join(", ")}`);
  const patch: LLMPatch = {};
  if (body.agents !== undefined) {
    const agents = body.agents as Record<string, unknown> | null;
    if (!agents || typeof agents !== "object" || Array.isArray(agents)) throw new SettingsError("agents must be an object keyed by agent");
    patch.agents = {};
    for (const [r, a] of Object.entries(agents)) {
      if (!LLM_ROLES.includes(r as LLMRole)) throw new SettingsError(`agents: unknown agent "${r}"`);
      if (a === null) {
        patch.agents[r as LLMRole] = null;
        continue;
      }
      const choice = a as { provider?: unknown; model?: unknown };
      if (typeof a !== "object" || Array.isArray(a) || !PROVIDERS.includes(choice.provider as Provider)) throw new SettingsError(`agents.${r}.provider must be one of: ${PROVIDERS.join(", ")}`);
      const provider = choice.provider as Provider;
      const m = choice.model;
      if (m !== undefined && m !== null && m !== "" && (typeof m !== "string" || !MODEL_RE.test(m.trim()))) throw new SettingsError(`agents.${r}.model is not a model name`);
      patch.agents[r as LLMRole] = { provider, model: m === undefined || m === null || m === "" ? null : canonicalModel(provider, (m as string).trim()) };
    }
  }
  if (body.ollama_host !== undefined) {
    if (body.ollama_host !== null && typeof body.ollama_host !== "string") throw new SettingsError("ollama_host must be text or null");
    patch.ollamaHost = body.ollama_host === null || body.ollama_host.trim() === "" ? null : normalizeOllamaHost(body.ollama_host);
  }
  if (body.ollama_connection !== undefined) {
    if (body.ollama_connection !== null && !OLLAMA_CONNECTIONS.includes(body.ollama_connection as OllamaConnection)) throw new SettingsError(`ollama_connection must be one of: ${OLLAMA_CONNECTIONS.join(", ")}`);
    patch.ollamaVia = body.ollama_connection as OllamaConnection | null;
  }
  if (body.allow_remote_host !== undefined) {
    if (typeof body.allow_remote_host !== "boolean") throw new SettingsError("allow_remote_host must be true or false");
    patch.allowRemoteHost = body.allow_remote_host;
  }
  if (body.anthropic_key !== undefined) patch.anthropicKey = parseKey(body.anthropic_key, "The Anthropic key");
  if (body.openai_key !== undefined) patch.openaiKey = parseKey(body.openai_key, "The OpenAI key");
  if (body.ollama_key !== undefined) patch.ollamaKey = parseKey(body.ollama_key, "The Ollama key");
  if (Object.keys(patch).length === 0) throw new SettingsError(`Expected one of: ${allowed.join(", ")}`);
  return patch;
}

// ---------------------------------------------------------------------------
// Applying and merging: pure
// ---------------------------------------------------------------------------

/** The saved settings after the patch. Throws a SettingsError when the result cannot run. */
export function applyPatch(saved: SavedLLM, patch: LLMPatch): SavedLLM {
  const next: SavedLLM = { agents: { ...saved.agents }, connections: { ...saved.connections } };
  for (const [r, a] of Object.entries(patch.agents ?? {}) as [LLMRole, { provider: Provider; model?: string | null } | null][]) {
    if (a === null) delete next.agents[r];
    else next.agents[r] = a.model ? { provider: a.provider, model: a.model } : { provider: a.provider };
  }
  const c = next.connections;
  if (patch.ollamaHost !== undefined) {
    if (patch.ollamaHost === null) delete c.ollamaHost;
    else {
      if (!isLoopbackHost(patch.ollamaHost) && patch.allowRemoteHost !== true) {
        throw new SettingsError(`${patch.ollamaHost} is not on this computer. Your prompts and video frames would be sent to it. Confirm that you mean it, or use 127.0.0.1:11434.`);
      }
      c.ollamaHost = patch.ollamaHost;
    }
  }
  if (patch.ollamaVia !== undefined) {
    if (patch.ollamaVia === null) delete c.ollamaVia;
    else c.ollamaVia = patch.ollamaVia;
  }
  for (const [field, value] of [["anthropicKey", patch.anthropicKey], ["openaiKey", patch.openaiKey], ["ollamaKey", patch.ollamaKey]] as const) {
    if (value === undefined) continue;
    if (value === null) delete c[field];
    else c[field] = value;
  }
  try {
    parseLLMConfig(mergeLLMEnv({}, next));
  } catch (err) {
    throw new SettingsError(err instanceof Error ? err.message : String(err));
  }
  return next;
}

/** Which variable puts this agent in the environment's hands: its own, or the one provider and model for every agent. Null when the page decides. */
function envVarFor(env: Record<string, string | undefined>, role: LLMRole): string | null {
  for (const key of [ROLE_MODEL_ENV[role], "MAESTRO_LLM", "MAESTRO_MODEL"]) if (isSet(env[key])) return key;
  return null;
}

/**
 * `env` with the saved values filled in for every LLM variable it leaves unset. The result has the shape the editor
 * reads (`LLM_ENV_KEYS`), so one object serves the status check in this process and the child the job starts.
 * Each saved agent becomes `MAESTRO_MODEL_<AGENT>=<provider>/<model>` for an agent the environment does not decide. An
 * environment-set MAESTRO_LLM or MAESTRO_MODEL stands for every agent, so it also switches the saved agents off.
 */
export function mergeLLMEnv(env: NodeJS.ProcessEnv, saved: SavedLLM): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  const fill = (key: string, value: string | undefined) => {
    if (value !== undefined && !isSet(env[key])) out[key] = value;
  };
  for (const r of LLM_ROLES) {
    const a = saved.agents[r];
    if (a && envVarFor(env, r) === null) out[ROLE_MODEL_ENV[r]] = `${a.provider}/${a.model ?? ""}`;
  }
  const c = saved.connections;
  fill("OLLAMA_HOST", c.ollamaHost);
  fill("OLLAMA_CLOUD_VIA", c.ollamaVia);
  fill("ANTHROPIC_API_KEY", c.anthropicKey);
  fill("OPENAI_API_KEY", c.openaiKey);
  fill("OLLAMA_API_KEY", c.ollamaKey);
  return out;
}

// ---------------------------------------------------------------------------
// What the page is told
// ---------------------------------------------------------------------------

type Source = "env" | "saved" | "default";

/** The settings as the page sees them. Carries no key: only whether each is set, and by what. `readiness` is what the caller found by asking each provider. */
export function describeLLM(env: NodeJS.ProcessEnv, saved: SavedLLM, extra: { problem?: string | null; file?: string | null; readiness?: Record<string, LLMReadiness> } = {}): LLMSettings {
  const merged = mergeLLMEnv(env, saved);
  const src = (key: string, savedValue: unknown): Source => (isSet(env[key]) ? "env" : savedValue !== undefined ? "saved" : "default");

  let configError: string | null = null;
  try {
    parseLLMConfig(merged);
  } catch (err) {
    configError = err instanceof Error ? err.message : String(err);
  }

  // Ollama Cloud's model names follow the connection, so a saved or pasted id is shown the way the connection in force spells it.
  let connection: OllamaConnection = "direct";
  try {
    connection = ollamaConnection(merged);
  } catch {
    // an unusable OLLAMA_CLOUD_VIA is already reported as config_error
  }
  let choices: Record<LLMRole, AgentChoice>;
  try {
    choices = parseRoles(merged);
  } catch {
    choices = Object.fromEntries(LLM_ROLES.map((r) => [r, { provider: "anthropic" }])) as Record<LLMRole, AgentChoice>;
  }
  const agents = Object.fromEntries(
    LLM_ROLES.map((r) => {
      const envVar = envVarFor(env, r);
      const source: Source = envVar ? "env" : saved.agents[r] ? "saved" : "default";
      return [r, { provider: choices[r].provider, model: agentModel({ ollamaVia: connection }, r, choices[r]) ?? null, source, env_var: envVar }];
    }),
  ) as LLMSettings["agents"];
  const host = merged.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST;
  let loopback = true;
  try {
    loopback = isLoopbackHost(host);
  } catch {
    loopback = false;
  }
  const c = saved.connections;
  return {
    providers: PROVIDERS.map((id) => {
      const t = PROVIDER_TABLE[id];
      return {
        id,
        label: t.label,
        blurb: t.blurb,
        billing: t.billing,
        connections: t.routes
          ? OLLAMA_CONNECTIONS.map((c) => ({ id: c, label: t.routes![c].label, address: t.routes![c].address, key: t.routes![c].keyEnv ? ("ollama" as const) : null, defaults: Object.fromEntries(LLM_ROLES.map((r) => [r, t.routes![c].defaults[r]])) as LLMSettings["providers"][number]["defaults"] }))
          : null,
        key: t.keyEnv === "ANTHROPIC_API_KEY" ? "anthropic" : t.keyEnv === "OPENAI_API_KEY" ? "openai" : null,
        ollama: t.ollama ?? null,
        pi: t.piProvider ?? null,
        defaults: Object.fromEntries(LLM_ROLES.map((r) => [r, t.defaults[r] ?? null])) as LLMSettings["providers"][number]["defaults"],
        known: [...t.known],
        recommend: (t.recommend ?? []).map((x) => ({ ...x })),
      };
    }),
    agents,
    connections: {
      ollama_host: { value: host, source: src("OLLAMA_HOST", c.ollamaHost), loopback },
      ollama_connection: { value: connection, source: src("OLLAMA_CLOUD_VIA", c.ollamaVia) },
      keys: {
        anthropic: isSet(env.ANTHROPIC_API_KEY) ? "env" : c.anthropicKey ? "saved" : null,
        openai: isSet(env.OPENAI_API_KEY) ? "env" : c.openaiKey ? "saved" : null,
        ollama: isSet(env.OLLAMA_API_KEY) ? "env" : c.ollamaKey ? "saved" : null,
      },
    },
    readiness: extra.readiness ?? {},
    config_error: configError ?? extra.problem ?? null,
    file: extra.file ?? null,
    machine: { memory_gb: Math.round(totalmem() / 2 ** 30), free_gb: Math.round((freemem() / 2 ** 30) * 10) / 10, cpus: availableParallelism() },
  };
}

// ---------------------------------------------------------------------------
// The store: the file, or memory for a server made in a test
// ---------------------------------------------------------------------------

export interface SettingsStore {
  /** The saved settings. `problem` says why the file could not be read; writes are refused while it stands. */
  read(): { saved: SavedLLM; problem: string | null };
  update(patch: LLMPatch): SavedLLM;
  /** `base` with the saved values filled in. Called at the start of each job and each status check. */
  llmEnv(base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  /** The saved provider keys, for this process only: none of them is part of `llmEnv`. */
  providerKeys(): SavedProviderKeys;
  updateProviderKeys(patch: ProviderKeyPatch): SavedProviderKeys;
  /** Where the settings live, for the page to say so. Null for the in-memory store. */
  path: string | null;
}

const EMPTY: SavedLLM = { agents: {}, connections: {} };

export function createSettingsStore(path: string | null): SettingsStore {
  let memory: { saved: SavedLLM; studio: SavedProviderKeys } = { saved: EMPTY, studio: {} };
  const load = (): { saved: SavedLLM; studio: SavedProviderKeys; problem: string | null } => {
    if (path === null) return { ...memory, problem: null };
    if (!existsSync(path)) return { saved: EMPTY, studio: {}, problem: null };
    try {
      const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
      return { saved: parseSaved(raw), studio: parseSavedProviderKeys(asObject(raw).studio), problem: null };
    } catch {
      return { saved: EMPTY, studio: {}, problem: `${path} is not valid JSON, so no saved setting is in use. Fix or delete it, then save again.` };
    }
  };
  /** What a save starts from: both halves, so that writing one keeps the other. */
  const loadForWrite = () => {
    const current = load();
    if (current.problem) throw new SettingsError(current.problem, 409);
    return current;
  };
  const save = (saved: SavedLLM, studio: SavedProviderKeys) => {
    if (path === null) memory = { saved, studio };
    else writeAtomic(path, `${JSON.stringify({ version: 2, llm: saved, ...(Object.keys(studio).length ? { studio } : {}) }, null, 2)}\n`);
  };
  const read = (): { saved: SavedLLM; problem: string | null } => {
    const { saved, problem } = load();
    return { saved, problem };
  };
  return {
    path,
    read,
    update(patch) {
      const { saved, studio } = loadForWrite();
      const next = applyPatch(saved, patch);
      save(next, studio);
      return next;
    },
    llmEnv: (base = process.env) => mergeLLMEnv(base, read().saved),
    providerKeys: () => ({ ...load().studio }),
    updateProviderKeys(patch) {
      const { saved, studio } = loadForWrite();
      const next = applyProviderKeyPatch(studio, patch);
      save(saved, next);
      return { ...next };
    },
  };
}

/** Write to a private temp file in the same folder, then rename over the target: a reader sees the old file or the new one. */
function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, path);
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
    rmSync(tmp, { force: true });
    throw err;
  }
}
