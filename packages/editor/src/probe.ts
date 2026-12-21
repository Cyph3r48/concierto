// A model check before a live edit: each agent runs once on a tiny built-in project through the real LLM seam, so a model that
// ignores an agent's answer shape is named up front instead of failing the job halfway.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captioner } from './captioner.ts';
import { makeCritic } from './critic.ts';
import { cutter } from './cutter.ts';
import { liveLLM, LLM_ROLES, PROVIDER_TABLE, resolveRole } from './llm.ts';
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

function fixture(dir: string, pack: StylePack): ProjectState {
  const { media, sentences } = syntheticSource(PROBE_SEED, PROBE_SECONDS);
  const assetId = media.reel[0].assetId;
  const s = newState(dir, [{ id: assetId, path: SYNTHETIC_SOURCE, duration: PROBE_SECONDS, hasAudio: true }], 'A short talking-head clip about a product launch.', pack);
  s.media = media;
  const beats = Array.from({ length: Math.ceil(sentences.length / 3) }, (_, i) => sentences.slice(i * 3, i * 3 + 3))
    .map((g, i) => ({ label: `Beat ${i + 1}`, srcIn: g[0].start, srcOut: g.at(-1)!.end, why: 'Carries the argument.' }));
  s.paperEdit = { hook: 'We rebuilt onboarding and nobody noticed for a week.', beats };
  const edl: EDL = { version: 1, author: 'cutter', reason: 'One clip per beat.', clips: beats.map((b, i) => ({ id: `c${i + 1}`, assetId, srcIn: b.srcIn, srcOut: b.srcOut })) };
  s.edls = [edl];
  s.renders = [{ id: 'r1', kind: 'proxy', edlVersion: 1, path: join(dir, 'proxy.mp4') }];
  return s;
}

const cap = (text: string) => (text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX - 1)}…` : text);

/** Runs each agent once on a tiny fixed project through `llm`. Never throws: a failure is a result with ok false. */
export async function probeAgents(llm: LLM, pack: StylePack, roles: readonly LLMRole[] = LLM_ROLES): Promise<{ role: LLMRole; ok: boolean; ms: number; detail: string }[]> {
  const dir = mkdtempSync(join(tmpdir(), 'concierto-probe-'));   // log() writes events to the state's dir
  try {
    const base = fixture(dir, pack);
    return await Promise.all(roles.map(async (role) => {
      const t0 = Date.now();
      try {
        await AGENTS[role].run({ ...base }, llm, []);
        return { role, ok: true, ms: Date.now() - t0, detail: 'ok' };
      } catch (e) {
        return { role, ok: false, ms: Date.now() - t0, detail: cap((e as Error).message) };
      }
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
    if (r.ok) passed.add(t.key);
    return { role: t.role, provider: t.provider, model: t.model, ok: r.ok, ms: r.ms, detail: r.ok ? r.detail : redact(r.detail, config) };
  });
}

// A provider's error text can quote the request; the detail becomes a job error, so it must never carry a key.
function redact(text: string, config: LLMConfig): string {
  const c = config.connections;
  return [c.anthropicKey, c.openaiKey, c.ollamaKey].filter((k): k is string => !!k).reduce((t, k) => t.split(k).join('[key]'), text);
}

const AGENT_LABEL: Record<LLMRole, string> = { storyEditor: 'The Story Editor', cutter: 'The Cutter', captioner: 'The Captioner', critic: 'The Critic' };

/** One line naming every failed agent with its provider label and model and the reason, or null. */
export function probeProblem(results: ProbeResult[]): string | null {
  const bad = results.filter((r) => !r.ok);
  if (!bad.length) return null;
  return bad.map((r) => `${AGENT_LABEL[r.role]} (${PROVIDER_TABLE[r.provider].label}${r.model ? `, ${r.model}` : ''}) failed the model check: ${r.detail.replace(/\s+/g, ' ').replace(/[.\s]+$/, '')}.`).join(' ');
}
