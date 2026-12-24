/**
 * Settings routes: the AI models (a provider and model per agent, how Ollama Cloud is reached, the Ollama host, three API keys).
 *
 * Every state-changing route here passes the server's Origin and Host guard first (`guardRequest`), so a web page in
 * the browser cannot reach them. No response carries a key: the page learns only whether one is set. A model download
 * is the `ollama.pull` job (`POST /api/jobs`), so its progress rides the existing live stream.
 */
import { relative } from "node:path";
import type { SpeechStatus, LLMModelList, LLMModelLists, LLMModelOption, LLMReadiness, LLMSettings, LLMTestReport, LLMTestResult, ProviderKeysStatus } from "../../../../../apps/studio/src/lib/contract.ts";
import { checkLLM, liveLLM, notReady } from "../../../../../packages/editor/src/llm.ts";
import { DEFAULT_OLLAMA_HOST, LLM_ROLES, ollamaConnection, parseLLMConfig, PROVIDER_TABLE, PROVIDERS, resolveRole } from "../../../../../packages/editor/src/llm-config.ts";
import type { LLMConfig, Provider } from "../../../../../packages/editor/src/llm-config.ts";
import { piEnv } from "../../../../../packages/editor/src/llm-pi.ts";
import { whisperModel } from "../../../../../packages/editor/src/speech.ts";
import { run } from "../../../../../packages/editor/src/proc.ts";
import { PROJECT_ROOT } from "../../../../lib/env.ts";
import { listOllama, listOllamaCloud, ollamaRoot } from "../../../../lib/studio/ollama.ts";
import { describeProviderKeys, parseProviderKeyPatch } from "../../../../lib/studio/provider-keys.ts";
import { describeLLM, parsePatch, SettingsError } from "../../../../lib/studio/settings.ts";
import { HttpError, json, optBool, readJsonBody, type RouteContext } from "../http.ts";

type App = RouteContext["app"];

const READY_MS = 8000;

/** Each provider asked once: ready, or why not. Never throws and never waits long on one. A config that cannot run marks every provider with that reason. */
async function readinessOf(env: NodeJS.ProcessEnv): Promise<Record<string, LLMReadiness>> {
  let config: LLMConfig;
  try {
    config = parseLLMConfig(env);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return Object.fromEntries(PROVIDERS.map((p) => [p, { ok: false, detail }]));
  }
  const ask = (p: Provider) =>
    Promise.race([checkLLM(config, p), new Promise<{ ok: false; detail: string }>((done) => setTimeout(() => done({ ok: false, detail: `${PROVIDER_TABLE[p].label} did not answer in time.` }), READY_MS).unref())]);
  return Object.fromEntries(await Promise.all(PROVIDERS.map(async (p) => {
    const { ok, detail, missing } = (await ask(p)) as LLMReadiness;
    return [p, { ok, detail, ...(missing ? { missing } : {}) }] as const;
  })));
}

const view = async (app: App): Promise<LLMSettings> => {
  const { saved, problem } = app.settings.read();
  // Inside the project: `data/settings.json`. Elsewhere (STUDIO_SETTINGS): the full path.
  const rel = app.settings.path ? relative(PROJECT_ROOT, app.settings.path) : null;
  return describeLLM(process.env, saved, { problem, file: rel === null || rel.startsWith("..") ? app.settings.path : rel, readiness: await readinessOf(app.settings.llmEnv()) });
};

const refused = (err: unknown): never => {
  if (err instanceof SettingsError) throw new HttpError(err.status, err.message);
  throw err;
};

/** `GET /api/settings/llm` */
export async function getLLMSettingsRoute({ app }: RouteContext): Promise<Response> {
  return json(await view(app));
}

/** `GET /api/settings/speech`: is speech recognition downloaded, so an edit of footage can be transcribed offline? Reads the caches only. */
export async function speechStatusRoute({ app }: RouteContext): Promise<Response> {
  const env = app.settings.llmEnv();
  const detail = await app.speech.problem(env);
  return json({ ready: detail === null, model: whisperModel(env), detail } satisfies SpeechStatus);
}

/** `PUT /api/settings/llm`: change any of agents (a provider and model each), ollama_connection, ollama_host, the three keys. Answers with the settings now in force. */
export async function putLLMSettingsRoute({ req, app }: RouteContext): Promise<Response> {
  const body = await readJsonBody(req);
  try {
    app.settings.update(parsePatch(body));
  } catch (err) {
    refused(err);
  }
  return json(await view(app));
}

const providerView = (app: App): ProviderKeysStatus => ({ keys: describeProviderKeys(app.settings.providerKeys(), app.keyEnv), problem: app.settings.read().problem });

/** `GET /api/settings/providers`: which Studio provider keys are set, and by what. */
export async function getProviderKeysRoute({ app }: RouteContext): Promise<Response> {
  return json(providerView(app));
}

/** `PUT /api/settings/providers`: save any of the provider keys, or `null` to remove one. */
export async function putProviderKeysRoute({ req, app }: RouteContext): Promise<Response> {
  const body = await readJsonBody(req);
  try {
    app.settings.updateProviderKeys(parseProviderKeyPatch(body));
  } catch (err) {
    refused(err);
  }
  return json(providerView(app));
}

const PI_LIST_MS = 8000;

/** `pi --list-models` prints a table: provider, model, ..., images (yes/no). With `only`, just that Pi provider's rows, as bare ids. */
async function piModels(only?: string): Promise<LLMModelOption[]> {
  const out = await Promise.race([
    run("pi", ["--list-models"], { env: piEnv(process.env) }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("pi did not answer")), PI_LIST_MS).unref()),
  ]).catch((err: unknown) => {
    throw new Error(/ENOENT|not found/i.test(String(err)) ? "the pi binary is not on PATH" : err instanceof Error ? err.message : String(err));
  });
  const models: LLMModelOption[] = [];
  for (const line of out.stdout.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 3 || cols[0] === "provider") continue;
    if (only && cols[0] !== only) continue;
    models.push({ id: only ? cols[1] : `${cols[0]}/${cols[1]}`, vision: cols.at(-1) === "yes", tools: null, size: null });
  }
  return models;
}

/** What one provider's picker offers. Live for Ollama (ollama.com direct, or the app's cloud and local models) and Pi; a fixed list otherwise. */
async function modelsOf(app: App, provider: Provider): Promise<LLMModelList> {
  const info = PROVIDER_TABLE[provider];
  const reply = (r: Omit<LLMModelList, "provider">): LLMModelList => ({ provider, ...r });

  if (provider === "ollama" && ollamaConnection(app.settings.llmEnv()) === "direct") {
    // ollama.com is not asked until the user has connected it with a key: opening Settings must not reach out to a company they never chose.
    if (!app.settings.llmEnv().OLLAMA_API_KEY?.trim()) return reply({ source: "live", error: "Add an Ollama API key to list the models on ollama.com.", other_count: 0, models: [] });
    // ollama.com's own list: public, so no key is sent to read it. Only models that call tools can run the agents.
    try {
      const { models, hidden } = await listOllamaCloud();
      return reply({ source: "live", error: null, other_count: hidden, models: models.map((m) => ({ id: m.id, vision: m.vision, tools: m.tools, size: m.size })) });
    } catch (err) {
      return reply({ source: "live", error: `ollama.com is not reachable (${err instanceof Error ? err.message : err}).`, other_count: 0, models: [] });
    }
  }
  if (info.ollama) {
    let root = "";
    try {
      root = ollamaRoot(app.settings.llmEnv().OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST);
      const all = await listOllama(root);
      const wanted = all.filter((m) => m.cloud === (info.ollama === "cloud"));
      return reply({ source: "live", error: null, other_count: all.length - wanted.length, models: wanted.map((m) => ({ id: m.id, vision: m.vision, tools: m.tools, size: m.size })) });
    } catch (err) {
      return reply({ source: "live", error: `Ollama is not reachable${root ? ` at ${root}` : ""} (${err instanceof Error ? err.message : err}). Start it with "ollama serve".`, other_count: 0, models: [] });
    }
  }
  if (provider === "pi" || info.piProvider) {
    try {
      return reply({ source: "live", error: null, other_count: 0, models: await piModels(info.piProvider) });
    } catch (err) {
      return reply({ source: "live", error: `Could not list Pi's models: ${err instanceof Error ? err.message : err}`, other_count: 0, models: [] });
    }
  }
  return reply({ source: "static", error: null, other_count: 0, models: info.known.map((m) => ({ id: m, vision: true, tools: true, size: null })) });
}

/** `GET /api/settings/llm/models?provider=` lists one provider's models; with no provider, every provider's, by id, so one picker can offer them all. */
export async function llmModelsRoute({ url, app }: RouteContext): Promise<Response> {
  const id = url.searchParams.get("provider");
  if (id === null) {
    const lists = await Promise.all(PROVIDERS.map((p) => modelsOf(app, p)));
    return json({ lists: Object.fromEntries(lists.map((l) => [l.provider, l])) } satisfies LLMModelLists);
  }
  if (!PROVIDERS.includes(id as Provider)) throw new HttpError(400, `provider must be one of: ${PROVIDERS.join(", ")}`);
  return json(await modelsOf(app, id as Provider));
}

const TEST_CALL_MS = 120_000;
const TEST_SCHEMA = { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } };
/** The agent a provider's one tiny test message is sent as: the cheapest one that uses it. */
const TEST_ROLE_ORDER = ["captioner", "cutter", "storyEditor", "critic"] as const;

/**
 * `POST /api/settings/llm/test` `{call?: true}` or `{provider}`: every provider the agents use, each checked once with `checkLLM`, and with
 * `call` one tiny real request to each that is ready. `provider` checks that provider alone, used or not, and makes no call.
 */
export async function testLLMRoute({ req, app }: RouteContext): Promise<Response> {
  const body = await readJsonBody(req);
  const extra = Object.keys(body).filter((k) => k !== "call" && k !== "provider");
  if (extra.length) throw new HttpError(400, `Unknown field(s): ${extra.join(", ")}`);
  const call = optBool(body, "call") === true;
  const other = body.provider;
  if (other !== undefined && (!PROVIDERS.includes(other as Provider) || call)) throw new HttpError(400, `provider must be one of: ${PROVIDERS.join(", ")}, and cannot be combined with call`);

  let config: LLMConfig;
  try {
    config = parseLLMConfig(app.settings.llmEnv());
  } catch (err) {
    return json({ ok: false, detail: err instanceof Error ? err.message : String(err), results: [] } satisfies LLMTestReport);
  }
  const providers = other ? [other as Provider] : PROVIDERS.filter((p) => LLM_ROLES.some((r) => config.roles[r].provider === p));
  const results = await Promise.all(providers.map(async (provider): Promise<LLMTestResult> => {
    const result: LLMTestResult = await checkLLM(config, provider);
    const role = TEST_ROLE_ORDER.find((r) => config.roles[r].provider === provider);
    if (!call || !result.ok || !role) return result;
    const model = resolveRole(config, role).model ?? "the model Pi picks";
    const started = Date.now();
    try {
      await liveLLM({ ...config, timeoutMs: Math.min(config.timeoutMs, TEST_CALL_MS) })({ role, system: "You are a connection test.", prompt: "Reply by calling the tool with ok set to true.", schema: TEST_SCHEMA });
      result.call = { ok: true, model, ms: Date.now() - started, detail: `${model} answered.` };
    } catch (err) {
      result.call = { ok: false, model, ms: Date.now() - started, detail: redact(err instanceof Error ? err.message : String(err), config) };
    }
    return result;
  }));
  const problem = notReady(results as { provider: Provider; ok: boolean; detail: string }[]);
  return json({ ok: problem === null, detail: problem ?? "Every provider is ready.", results } satisfies LLMTestReport);
}

/** An error text can quote a request; make sure it never carries a key. */
export function redact(text: string, config: LLMConfig): string {
  const keys = [config.connections.anthropicKey, config.connections.openaiKey, config.connections.ollamaKey].filter((k): k is string => !!k);
  return keys.reduce((t, k) => t.split(k).join("[key]"), text).replace(/\s+/g, " ").slice(0, 400);
}
