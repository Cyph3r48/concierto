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
import { reelClips } from './reel.ts';
import { label, patchEvents } from './scene.ts';
import { applyPatch, emit, handOff, log, MAX_PASSES, saveState } from './state.ts';
import { storyEditor } from './storyEditor.ts';
import { fmt } from './timeline.ts';
import type { Agent, AgentName, Draft, LLM, Phase, Patch, ProjectState, Render, ReworkAgent, Ticket } from './types.ts';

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
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { agent: name });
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

// The first line of an error, which is what a person can read in one glance.
const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0];
const whoFailed = (e: unknown) => (typeof e === 'object' && e && 'agent' in e ? `${label(e.agent as AgentName)} failed` : 'The job failed');

// Remembers the draft that was just reviewed when it is at least as good as every one before it.
// A rework that scores lower is still reviewed and logged, but it never replaces the draft that ships.
function keepBest(s: ProjectState, proxy: Render): void {
  const review = s.reviews.length - 1;
  const { score } = s.reviews[review];
  if (s.best && score < s.best.score) return;
  s.best = structuredClone({ review, score, edlVersion: proxy.edlVersion, paperEdit: s.paperEdit, captions: s.captions, tickets: s.tickets });
}

// Makes `s` the best reviewed draft again, so the final render and the result bundle are built from it.
// The EDL history stays append-only: an older cut comes back as a new version. Running it twice changes nothing more.
function restore(s: ProjectState, best: Draft): void {
  const edl = s.edls.find((e) => e.version === best.edlVersion)!;
  if (JSON.stringify(s.edls.at(-1)!.clips) !== JSON.stringify(edl.clips)) {
    const again = { ...structuredClone(edl), version: s.edls.length + 1, reason: `Draft ${best.review + 1} again (score ${best.score}): the drafts after it scored lower. ${edl.reason}` };
    s.edls = [...s.edls, again];
    emit(s, { kind: 'edl', version: again.version, clips: reelClips(s.media!.reel, again.clips), msg: `Cut v${again.version} is draft ${best.review + 1}'s cut again.` });
  }
  s.captions = structuredClone(best.captions);
  s.paperEdit = structuredClone(best.paperEdit);
  for (const t of best.tickets.filter((t) => s.tickets.find((x) => x.id === t.id)?.status !== t.status)) {
    emit(s, { kind: 'ticket', ticket: t, msg: `Ticket ${t.id} (${t.rubricRef}) for the ${label(t.agent)} is ${t.status} again: draft ${best.review + 1} is the one that ships.` });
  }
  s.tickets = structuredClone(best.tickets);
}

// How the job ends. `complete`: the loop ran out of work, or stopped on a drop, and the best reviewed draft ships.
// `best-after-failure`: an agent failed after a draft was reviewed, so the best reviewed draft ships.
// `unreviewed`: an agent failed before any review, so the latest cut ships with no score.
type Finish =
  | { kind: 'complete' }
  | { kind: 'best-after-failure'; failure: string }
  | { kind: 'unreviewed'; failure: string };

// Decides which draft the final render uses, says so in the feed, and returns the score (null: no review) and the early-finish note.
function chooseDraft(s: ProjectState, finish: Finish): { score: number | null; note?: string } {
  const best = s.best;
  if (finish.kind === 'unreviewed') {
    const captions = s.captions ? 'with the captions it had' : 'without captions';
    const note = `${finish.failure}. No draft was reviewed, so this cut has no score. Finished with the latest cut, ${captions}.`;
    log(s, 'director', note);
    return { score: null, note };
  }
  const early = finish.kind === 'best-after-failure' ? finish.failure : undefined;
  if (!best) return { score: s.reviews.at(-1)?.score ?? 0, note: early };
  const n = best.review + 1;
  const reviewed = s.reviews.length === s.renders.filter((r) => r.kind === 'proxy').length;
  if (!(reviewed && best.review === s.reviews.length - 1)) {
    if (!s.renders.some((r) => r.kind === 'final')) restore(s, best);
    const later = s.reviews.slice(n).map((r) => r.score);
    log(s, 'director', `Draft ${n} ships, not the latest: it scored ${best.score}, and ${later.length ? `the later draft${later.length === 1 ? '' : 's'} scored ${later.join(', ')}` : 'the draft after it was never reviewed'}.`);
  } else if (s.reviews.length > 1) log(s, 'director', `Draft ${n} ships: it scored ${best.score}, the highest of ${s.reviews.map((r) => r.score).join(', ')}.`);
  return { score: best.score, note: early && `${early}. Finished with draft ${n}, score ${best.score}.` };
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

  async function rounds() {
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
        keepBest(s, proxies.at(-1)!);
        for (const t of s.tickets) {
          const prev = before.find((b) => b.id === t.id);
          if (prev?.status === 'open' && t.status === 'fixed') log(s, 'director', `Ticket ${t.id} (${t.rubricRef}) is fixed.`);
          if (prev?.status === 'open' && t.status === 'escalated') log(s, 'director', `Ticket ${t.id} (${t.rubricRef}) is still raised after ${t.round} rounds. Escalating to you at ${fmt(t.tl[0])}-${fmt(t.tl[1])}: ${t.note}`);
        }
        saveState(s);
        continue;
      }

      // A rework that scored lower than the best draft is the signal the loop is making the cut worse.
      const last = s.reviews.at(-1)!;
      if (s.best && last.score < s.best.score) {
        log(s, 'director', `Critique ${s.reviews.length} scored ${last.score}, lower than the best so far (${s.best.score}). Stopping the rework rounds: more rounds would likely score lower still.`);
        break;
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
  }

  try {
    // A failure after a draft was reviewed does not lose the job: the best draft is rendered and handed back with a note.
    // With no reviewed draft, a failed agent still ships the latest cut unreviewed, as long as a cut exists.
    // Once the final render exists the choice is made: a resumed run must not edit on and hand back a bundle the video does not match.
    if (!(s.shipped && s.renders.some((r) => r.kind === 'final'))) {
      let finish: Finish = { kind: 'complete' };
      try { await rounds(); } catch (e) {
        const failure = `${whoFailed(e)}: ${reasonOf(e)}`;
        if (s.best) {
          finish = { kind: 'best-after-failure', failure };
          log(s, 'director', `${failure}. Finishing with the best draft so far.`);
        } else if (typeof e === 'object' && e && 'agent' in e && hasOutput.cutter(s)) {
          finish = { kind: 'unreviewed', failure };
        } else throw e;
      }
      s.shipped = chooseDraft(s, finish);
      saveState(s);
    }
    const { score, note } = s.shipped!;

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
    const scored = score === null ? 'with no score' : `with a score of ${score}/100`;
    emit(s, { kind: 'job.done', score, ...(note ? { note } : {}), msg: note ? `The job finished early ${scored}. ${note}` : `The job is done with a final score of ${score}/100.` });
    return s;
  } catch (e) {
    emit(s, { kind: 'job.stopped', outcome: 'failed', reason: reasonOf(e), msg: `The job stopped: ${reasonOf(e)}` });
    throw e;
  }
}
