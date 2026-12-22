import { test } from 'node:test';
import assert from 'node:assert/strict';
import { direct, defaultAgents } from '../src/director.ts';
import type { Deps, Registry } from '../src/director.ts';
import { fileSink, loadState, readEvents, setEventSink } from '../src/state.ts';
import { tlDuration } from '../src/timeline.ts';
import type { RenderTools } from '../src/render.ts';
import type { Agent, LLMRequest, SceneEvent } from '../src/types.ts';
import { baseState, syntheticMedia, tmp } from './helpers.ts';

let events: SceneEvent[] = [];
// A process death as the Critic is handed its task: not an agent failing, so the job has nothing to ship and stops.
const plainSink = (_dir: string, e: SceneEvent) => { events.push(e); };
const dieAtCritic = (inner: typeof plainSink): typeof plainSink => { let dead = false; return (dir, e) => { if (!dead && e.kind === 'handoff' && e.to === 'critic') { dead = true; throw new Error('crash during first critique'); } inner(dir, e); }; };

setEventSink(plainSink);

function harness() {
  events = [];
  const calls: Record<string, number> = { archivist: 0, storyEditor: 0, cutter: 0, captioner: 0, critic: 0, proxy: 0, final: 0 };
  const count = (name: keyof Registry, a: Agent): Agent => ({ run: (...args) => { calls[name]++; return a.run(...args); } });
  const render: RenderTools = {
    async render(s, kind, onProgress) { calls[kind]++; [0.2, 0.4, 0.6, 0.8, 0.99].forEach((p) => onProgress?.(p)); return { id: `r${s.renders.length + 1}`, kind, edlVersion: s.edls.at(-1)!.version, path: `/fake/${kind}.mp4` }; },
    async sampleFrames() { return []; },
    async loudness() { return { lufs: -16, truePeak: -1.5 }; },
  };
  const real = defaultAgents(render);
  const agents: Registry = {
    archivist: count('archivist', { run: async () => ({ media: syntheticMedia() }) }),
    storyEditor: count('storyEditor', real.storyEditor),
    cutter: count('cutter', real.cutter),
    captioner: count('captioner', real.captioner),
    critic: count('critic', real.critic),
  };
  const ticket = (rubricRef: string) => ({ rubricRef, tlStart: 1, tlEnd: 2, note: `fix ${rubricRef}` });
  const script = [
    { score: 50, tickets: [ticket('pause'), ticket('cap-len'), ticket('made-up')] },
    { score: 65, tickets: [ticket('cap-len')] },
    { score: 70, tickets: [ticket('cap-len')] },
    { score: 72, tickets: [ticket('cap-len')] },
  ];
  let critiques = 0;
  const llm = async (req: LLMRequest): Promise<unknown> => {
    const title = (req.schema as { title: string }).title;
    if (title === 'paper_edit') return { hook: 'h', beats: [{ label: 'all', srcIn: 0, srcOut: 18, why: 'x' }] };
    if (title === 'edl') return { reason: `cut ${calls.cutter}`, clips: [{ srcIn: 0, srcOut: 18 }] };
    if (title === 'captions') return { cues: [{ from: 0, to: 2, emphasis: [1] }] };
    const step = script[Math.min(critiques++, script.length - 1)];
    return { score: step.score, summary: 's', perRubric: [], tickets: step.tickets };
  };
  const deps: Deps = { llm, agents, render };
  return { calls, deps };
}

test('taste loop: cutter ticket is fixed, captioner ticket escalates after 3 rounds', async () => {
  const { calls, deps } = harness();
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);

  const byRubric = Object.fromEntries(s.tickets.map((t) => [t.rubricRef, t]));
  assert.equal(s.tickets.length, 2, 'the ticket citing an unknown rubric line is dropped');
  assert.equal(byRubric['pause'].status, 'fixed');
  assert.equal(byRubric['pause'].agent, 'cutter');
  assert.equal(byRubric['cap-len'].status, 'escalated');
  assert.equal(byRubric['cap-len'].agent, 'captioner');
  assert.equal(byRubric['cap-len'].round, 3);

  assert.deepEqual(s.reviews.map((r) => r.score), [50, 65, 70, 72]);
  assert.deepEqual(s.edls.map((e) => e.version), [1, 2]);
  assert.ok(events.some((e) => e.kind === 'note' && /unknown rubric line "made-up"/.test(e.msg)));

  assert.equal(calls.cutter, 2);
  assert.equal(calls.storyEditor, 1);
  assert.equal(calls.captioner, 4, 'initial run, the cutter rework re-run, and two captioner-only reworks');
  assert.equal(calls.proxy, 4);
  assert.equal(calls.final, 1);
  assert.equal(s.renders.at(-1)!.kind, 'final');
});

test('scene events: invariants of the scripted run', async () => {
  const { deps } = harness();
  await direct(baseState(tmp(), '/fake/src.mp4'), deps);
  const ev = events;

  assert.equal(ev[0].kind, 'job.start');
  assert.equal(ev.at(-1)!.kind, 'job.done');
  assert.equal(ev.filter((e) => e.kind === 'job.done').length, 1);

  // Pipeline order: ingest, story, cut, captions, then critique and rework alternate, then final, then done.
  const phases = ev.flatMap((e) => (e.kind === 'phase' ? [e.phase] : []));
  assert.deepEqual(phases.slice(0, 4), ['ingest', 'story', 'cut', 'captions']);
  assert.deepEqual(phases.slice(-2), ['final', 'done']);
  const loop = phases.slice(4, -2);
  assert.ok(loop.length > 0 && loop.every((p, i) => p === (i % 2 === 0 ? 'critique' : 'rework')), `loop phases: ${loop}`);

  // Every 'working' follows a handoff to that agent, until that agent goes idle again.
  const handed = new Set<string>();
  for (const e of ev) {
    if (e.kind === 'handoff') handed.add(e.to);
    if (e.kind === 'agent.state' && e.agent !== 'director') {
      if (e.state === 'working') assert.ok(handed.has(e.agent), `${e.agent} works without a handoff`);
      if (e.state === 'idle') handed.delete(e.agent);
    }
  }

  // Every tl span lies inside the latest EDL; spans are in src time until the first EDL exists.
  let length: number | undefined;
  for (const e of ev) {
    if (e.kind === 'edl') length = tlDuration(e);
    const span = e.kind === 'mark' || e.kind === 'agent.focus' ? e.span : undefined;
    if (!span) continue;
    if (span.time === 'tl') {
      assert.ok(length !== undefined, 'tl span before the first edl event');
      assert.ok(span.range[0] >= 0 && span.range[0] <= span.range[1] && span.range[1] <= length! + 1e-6, `${e.msg} is outside 0-${length}`);
    }
  }
  assert.ok(ev.some((e) => e.kind === 'mark' && e.mark === 'beat' && e.span.time === 'src'));
  assert.ok(ev.some((e) => e.kind === 'mark' && e.mark === 'cut'));
  assert.ok(ev.some((e) => e.kind === 'mark' && e.mark === 'caption'));
  assert.deepEqual(ev.filter((e) => e.kind === 'edl').map((e) => e.kind === 'edl' && e.version), [1, 2]);

  const status = (agent: string) => ev.flatMap((e) => (e.kind === 'ticket' && e.ticket.agent === agent ? [e.ticket.status] : []));
  assert.deepEqual(status('cutter'), ['open', 'fixed']);
  assert.deepEqual(status('captioner'), ['open', 'escalated']);
  const lastState = ev.filter((e) => e.kind === 'agent.state' && e.agent === 'captioner').at(-1);
  assert.ok(lastState?.kind === 'agent.state' && lastState.state === 'blocked', 'the escalated ticket leaves the captioner blocked');

  assert.ok(ev.some((e) => e.kind === 'agent.state' && e.state === 'thinking'));
  // Render progress: per render it starts at 0, never goes down, ends at 1, and the instant 5-step stub is throttled.
  const renders: { kind: string; ps: number[] }[] = [];
  for (const e of ev) {
    if (e.kind !== 'render') continue;
    if (e.progress === 0) renders.push({ kind: e.render, ps: [] });
    renders.at(-1)!.ps.push(e.progress);
  }
  assert.deepEqual(renders.map((r) => r.kind), ['proxy', 'proxy', 'proxy', 'proxy', 'final']);
  for (const { ps } of renders) {
    assert.equal(ps[0], 0);
    assert.equal(ps.at(-1), 1);
    assert.deepEqual(ps, [...ps].sort((a, b) => a - b));
    assert.ok(ps.length < 7, 'progress is throttled');
  }

  for (const e of ev) assert.ok(e.msg.length > 0 && !Number.isNaN(Date.parse(e.t)));
});

test('resuming a crashed run redoes nothing that finished', async () => {
  const dir = tmp();
  const first = harness();
  const state = baseState(dir, '/fake/src.mp4');
  setEventSink(dieAtCritic(plainSink));
  try { await assert.rejects(direct(state, first.deps), /crash during first critique/); } finally { setEventSink(plainSink); }
  assert.deepEqual([first.calls.archivist, first.calls.storyEditor, first.calls.cutter, first.calls.captioner, first.calls.proxy], [1, 1, 1, 1, 1]);

  const saved = loadState(state.dir)!;
  assert.equal(saved.renders.length, 1);
  assert.equal(saved.reviews.length, 0);

  const second = harness();
  const s = await direct(saved, second.deps);
  assert.equal(second.calls.archivist + second.calls.storyEditor, 0);
  assert.equal(second.calls.cutter, 1, 'only the one rework, not the initial cut');
  assert.equal(second.calls.captioner, 3, 'three reworks, no initial captioning');
  assert.equal(second.calls.proxy, 3, 'the first proxy is reused, three rework renders follow');
  assert.equal(s.reviews.length, 4);
  assert.equal(s.tickets.find((t) => t.rubricRef === 'cap-len')!.status, 'escalated');
});

test('a resumed run keeps appending to the same events.ndjson', async () => {
  const dir = tmp();
  const state = baseState(dir, '/fake/src.mp4');
  setEventSink(dieAtCritic(fileSink));
  try {
    await assert.rejects(direct(state, harness().deps), /crash during first critique/);
    setEventSink(fileSink);
    const firstRun = readEvents(state.dir);
    assert.ok(firstRun.length > 0 && firstRun.at(-1)!.kind !== 'job.done');
    await direct(loadState(state.dir)!, harness().deps);
    const all = readEvents(state.dir);
    assert.deepEqual(all.slice(0, firstRun.length), firstRun, 'the first run is untouched');
    assert.equal(all.filter((e) => e.kind === 'job.start').length, 2);
    assert.equal(all.at(-1)!.kind, 'job.done');
  } finally {
    setEventSink(plainSink);
  }
});
