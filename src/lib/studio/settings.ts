/**
 * The saved AI-model settings: which provider, which model per agent, how Ollama Cloud is reached, the Ollama host and the three API keys.
 *
 * One file, `data/settings.json` (override with STUDIO_SETTINGS), mode 0600, written atomically. `data/` is not in git.
 * The environment always wins: a variable that is set (in the shell or in `.env`) beats the saved value for that field,
 * and the page shows which one is in force. The editor job reads the file when it starts, so a change needs no restart.
 *
 * Keys are write-only. Nothing here returns one to a caller that serves a browser: `describeLLM` says only whether a key
 * is set and where it came from.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { availableParallelism, freemem, totalmem } from "node:os";
import { dirname, join } from "node:path";
import type { LLMSettings } from "../../../apps/studio/src/lib/contract.ts";
import { canonicalModel, DEFAULT_OLLAMA_HOST, defaultsFor, isLoopbackHost, LLM_ROLES, OLLAMA_CONNECTIONS, ollamaConnection, parseLLMConfig, PROVIDER_TABLE, PROVIDERS, ROLE_MODEL_ENV, stripV1 } from "../../../packages/editor/src/llm-config.ts";
import type { OllamaConnection, Provider } from "../../../packages/editor/src/llm-config.ts";
import type { LLMRole } from "../../../packages/editor/src/types.ts";
import { PROJECT_ROOT } from "../env.ts";

export type RoleModels = Partial<Record<LLMRole, string>>;

export interface SavedLLM {
  provider?: Provider;
  /** Each provider keeps its own choices, so switching away and back loses nothing. */
  models: Partial<Record<Provider, RoleModels>>;
  ollamaHost?: string;
  /** How Ollama Cloud is reached. Unset: direct, unless a host is saved or set (an Ollama app on that host). */
  ollamaVia?: OllamaConnection;
  anthropicKey?: string;
  openaiKey?: string;
  ollamaKey?: string;
}

/** What a PUT may change. `null` clears a field. */
export interface LLMPatch {
  provider?: Provider;
  models?: Partial<Record<Provider, Partial<Record<LLMRole, string | null>>>>;
  ollamaHost?: string | null;
  /** The user confirmed that `ollamaHost` is not on this computer. */
  allowRemoteHost?: boolean;
  ollamaVia?: OllamaConnection | null;
  anthropicKey?: string | null;
  openaiKey?: string | null;
  ollamaKey?: string | null;
}

/** A refusal with words the operator can act on. The route answers it with `status`. */
export class SettingsError extends Error {
  constructor(message: string, readonly status: 400 | 409 = 400) {
    super(message);
  }
}

export const DEFAULT_SETTINGS_FILE = join(PROJECT_ROOT, "data", "settings.json");
export const settingsPath = (): string => process.env.STUDIO_SETTINGS?.trim() || DEFAULT_SETTINGS_FILE;

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const KEY_RE = /^[\x21-\x7e]{8,400}$/;
const isSet = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";

// ---------------------------------------------------------------------------
// Parsing: the file (tolerant) and a request (strict)
// ---------------------------------------------------------------------------

const asString = (v: unknown, ok: RegExp): string | undefined => (typeof v === "string" && ok.test(v) ? v : undefined);

/** The file is the owner's to edit, so a field that does not fit is dropped, not fatal. */
export function parseSaved(raw: unknown): SavedLLM {
  const llm = (raw && typeof raw === "object" ? (raw as { llm?: unknown }).llm : null) as Record<string, unknown> | null;
  const out: SavedLLM = { models: {} };
  if (!llm || typeof llm !== "object") return out;
  if (PROVIDERS.includes(llm.provider as Provider)) out.provider = llm.provider as Provider;
  const models = llm.models && typeof llm.models === "object" ? (llm.models as Record<string, unknown>) : {};
  for (const p of PROVIDERS) {
    const per = models[p] && typeof models[p] === "object" ? (models[p] as Record<string, unknown>) : {};
    const kept: RoleModels = {};
    for (const r of LLM_ROLES) {
      const m = asString(per[r], MODEL_RE);
      if (m) kept[r] = canonicalModel(p, m);
    }
    if (Object.keys(kept).length) out.models[p] = kept;
  }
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

function parseKey(v: unknown, label: string): string | null {
  if (v === null || v === "") return null;
  if (typeof v !== "string" || !KEY_RE.test(v.trim())) throw new SettingsError(`${label} must be 8 to 400 visible characters with no spaces.`);
  return v.trim();
}

export function parsePatch(body: Record<string, unknown>): LLMPatch {
  const allowed = ["provider", "models", "ollama_host", "ollama_connection", "allow_remote_host", "anthropic_key", "openai_key", "ollama_key"];
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) throw new SettingsError(`Unknown field(s): ${extra.join(", ")}`);
  const patch: LLMPatch = {};
  if (body.provider !== undefined) {
    if (!PROVIDERS.includes(body.provider as Provider)) throw new SettingsError(`provider must be one of: ${PROVIDERS.join(", ")}`);
    patch.provider = body.provider as Provider;
  }
  if (body.models !== undefined) {
    const models = body.models as Record<string, unknown> | null;
    if (!models || typeof models !== "object" || Array.isArray(models)) throw new SettingsError("models must be an object keyed by provider");
    patch.models = {};
    for (const [p, per] of Object.entries(models)) {
      if (!PROVIDERS.includes(p as Provider)) throw new SettingsError(`models: unknown provider "${p}"`);
      if (!per || typeof per !== "object" || Array.isArray(per)) throw new SettingsError(`models.${p} must be an object keyed by agent`);
      const roles: Partial<Record<LLMRole, string | null>> = {};
      for (const [r, m] of Object.entries(per)) {
        if (!LLM_ROLES.includes(r as LLMRole)) throw new SettingsError(`models.${p}: unknown agent "${r}"`);
        if (m !== null && m !== "" && (typeof m !== "string" || !MODEL_RE.test(m.trim()))) throw new SettingsError(`models.${p}.${r} is not a model name`);
        roles[r as LLMRole] = m === null || m === "" ? null : canonicalModel(p as Provider, (m as string).trim());
      }
      patch.models[p as Provider] = roles;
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
  const next: SavedLLM = { ...saved, models: structuredClone(saved.models) };
  if (patch.provider !== undefined) next.provider = patch.provider;
  for (const [p, roles] of Object.entries(patch.models ?? {}) as [Provider, Partial<Record<LLMRole, string | null>>][]) {
    const kept: RoleModels = { ...next.models[p] };
    for (const [r, m] of Object.entries(roles) as [LLMRole, string | null][]) {
      if (m === null) delete kept[r];
      else kept[r] = m;
    }
    if (Object.keys(kept).length) next.models[p] = kept;
    else delete next.models[p];
  }
  if (patch.ollamaHost !== undefined) {
    if (patch.ollamaHost === null) delete next.ollamaHost;
    else {
      if (!isLoopbackHost(patch.ollamaHost) && patch.allowRemoteHost !== true) {
        throw new SettingsError(`${patch.ollamaHost} is not on this computer. Your prompts and video frames would be sent to it. Confirm that you mean it, or use 127.0.0.1:11434.`);
      }
      next.ollamaHost = patch.ollamaHost;
    }
  }
  if (patch.ollamaVia !== undefined) {
    if (patch.ollamaVia === null) delete next.ollamaVia;
    else next.ollamaVia = patch.ollamaVia;
  }
  for (const [field, value] of [["anthropicKey", patch.anthropicKey], ["openaiKey", patch.openaiKey], ["ollamaKey", patch.ollamaKey]] as const) {
    if (value === undefined) continue;
    if (value === null) delete next[field];
    else next[field] = value;
  }
  try {
    parseLLMConfig(mergeLLMEnv({}, next));
  } catch (err) {
    throw new SettingsError(err instanceof Error ? err.message : String(err));
  }
  return next;
}

/** The provider that is in force: the environment's, else the saved one, else Claude. Null when MAESTRO_LLM is not a provider. */
function effectiveProvider(env: Record<string, string | undefined>, saved: SavedLLM): Provider | null {
  if (isSet(env.MAESTRO_LLM)) {
    const p = env.MAESTRO_LLM.trim().toLowerCase();
    return PROVIDERS.includes(p as Provider) ? (p as Provider) : null;
  }
  return saved.provider ?? "anthropic";
}

/**
 * `env` with the saved values filled in for every LLM variable it leaves unset. The result has the shape the editor
 * reads (`LLM_ENV_KEYS`), so one object serves the status check in this process and the child the job starts.
 * An environment-set MAESTRO_MODEL stands for every agent, so it also switches off the saved per-agent choices.
 */
export function mergeLLMEnv(env: NodeJS.ProcessEnv, saved: SavedLLM): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  const fill = (key: string, value: string | undefined) => {
    if (value !== undefined && !isSet(env[key])) out[key] = value;
  };
  fill("MAESTRO_LLM", saved.provider);
  const provider = effectiveProvider(env, saved);
  if (provider && !isSet(env.MAESTRO_MODEL)) for (const r of LLM_ROLES) fill(ROLE_MODEL_ENV[r], saved.models[provider]?.[r]);
  fill("OLLAMA_HOST", saved.ollamaHost);
  fill("OLLAMA_CLOUD_VIA", saved.ollamaVia);
  fill("ANTHROPIC_API_KEY", saved.anthropicKey);
  fill("OPENAI_API_KEY", saved.openaiKey);
  fill("OLLAMA_API_KEY", saved.ollamaKey);
  return out;
}

// ---------------------------------------------------------------------------
// What the page is told
// ---------------------------------------------------------------------------

type Source = "env" | "saved" | "default";

/** The settings as the page sees them. Carries no key: only whether each is set, and by what. */
export function describeLLM(env: NodeJS.ProcessEnv, saved: SavedLLM, extra: { problem?: string | null; file?: string | null } = {}): LLMSettings {
  const merged = mergeLLMEnv(env, saved);
  const provider = effectiveProvider(env, saved) ?? "anthropic";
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
  const spell = (p: Provider, id: string) => canonicalModel(p, id, p === "ollama" ? connection : undefined);
  const models = {} as LLMSettings["models"];
  for (const r of LLM_ROLES) {
    const envModel = isSet(env[ROLE_MODEL_ENV[r]]) ? env[ROLE_MODEL_ENV[r]]!.trim() : isSet(env.MAESTRO_MODEL) ? env.MAESTRO_MODEL.trim() : null;
    const roleEnv = envModel === null ? null : spell(provider, envModel);
    const savedModel = saved.models[provider]?.[r];
    models[r] = roleEnv ? { model: roleEnv, source: "env" } : savedModel ? { model: spell(provider, savedModel), source: "saved" } : { model: defaultsFor(provider, provider === "ollama" ? connection : undefined)[r] ?? null, source: "default" };
  }
  const host = merged.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST;
  let loopback = true;
  try {
    loopback = isLoopbackHost(host);
  } catch {
    loopback = false;
  }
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
    provider: { id: provider, source: src("MAESTRO_LLM", saved.provider) },
    models,
    saved_models: Object.fromEntries(PROVIDERS.flatMap((p) => (saved.models[p] ? [[p, Object.fromEntries(Object.entries(saved.models[p]!).map(([r, m]) => [r, spell(p, m)]))]] : []))),
    ollama_host: { value: host, source: src("OLLAMA_HOST", saved.ollamaHost), loopback },
    ollama_connection: { value: connection, source: src("OLLAMA_CLOUD_VIA", saved.ollamaVia) },
    keys: {
      anthropic: isSet(env.ANTHROPIC_API_KEY) ? "env" : saved.anthropicKey ? "saved" : null,
      openai: isSet(env.OPENAI_API_KEY) ? "env" : saved.openaiKey ? "saved" : null,
      ollama: isSet(env.OLLAMA_API_KEY) ? "env" : saved.ollamaKey ? "saved" : null,
    },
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
  /** Where the settings live, for the page to say so. Null for the in-memory store. */
  path: string | null;
}

const EMPTY: SavedLLM = { models: {} };

export function createSettingsStore(path: string | null): SettingsStore {
  let memory: SavedLLM = EMPTY;
  const read = (): { saved: SavedLLM; problem: string | null } => {
    if (path === null) return { saved: memory, problem: null };
    if (!existsSync(path)) return { saved: EMPTY, problem: null };
    try {
      return { saved: parseSaved(JSON.parse(readFileSync(path, "utf8"))), problem: null };
    } catch {
      return { saved: EMPTY, problem: `${path} is not valid JSON, so no saved setting is in use. Fix or delete it, then save again.` };
    }
  };
  return {
    path,
    read,
    update(patch) {
      const { saved, problem } = read();
      if (problem) throw new SettingsError(problem, 409);
      const next = applyPatch(saved, patch);
      if (path === null) memory = next;
      else writeAtomic(path, `${JSON.stringify({ version: 1, llm: next }, null, 2)}\n`);
      return next;
    },
    llmEnv: (base = process.env) => mergeLLMEnv(base, read().saved),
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
