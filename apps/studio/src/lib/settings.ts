/**
 * The Settings page's logic with no React in it: the draft of what the user is editing, the request that saves it,
 * the model picker's groups, and what a model can do. Tested in settings.test.ts.
 */
import type { Job, LLMConnectionInfo, LLMModelList, LLMModelOption, LLMProviderInfo, LLMRoleId, LLMSettings } from "./contract.ts";
import { JOB_KIND_OLLAMA_PULL, JOB_KIND_SPEECH_FETCH, LLM_ROLE_IDS } from "./contract.ts";

export const ROLE_INFO: Record<LLMRoleId, { label: string; does: string }> = {
  storyEditor: { label: "Story Editor", does: "Plans the cut: what stays, what goes, in what order." },
  cutter: { label: "Cutter", does: "Places the trims and cuts on the timeline." },
  captioner: { label: "Captioner", does: "Writes the on-screen captions." },
  critic: { label: "Critic", does: "Watches the result and raises what to fix. It looks at frames, so it needs a model that can see images." },
};

/** One agent's choice as the page edits it. An empty model means Pi's own pick (the only provider with no default model of its own). */
export interface AgentDraft {
  provider: string;
  model: string;
}

/** What the user is editing. */
export interface Draft {
  agents: Record<LLMRoleId, AgentDraft>;
  host: string;
  allowRemote: boolean;
  anthropicKey: string;
  openaiKey: string;
  ollamaKey: string;
}

/** The settings in force, as the page first shows them. `keep` carries what the user typed that is not an agent's choice (an address, a key). */
export function draftFor(s: LLMSettings, keep?: Draft): Draft {
  const agents = Object.fromEntries(LLM_ROLE_IDS.map((r) => [r, { provider: s.agents[r].provider, model: s.agents[r].model ?? "" }])) as Record<LLMRoleId, AgentDraft>;
  return { agents, host: keep?.host ?? s.connections.ollama_host.value, allowRemote: keep?.allowRemote ?? false, anthropicKey: keep?.anthropicKey ?? "", openaiKey: keep?.openaiKey ?? "", ollamaKey: keep?.ollamaKey ?? "" };
}

/** The PUT body that turns the saved settings into the draft; empty when nothing changed. Fields the environment sets are never sent. */
export function patchFromDraft(s: LLMSettings, d: Draft): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const agents: Record<string, { provider: string; model: string | null }> = {};
  for (const r of LLM_ROLE_IDS) {
    const was = s.agents[r];
    if (was.source === "env") continue;
    const now = d.agents[r];
    if (now.provider !== was.provider || now.model.trim() !== (was.model ?? "")) agents[r] = { provider: now.provider, model: now.model.trim() || null };
  }
  if (Object.keys(agents).length) patch.agents = agents;
  const host = d.host.trim();
  if (s.connections.ollama_host.source !== "env" && host !== s.connections.ollama_host.value) {
    patch.ollama_host = host || null;
    if (d.allowRemote) patch.allow_remote_host = true;
  }
  const keys = s.connections.keys;
  if (keys.anthropic !== "env" && d.anthropicKey.trim()) patch.anthropic_key = d.anthropicKey.trim();
  if (keys.openai !== "env" && d.openaiKey.trim()) patch.openai_key = d.openaiKey.trim();
  if (keys.ollama !== "env" && d.ollamaKey.trim()) patch.ollama_key = d.ollamaKey.trim();
  return patch;
}

/** The connection of an Ollama Cloud card that is in force (direct, or the app on this computer); null for a provider with none. */
export function connectionOf(info: LLMProviderInfo, s: LLMSettings): LLMConnectionInfo | null {
  return info.connections?.find((c) => c.id === s.connections.ollama_connection.value) ?? null;
}

/** The default model per agent for the provider as it is reached now: Ollama Cloud's names follow its connection. */
export const defaultsOf = (info: LLMProviderInfo, s: LLMSettings): LLMProviderInfo["defaults"] => connectionOf(info, s)?.defaults ?? info.defaults;

/** Every agent the environment does not decide on one provider, each on that provider's default model for it. */
export function allOnProvider(s: LLMSettings, d: Draft, provider: string): Draft {
  const info = s.providers.find((p) => p.id === provider);
  if (!info) return d;
  const defaults = defaultsOf(info, s);
  const agents = { ...d.agents };
  for (const r of LLM_ROLE_IDS) if (s.agents[r].source !== "env") agents[r] = { provider, model: defaults[r] ?? "" };
  return { ...d, agents };
}

/** The provider every agent of the draft runs on, or null when they differ. */
export function sharedProvider(d: Draft): string | null {
  const first = d.agents[LLM_ROLE_IDS[0]!].provider;
  return LLM_ROLE_IDS.every((r) => d.agents[r].provider === first) ? first : null;
}

// ---------------------------------------------------------------------------
// The agent picker: one list for every provider
// ---------------------------------------------------------------------------

/** A picker option's value is `<provider>/<model>`: provider ids hold no slash, a model may (Pi's `openai-codex/gpt-6.2-sol`). */
export const choiceValue = (c: AgentDraft): string => `${c.provider}/${c.model}`;
export function parseChoice(value: string): AgentDraft {
  const slash = value.indexOf("/");
  return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}

export interface PickerOption {
  value: string;
  /** `Provider · model`, with `· sees images` when it can. */
  label: string;
  vision: boolean | null;
  /** The model is the agent's now but its provider's list does not have it. */
  unlisted: boolean;
}

export interface PickerGroup {
  provider: string;
  label: string;
  /** The provider cannot be used now (no key, not signed in, not reachable): its options cannot be picked, and this says why. Null when it can. */
  blocked: string | null;
  options: PickerOption[];
}

/** Why a provider cannot be picked now. A provider that is up but lacks some model an agent uses stays pickable: the user fixes it by picking another. */
export function blockedReason(s: LLMSettings, provider: string): string | null {
  const r = s.readiness[provider];
  return r && !r.ok && !r.missing ? r.detail : null;
}

const optionLabel = (info: LLMProviderInfo, model: string, vision: boolean | null) => `${info.label} · ${model}${vision ? " · sees images" : ""}`;

/**
 * The options of one agent's select, grouped by provider: every provider's models (live lists where there are some), the agent's own
 * current choice even when its list lacks it, and for Pi a "Pi's own model". `lists` is what `GET /api/settings/llm/models` returned.
 */
export function pickerGroups(s: LLMSettings, lists: Record<string, LLMModelList>, current: AgentDraft): PickerGroup[] {
  return s.providers.map((info) => {
    const listed = lists[info.id]?.models ?? [];
    const options: PickerOption[] = [];
    if (info.id === "pi") options.push({ value: choiceValue({ provider: "pi", model: "" }), label: "Pi · its own model", vision: null, unlisted: false });
    for (const m of listed) options.push({ value: choiceValue({ provider: info.id, model: m.id }), label: optionLabel(info, m.id, m.vision), vision: m.vision, unlisted: false });
    if (current.provider === info.id && current.model !== "" && !listed.some((m) => m.id === current.model)) {
      options.push({ value: choiceValue(current), label: `${info.label} · ${current.model} (not in the list)`, vision: null, unlisted: true });
    }
    return { provider: info.id, label: info.label, blocked: blockedReason(s, info.id), options };
  });
}

export type Sight = { sees: true } | { sees: false; why: string } | { sees: null; why: string };

/** Can the model named for an agent read images? Looked up in the provider's list; a model that is not listed is not known. */
export function sightOf(list: LLMModelList | null, model: string | null): Sight {
  if (list === null) return { sees: null, why: "Loading the model list." };
  if (model === null || model === "") return { sees: null, why: "Pi picks the model from your login, so Concierto cannot tell whether it sees images." };
  const found = list.models.find((m: LLMModelOption) => m.id === model);
  if (!found) return { sees: null, why: list.error ? "The model list could not be read." : `${model} is not in the list${list.source === "live" ? " (not downloaded or not available)" : ""}.` };
  if (found.vision === true) return { sees: true };
  if (found.vision === false) return { sees: false, why: `${model} cannot read images.` };
  return { sees: null, why: `Ollama did not say whether ${model} can read images.` };
}

/** The download job for `model` that is queued or running, else the latest one that ended. */
export function pullFor(jobs: readonly Job[], model: string): Job | null {
  const mine = jobs.filter((j) => j.kind === JOB_KIND_OLLAMA_PULL && j.input.model === model);
  return mine.find((j) => j.state === "queued" || j.state === "running") ?? mine.reduce<Job | null>((a, j) => (a === null || j.created_at > a.created_at ? j : a), null);
}

/** The speech download that is queued or running, else the latest one that ended. */
export function speechFetchFor(jobs: readonly Job[]): Job | null {
  const mine = jobs.filter((j) => j.kind === JOB_KIND_SPEECH_FETCH);
  return mine.find((j) => j.state === "queued" || j.state === "running") ?? mine.reduce<Job | null>((a, j) => (a === null || j.created_at > a.created_at ? j : a), null);
}

export const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;
