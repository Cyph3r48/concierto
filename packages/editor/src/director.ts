// The loop: pipeline steps, then critique/rework rounds, then the final render.
// Every step ends with applyPatch + saveState, so a re-run resumes from the first step whose output is missing.
import { archivist } from './archivist.ts';
import { captioner } from './captioner.ts';
import { makeCritic } from './critic.ts';
import { cutter } from './cutter.ts';
import { liveRender } from './render.ts';
import type { RenderTools } from './render.ts';
import { checkShape } from './schema.ts';
import type { Schema } from './schema.ts';
import { patchEvents } from './scene.ts';
import { applyPatch, emit, handOff, log, MAX_PASSES, saveState } from './state.ts';
import { storyEditor } from './storyEditor.ts';
import { fmt } from './timeline.ts';
import type { Agent, AgentName, LLM, Phase, Patch, ProjectState, Render, ReworkAgent, Ticket } from './types.ts';

export type Registry = Record<AgentName, Agent>;
// `finish` runs after the final render and before job.done, so a job is only done once what it must hand back exists.
export interface Deps { llm: LLM; agents: Registry; render: RenderTools; finish?: (s: ProjectState) => Promise<void> }

export function defaultAgents(tools: RenderTools = liveRender): Registry {
  return { archivist, storyEditor, cutter, captioner, critic: makeCritic(tools) };
}

// Rework order is pipeline order: a change upstream re-runs everything downstream of it.
const PIPELINE: ReworkAgent[] = ['storyEditor', 'cutter', 'captioner'];

const hasOutput: Record<ReworkAgent | 'archivist', (s: ProjectState) => boolean> = {
  archivist: (s) => !!s.media,
  storyEditor: (s) => !!s.paperEdit,
  cutter: (s) => s.edls.some((e) => e.author !== 'import'),
  captioner: (s) => !!s.captions,
};

const TASKS: Record<AgentName, string> = {
  archivist: 'Index the footage: transcript, silences and scene cuts.',
  storyEditor: 'Find the story: the hook and the beats.',
  cutter: 'Cut the paper edit into a tight timeline.',
  captioner: 'Caption the speech that is inside the cut.',
  critic: 'Review the latest proxy against the rubric.',
};

const PLAN: { phase: Phase; agents: AgentName[] }[] = [
  { phase: 'ingest', agents: ['archivist'] }, { phase: 'story', agents: ['storyEditor'] }, { phase: 'cut', agents: ['cutter'] },
  { phase: 'captions', agents: ['captioner'] }, { phase: 'critique', agents: ['critic'] },
  { phase: 'rework', agents: [...PIPELINE] }, { phase: 'final', agents: [] },
];

// Runs one agent and narrates it: handoff, working, thinking around each LLM call, the marks its patch implies, idle.
// Agents stay ignorant of the stream. The patch is applied to `target` before this returns.
async function runAgent(s: ProjectState, deps: Deps, name: AgentName, target: ProjectState, tickets: Ticket[], task = TASKS[name]): Promise<Patch> {
  emit(s, { kind: 'handoff', from: 'director', to: name, task, msg: `Director hands the ${name} a task: ${task}` });
  emit(s, { kind: 'agent.state', agent: name, state: 'working', msg: `${name} starts working.` });
  const llm: LLM = async (req) => {
    emit(s, { kind: 'agent.state', agent: name, state: 'thinking', msg: `${name} is thinking.` });
    // Whatever the model said is untrusted. An answer that does not match the tool's schema never reaches the agent.
    try { const answer = await deps.llm(req); checkShape(req.schema as Schema, answer); return answer; } finally { emit(s, { kind: 'agent.state', agent: name, state: 'working', msg: `${name} is working on the answer.` }); }
  };
  let patch: Patch;
  try { patch = await deps.agents[name].run(target, llm, tickets); } catch (e) {
    emit(s, { kind: 'agent.state', agent: name, state: 'idle', msg: `${name} stopped with an error.` });
    throw e;
  }
  const events = patchEvents(name, target, patch);
  applyPatch(target, patch);
  for (const e of events) emit(s, e);
  emit(s, { kind: 'agent.state', agent: name, state: 'idle', msg: `${name} is done.` });
  return patch;
}

const PROGRESS_EVERY_MS = 250;

// One render, narrated as render events: 0 at the start, throttled progress, and always 1 at the end.
async function renderWithEvents(s: ProjectState, deps: Deps, kind: Render['kind']): Promise<Render> {
  const say = (p: number) => emit(s, { kind: 'render', render: kind, progress: p, msg: `The ${kind} render is ${Math.round(p * 100)}% done.` });
  let last = 0;
  let lastAt = Date.now();
  say(0);
  const r = await deps.render.render(s, kind, (p) => {
    const now = Date.now();
    if (p <= last || p >= 1 || now - lastAt < PROGRESS_EVERY_MS) return;
    last = p; lastAt = now;
    say(p);
  });
  say(1);
  return r;
}

async function renderProxy(s: ProjectState, deps: Deps) {
  const r = await renderWithEvents(s, deps, 'proxy');
  s.renders.push(r);
  log(s, 'render', `Rendered proxy ${r.id} from EDL v${r.edlVersion}.`);
}

export async function direct(s: ProjectState, deps: Deps): Promise<ProjectState> {
  let phase: Phase | undefined;
  const enter = (p: Phase) => {
    if (p === phase) return;
    phase = p;
    emit(s, { kind: 'phase', phase: p, msg: `Phase: ${p}.` });
  };

  emit(s, { kind: 'job.start', plan: PLAN, duration: s.media?.duration ?? s.assets.reduce((n, a) => n + a.duration, 0), msg: 'The job starts.' });
  emit(s, { kind: 'agent.state', agent: 'director', state: 'working', msg: 'Director is running the job.' });

  const PHASE_OF = { archivist: 'ingest', storyEditor: 'story', cutter: 'cut', captioner: 'captions' } as const;
  for (const name of ['archivist', ...PIPELINE] as const) {
    if (hasOutput[name](s)) continue;
    enter(PHASE_OF[name]);
    await runAgent(s, deps, name, s, []);
    saveState(s);
  }

  for (;;) {
    const proxies = s.renders.filter((r) => r.kind === 'proxy');
    if (!proxies.length) { enter('critique'); await renderProxy(s, deps); saveState(s); continue; }

    if (s.reviews.length < proxies.length) {
      enter('critique');
      const before = s.tickets;
      await runAgent(s, deps, 'critic', s, [], `Review proxy ${proxies.at(-1)!.id} against the rubric.`);
      const review = s.reviews.at(-1)!;
      log(s, 'director', `Critique ${s.reviews.length}: score ${review.score}.`);
      for (const t of s.tickets) {
        const prev = before.find((b) => b.id === t.id);
        if (prev?.status === 'open' && t.status === 'fixed') log(s, 'director', `Ticket ${t.id} (${t.rubricRef}) is fixed.`);
        if (prev?.status === 'open' && t.status === 'escalated') log(s, 'director', `Ticket ${t.id} (${t.rubricRef}) is still raised after ${t.round} rounds. Escalating to you at ${fmt(t.tl[0])}-${fmt(t.tl[1])}: ${t.note}`);
      }
      saveState(s);
      continue;
    }

    const open = s.tickets.filter((t) => t.status === 'open');
    if (!open.length || s.reviews.length >= MAX_PASSES) {
      if (open.length) log(s, 'director', `Stopping after ${s.reviews.length} critiques with ${open.length} ticket(s) still open.`);
      break;
    }

    // One rework round, built on a copy and committed whole so a crash never leaves a stale cut behind.
    enter('rework');
    const first = PIPELINE.findIndex((a) => open.some((t) => t.agent === a));
    log(s, 'director', `Rework round: ${[...new Set(open.map((t) => t.agent))].join(', ')} take ${open.length} ticket(s); ${PIPELINE.slice(first).join(' -> ')} will re-run.`);
    const draft = structuredClone(s);
    for (const agent of PIPELINE.slice(first)) {
      const mine = draft.tickets.filter((t) => t.status === 'open' && t.agent === agent);
      draft.tickets = handOff(draft.tickets, agent);
      await runAgent(s, deps, agent, draft, mine, mine.length ? `Rework ${mine.length} ticket(s): ${mine.map((t) => t.rubricRef).join(', ')}.` : `Redo your step on the new upstream work.`);
    }
    await renderProxy(draft, deps);
    Object.assign(s, draft);
    saveState(s);
  }

  if (!s.renders.some((r) => r.kind === 'final')) {
    enter('final');
    const r = await renderWithEvents(s, deps, 'final');
    s.renders.push(r);
    log(s, 'render', `Final render ${r.id} written to ${r.path}.`);
    saveState(s);
  }
  await deps.finish?.(s);
  enter('done');
  emit(s, { kind: 'agent.state', agent: 'director', state: 'idle', msg: 'Director is finished.' });
  const score = s.reviews.at(-1)?.score ?? 0;
  emit(s, { kind: 'job.done', score, msg: `The job is done with a final score of ${score}/100.` });
  return s;
}
