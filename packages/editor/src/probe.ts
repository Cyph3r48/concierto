// A model check before a live edit: each agent runs once on a tiny built-in project through the real LLM seam, so a model that
// ignores an agent's answer shape is named up front instead of failing the job halfway.
import { captioner } from './captioner.ts';
import { makeCritic } from './critic.ts';
import { cutter } from './cutter.ts';
import { isBadAnswer, liveLLM, LLM_ROLES, PROVIDER_TABLE, resolveRole } from './llm.ts';
import type { LLMConfig, Provider } from './llm.ts';
import type { RenderTools } from './render.ts';
import { syntheticSource, SYNTHETIC_SOURCE } from './simulate.ts';
import { newState } from './state.ts';
import { storyEditor } from './storyEditor.ts';
import type { Agent, EDL, LLM, LLMRole, ProjectState, StylePack } from './types.ts';

export interface ProbeResult { role: LLMRole; provider: Provider; model: string | null; ok: boolean; ms: number; detail: string }

export const PROBE_SEED = 7;
export const PROBE_SECONDS = 20;
const DETAIL_MAX = 300;

const AGENTS: Record<LLMRole, Agent> = {
  storyEditor, cutter, captioner,
  // The probe checks the Critic's answer shape, not its vision: no frames and a fixed loudness.
  critic: makeCritic({
    render: () => Promise.reject(new Error('the probe never renders')),
    sampleFrames: () => Promise.resolve([]),
    loudness: () => Promise.resolve({ lufs: -16, truePeak: -1.5 }),
  } satisfies RenderTools),
};

function fixture(pack: StylePack): ProjectState {
  const { media, sentences } = syntheticSource(PROBE_SEED, PROBE_SECONDS);
  const assetId = media.reel[0].assetId;
  const s = newState('', [   // no folder: the probe's notes go nowhere (see emit)
    { id: assetId, path: SYNTHETIC_SOURCE, duration: PROBE_SECONDS, hasAudio: true }], 'A short talking-head clip about a product launch.', pack);
  s.media = media;
  const beats = Array.from({ length: Math.ceil(sentences.length / 3) }, (_, i) => sentences.slice(i * 3, i * 3 + 3))
    .map((g, i) => ({ label: `Beat ${i + 1}`, srcIn: g[0].start, srcOut: g.at(-1)!.end, why: 'Carries the argument.' }));
  s.paperEdit = { hook: 'We rebuilt onboarding and nobody noticed for a week.', beats };
  const edl: EDL = { version: 1, author: 'cutter', reason: 'One clip per beat.', clips: beats.map((b, i) => ({ id: `c${i + 1}`, assetId, srcIn: b.srcIn, srcOut: b.srcOut })) };
  s.edls = [edl];
  s.renders = [{ id: 'r1', kind: 'proxy', edlVersion: 1, path: 'probe-proxy.mp4' }];
  return s;
}

const cap = (text: string) => (text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX - 1)}…` : text);

/** Runs each agent once on a tiny fixed project through `llm`. Never throws: a failure is a result with ok false. */
export async function probeAgents(llm: LLM, pack: StylePack, roles: readonly LLMRole[] = LLM_ROLES): Promise<{ role: LLMRole; ok: boolean; ms: number; detail: string }[]> {
  const base = fixture(pack);
  return Promise.all(roles.map(async (role) => {
    const t0 = Date.now();
    try {
      await AGENTS[role].run({ ...base }, llm, []);
      return { role, ok: true, ms: Date.now() - t0, detail: 'ok' };
    } catch (e) {
      return { role, ok: false, ms: Date.now() - t0, detail: cap((e as Error).message) };
    }
  }));
}

const passed = new Set<string>();

/** probeAgents through liveLLM(config), skipping a role whose provider, model and pack already passed in this process. Only passes are cached. `llm` is a test seam. */
export async function probeConfig(config: LLMConfig, pack: StylePack, llm?: LLM): Promise<ProbeResult[]> {
  const live = llm ?? liveLLM(config);
  const targets = LLM_ROLES.map((role) => {
    try {
      const t = resolveRole(config, role);
      const baseUrl = 'baseUrl' in t ? t.baseUrl : '';
      return { role, provider: t.provider, model: t.model ?? null, key: [role, t.provider, t.model ?? '', baseUrl, pack.name].join('\n'), error: '' };
    } catch (e) {
      const provider = config.roles[role].provider;
      return { role, provider, model: config.roles[role].model ?? null, key: '', error: cap((e as Error).message) };
    }
  });
  const todo = targets.filter((t) => !t.error && !passed.has(t.key));
  const ran = new Map((await probeAgents(live, pack, todo.map((t) => t.role))).map((r) => [r.role, r]));
  return targets.map((t) => {
    if (t.error) return { role: t.role, provider: t.provider, model: t.model, ok: false, ms: 0, detail: t.error };
    const r = ran.get(t.role);
    if (!r) return { role: t.role, provider: t.provider, model: t.model, ok: true, ms: 0, detail: 'checked earlier' };
    if (r.ok && t.model) passed.add(t.key);   // no model named: Pi picks one, and that choice can change under us
    return { role: t.role, provider: t.provider, model: t.model, ok: r.ok, ms: r.ms, detail: r.ok ? r.detail : redact(r.detail, config) };
  });
}

// A provider's error text can quote the request; the detail becomes a job error, so it must never carry a key.
function redact(text: string, config: LLMConfig): string {
  const c = config.connections;
  return [c.anthropicKey, c.openaiKey, c.ollamaKey].filter((k): k is string => !!k).reduce((t, k) => t.split(k).join('[key]'), text);
}

const AGENT_LABEL: Record<LLMRole, string> = { storyEditor: 'The Story Editor', cutter: 'The Cutter', captioner: 'The Captioner', critic: 'The Critic' };

/** What to tell the owner: each failed agent with its provider label, model and reason, then what to do, or null. A model that answered
 *  in the wrong shape needs replacing; an agent the check could not reach (no connection, an HTTP error, a timeout) does not. */
export function probeProblem(results: ProbeResult[]): string | null {
  const bad = results.filter((r) => !r.ok);
  if (!bad.length) return null;
  // Agents on one provider and model that failed for one reason share one sentence.
  const groups = new Map<string, ProbeResult[]>();
  for (const r of bad) {
    const k = [isBadAnswer(r.detail), r.provider, r.model, r.detail].join('\n');
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const sentence = (rs: ProbeResult[]) => {
    const [r] = rs as [ProbeResult];
    const names = rs.map((x, i) => (i ? AGENT_LABEL[x.role].replace(/^The/, 'the') : AGENT_LABEL[x.role]));
    const who = `${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]} (${PROVIDER_TABLE[r.provider].label}${r.model ? `, ${r.model}` : ''})`;
    const why = r.detail.replace(/\s+/g, ' ').replace(/[.\s]+$/, '').replace(/[^?!]$/, '$&.');
    return isBadAnswer(r.detail) ? `${who} failed the model check: ${why}` : `The model check could not reach ${who.replace(/^The/, 'the')}: ${why}`;
  };
  const answered = bad.filter((r) => isBadAnswer(r.detail)).length, unreached = bad.length - answered;
  return [
    ...[...groups.values()].map(sentence),
    ...(answered ? [`Choose another model for ${answered > 1 ? 'those agents' : 'that agent'} in Settings.`] : []),
    ...(unreached ? ['This is not the model\'s fault: check the connection and that provider in Settings, then Retry.'] : []),
  ].join(' ');
}
