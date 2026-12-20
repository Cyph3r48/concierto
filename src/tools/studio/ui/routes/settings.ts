/**
 * Settings routes: the AI model (provider, a model per agent, how Ollama Cloud is reached, the Ollama host, three API keys).
 *
 * Every state-changing route here passes the server's Origin and Host guard first (`guardRequest`), so a web page in
 * the browser cannot reach them. No response carries a key: the page learns only whether one is set. A model download
 * is the `ollama.pull` job (`POST /api/jobs`), so its progress rides the existing live stream.
 */
import { relative } from "node:path";
import type { LLMModelList, LLMModelOption, LLMSettings, LLMTestResult } from "../../../../../apps/studio/src/lib/contract.ts";
import { checkLLM, liveLLM } from "../../../../../packages/editor/src/llm.ts";
import { DEFAULT_OLLAMA_HOST, modelFor, ollamaConnection, parseLLMConfig, PROVIDER_TABLE, PROVIDERS } from "../../../../../packages/editor/src/llm-config.ts";
import type { Provider } from "../../../../../packages/editor/src/llm-config.ts";
import { piEnv } from "../../../../../packages/editor/src/llm-pi.ts";
import { run } from "../../../../../packages/editor/src/proc.ts";
import { PROJECT_ROOT } from "../../../../lib/env.ts";
import { listOllama, listOllamaCloud, ollamaRoot } from "../../../../lib/studio/ollama.ts";
import { describeLLM, parsePatch, SettingsError } from "../../../../lib/studio/settings.ts";
import { HttpError, json, optBool, readJsonBody, type RouteContext } from "../http.ts";

type App = RouteContext["app"];

const view = (app: App): LLMSettings => {
  const { saved, problem } = app.settings.read();
  // Inside the project: `data/settings.json`. Elsewhere (STUDIO_SETTINGS): the full path.
  const rel = app.settings.path ? relative(PROJECT_ROOT, app.settings.path) : null;
  return describeLLM(process.env, saved, { problem, file: rel === null || rel.startsWith("..") ? app.settings.path : rel });
};

const refused = (err: unknown): never => {
  if (err instanceof SettingsError) throw new HttpError(err.status, err.message);
  throw err;
};

/** `GET /api/settings/llm` */
export function getLLMSettingsRoute({ app }: RouteContext): Response {
  return json(view(app));
}

/** `PUT /api/settings/llm`: change any of provider, models, ollama_connection, ollama_host, the three keys. Answers with the settings now in force. */
export async function putLLMSettingsRoute({ req, app }: RouteContext): Promise<Response> {
  const body = await readJsonBody(req);
  try {
    app.settings.update(parsePatch(body));
  } catch (err) {
    refused(err);
  }
  return json(view(app));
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

/** `GET /api/settings/llm/models?provider=`: what the picker offers. Live for Ollama (ollama.com direct, or the app's cloud and local models) and Pi; a fixed list otherwise. */
export async function llmModelsRoute({ url, app }: RouteContext): Promise<Response> {
  const id = url.searchParams.get("provider") ?? "";
  if (!PROVIDERS.includes(id as Provider)) throw new HttpError(400, `provider must be one of: ${PROVIDERS.join(", ")}`);
  const provider = id as Provider;
  const info = PROVIDER_TABLE[provider];
  const reply = (r: Omit<LLMModelList, "provider">) => json({ provider, ...r } satisfies LLMModelList);

  if (provider === "ollama" && ollamaConnection(app.settings.llmEnv()) === "direct") {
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

const TEST_CALL_MS = 120_000;
const TEST_SCHEMA = { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } };

/** `POST /api/settings/llm/test` `{call?: true}` or `{provider}`: checkLLM on the settings in force, and with `call` one tiny real request. `provider` checks another provider's readiness and makes no call. */
export async function testLLMRoute({ req, app }: RouteContext): Promise<Response> {
  const body = await readJsonBody(req);
  const extra = Object.keys(body).filter((k) => k !== "call" && k !== "provider");
  if (extra.length) throw new HttpError(400, `Unknown field(s): ${extra.join(", ")}`);
  const call = optBool(body, "call") === true;
  const other = body.provider;
  if (other !== undefined && (!PROVIDERS.includes(other as Provider) || call)) throw new HttpError(400, `provider must be one of: ${PROVIDERS.join(", ")}, and cannot be combined with call`);

  let config: ReturnType<typeof parseLLMConfig>;
  try {
    config = parseLLMConfig(app.settings.llmEnv(), { provider: other as string | undefined });
  } catch (err) {
    return json({ provider: "", ok: false, detail: err instanceof Error ? err.message : String(err) } satisfies LLMTestResult);
  }
  const status = await checkLLM(config);
  const result: LLMTestResult = { ...status };
  if (call && status.ok) {
    const model = modelFor(config, "captioner") ?? "the model Pi picks";
    const started = Date.now();
    try {
      await liveLLM({ ...config, timeoutMs: Math.min(config.timeoutMs, TEST_CALL_MS) })({ role: "captioner", system: "You are a connection test.", prompt: "Reply by calling the tool with ok set to true.", schema: TEST_SCHEMA });
      result.call = { ok: true, model, ms: Date.now() - started, detail: `${model} answered.` };
    } catch (err) {
      result.call = { ok: false, model, ms: Date.now() - started, detail: redact(err instanceof Error ? err.message : String(err), config) };
    }
  }
  return json(result);
}

/** An error text can quote a request; make sure it never carries the key. */
export function redact(text: string, config: ReturnType<typeof parseLLMConfig>): string {
  const key = "apiKey" in config ? config.apiKey : undefined;
  return (key ? text.split(key).join("[key]") : text).replace(/\s+/g, " ").slice(0, 400);
}
