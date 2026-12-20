/**
 * The Settings page's logic with no React in it: the draft of what the user is editing, the request that saves it,
 * and what a model can do. Tested in settings.test.ts.
 */
import type { Job, LLMConnectionInfo, LLMModelList, LLMModelOption, LLMProviderInfo, LLMRoleId, LLMSettings } from "./contract.ts";
import { JOB_KIND_OLLAMA_PULL, LLM_ROLE_IDS } from "./contract.ts";

export const ROLE_INFO: Record<LLMRoleId, { label: string; does: string }> = {
  storyEditor: { label: "Story Editor", does: "Plans the cut: what stays, what goes, in what order." },
  cutter: { label: "Cutter", does: "Places the trims and cuts on the timeline." },
  captioner: { label: "Captioner", does: "Writes the on-screen captions." },
  critic: { label: "Critic", does: "Watches the result and raises what to fix. It looks at frames, so it needs a model that can see images." },
};

/** What the user is editing. An empty model means "the provider's default". */
export interface Draft {
  provider: string;
  models: Record<LLMRoleId, string>;
  host: string;
  allowRemote: boolean;
  anthropicKey: string;
  openaiKey: string;
  ollamaKey: string;
}

/** The choices saved or defaulted for `provider`, as the page first shows them. Environment-set models show as they are in force. */
export function draftFor(s: LLMSettings, provider: string, keep?: Draft): Draft {
  const inForce = provider === s.provider.id;
  const models = Object.fromEntries(
    LLM_ROLE_IDS.map((r) => [r, inForce && s.models[r].source === "env" ? (s.models[r].model ?? "") : (s.saved_models[provider]?.[r] ?? "")]),
  ) as Record<LLMRoleId, string>;
  return { provider, models, host: keep?.host ?? s.ollama_host.value, allowRemote: keep?.allowRemote ?? false, anthropicKey: keep?.anthropicKey ?? "", openaiKey: keep?.openaiKey ?? "", ollamaKey: keep?.ollamaKey ?? "" };
}

/** The PUT body that turns the saved settings into the draft; empty when nothing changed. Fields the environment sets are never sent. */
export function patchFromDraft(s: LLMSettings, d: Draft): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (s.provider.source !== "env" && d.provider !== s.provider.id) patch.provider = d.provider;
  const roles: Record<string, string | null> = {};
  for (const r of LLM_ROLE_IDS) {
    if (d.provider === s.provider.id && s.models[r].source === "env") continue;
    const was = s.saved_models[d.provider]?.[r] ?? "";
    if (d.models[r].trim() !== was) roles[r] = d.models[r].trim() || null;
  }
  if (Object.keys(roles).length) patch.models = { [d.provider]: roles };
  const host = d.host.trim();
  if (s.ollama_host.source !== "env" && host !== s.ollama_host.value) {
    patch.ollama_host = host || null;
    if (d.allowRemote) patch.allow_remote_host = true;
  }
  if (s.keys.anthropic !== "env" && d.anthropicKey.trim()) patch.anthropic_key = d.anthropicKey.trim();
  if (s.keys.openai !== "env" && d.openaiKey.trim()) patch.openai_key = d.openaiKey.trim();
  if (s.keys.ollama !== "env" && d.ollamaKey.trim()) patch.ollama_key = d.ollamaKey.trim();
  return patch;
}

/** The connection of an Ollama Cloud card that is in force (direct, or the app on this computer); null for a provider with none. */
export function connectionOf(info: LLMProviderInfo, s: LLMSettings): LLMConnectionInfo | null {
  return info.connections?.find((c) => c.id === s.ollama_connection.value) ?? null;
}

/** The default model per agent for the provider as it is reached now: Ollama Cloud's names follow its connection. */
export const defaultsOf = (info: LLMProviderInfo, s: LLMSettings): LLMProviderInfo["defaults"] => connectionOf(info, s)?.defaults ?? info.defaults;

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

export const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;
