// A job always ends: the best reviewed draft ships, and a late failure still hands back a finished video.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultAgents, direct } from '../src/director.ts';
import type { Deps } from '../src/director.ts';
import { loadState, setEventSink } from '../src/state.ts';
import { streamProblems } from '../src/stream-check.ts';
import type { RenderTools } from '../src/render.ts';
import type { CaptionCue, EDL, LLMRequest, SceneEvent } from '../src/types.ts';
import { baseState, syntheticMedia, tmp } from './helpers.ts';

let events: SceneEvent[] = [];
setEventSink((_dir, e) => { events.push(e); });

interface Run { scores: number[]; tickets: string[][]; failCaptioner?: number; failCritic?: number; failFinal?: boolean }

// Every cutter and captioner call makes something different, so a draft can be told from the next by what it contains.
function harness(run: Run) {
  events = [];
  const finals: { edl: EDL; captions?: CaptionCue[] }[] = [];
  const calls = { cutter: 0, captioner: 0, critic: 0 };
  const render: RenderTools = {
    async render(s, kind) {
      if (kind === 'final' && run.failFinal) { run.failFinal = false; throw new Error('ffmpeg died'); }
      if (kind === 'final') finals.push({ edl: structuredClone(s.edls.at(-1)!), captions: structuredClone(s.captions) });
      return { id: `r${s.renders.length + 1}`, kind, edlVersion: s.edls.at(-1)!.version, path: `/fake/${kind}.mp4` };
    },
    async sampleFrames() { return []; },
    async loudness() { return { lufs: -16, truePeak: -1.5 }; },
  };
  const agents = { ...defaultAgents(render), archivist: { run: async () => ({ media: syntheticMedia() }) } };
  const llm = async (req: LLMRequest): Promise<unknown> => {
    const title = (req.schema as { title: string }).title;
    if (title === 'paper_edit') return { hook: 'h', beats: [{ label: 'all', srcIn: 0, srcOut: 18, why: 'x' }] };
    if (title === 'edl') { calls.cutter++; return { reason: `cut ${calls.cutter}`, clips: [{ srcIn: 0, srcOut: 19 - calls.cutter }] }; }
    if (title === 'captions') {
      if (++calls.captioner === run.failCaptioner) throw new Error('glm-5.3-flash did not call the submit tool');
      return { cues: [{ from: 0, to: calls.captioner, emphasis: [] }] };
    }
    const i = calls.critic++;
    if (i + 1 === run.failCritic) throw new Error('the critic crashed');
    return { score: run.scores[i], summary: 's', perRubric: [], tickets: run.tickets[i].map((rubricRef) => ({ rubricRef, tlStart: 1, tlEnd: 2, note: `fix ${rubricRef}` })) };
  };
  const deps: Deps = { llm, agents, render };
  return { deps, finals, calls };
}

// Draft 1 is the best. The cutter then reworks (draft 2), and the captioner twice more (draft 3, 4): every one scores lower.
const FALLING: Run = { scores: [76, 72, 55, 50], tickets: [['pause'], ['cap-len'], ['cap-len'], ['cap-len']] };
const doneOf = () => events.find((e) => e.kind === 'job.done') as Extract<SceneEvent, { kind: 'job.done' }>;

test('the final render is the best reviewed draft, not the latest, and the feed says which and why', async () => {
  const { deps, finals } = harness(FALLING);
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);

  assert.deepEqual(s.reviews.map((r) => r.score), [76, 72, 55, 50]);
  assert.equal(finals.length, 1);
  const draft1 = s.edls.find((e) => e.version === s.renders[0].edlVersion)!;
  assert.deepEqual(finals[0].edl.clips, draft1.clips, 'the final is cut like draft 1');
  assert.notDeepEqual(s.edls.find((e) => e.version === s.renders[3].edlVersion)!.clips, draft1.clips, 'the latest draft was cut differently');
  assert.deepEqual(finals[0].captions, s.best!.captions, 'with draft 1 captions');
  assert.deepEqual(s.captions, finals[0].captions, 'the state the result bundle is built from carries them');
  assert.ok(s.edls.map((e) => e.version).every((v, i) => v === i + 1), 'EDL history is still append-only');

  assert.equal(doneOf().score, 76, 'the job reports the shipped draft score');
  assert.equal(doneOf().note, undefined, 'nothing went wrong, so no early-finish note');
  const said = events.filter((e) => e.kind === 'note' && e.agent === 'director').map((e) => e.msg);
  assert.ok(said.some((m) => /Draft 1 ships, not the latest: it scored 76, and the later drafts scored 72, 55, 50/.test(m)), said.join('\n'));
  assert.deepEqual(streamProblems(events), []);
});

test('a rework that scores the same or better replaces the draft, and the feed says it ships', async () => {
  const { deps, finals } = harness({ scores: [50, 65, 70, 72], tickets: [['pause'], ['cap-len'], ['cap-len'], ['cap-len']] });
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);
  assert.equal(s.best!.review, 3);
  assert.equal(finals[0].edl.version, s.edls.at(-1)!.version, 'no EDL is re-appended when the latest draft is the best');
  assert.equal(doneOf().score, 72);
  assert.ok(events.some((e) => e.kind === 'note' && /Draft 4 ships: it scored 72, the highest of 50, 65, 70, 72/.test(e.msg)));
});

test('an agent that fails after a draft was reviewed still ends with job.done, the best draft and a note', async () => {
  const { deps, finals } = harness({ ...FALLING, failCaptioner: 4 });   // call 1 first caption, 2 the cutter rework, 3 round 2; call 4 is round 3
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);

  assert.deepEqual(s.reviews.map((r) => r.score), [76, 72, 55], 'three drafts were reviewed before the failure');
  assert.equal(finals.length, 1, 'a final was rendered');
  assert.deepEqual(finals[0].edl.clips, s.edls.find((e) => e.version === s.renders[0].edlVersion)!.clips);
  const done = doneOf();
  assert.equal(events.at(-1), done, 'the stream ends with job.done');
  assert.equal(done.score, 76);
  assert.match(done.note!, /^Captioner failed: glm-5\.3-flash did not call the submit tool\. Finished with draft 1, score 76\.$/);
  assert.match(done.msg, /finished early/);
  assert.ok(!events.some((e) => e.kind === 'job.stopped'));
  assert.deepEqual(streamProblems(events), []);
});

test('a failure while the Critic reviews a rework (an unreviewed draft) also ships the best one', async () => {
  const { deps, finals } = harness({ ...FALLING, failCritic: 3 });
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);
  assert.deepEqual(s.reviews.map((r) => r.score), [76, 72]);
  assert.deepEqual(finals[0].edl.clips, s.edls.find((e) => e.version === s.renders[0].edlVersion)!.clips);
  assert.match(doneOf().note!, /^Critic failed: the critic crashed\. Finished with draft 1, score 76\.$/);
});

test('with no reviewed draft a failure fails the job as before, and the stream ends with job.stopped', async () => {
  const { deps, finals } = harness({ ...FALLING, failCaptioner: 1 });
  await assert.rejects(direct(baseState(tmp(), '/fake/src.mp4'), deps), /did not call the submit tool/);
  assert.equal(finals.length, 0);
  const last = events.at(-1)!;
  assert.ok(last.kind === 'job.stopped' && last.outcome === 'failed' && /did not call the submit tool/.test(last.reason));
  assert.ok(!events.some((e) => e.kind === 'job.done'));
});

test('a run that dies after choosing the best draft resumes with it, and the cut is not restored twice', async () => {
  const state = baseState(tmp(), '/fake/src.mp4');
  await assert.rejects(direct(state, harness({ ...FALLING, failFinal: true }).deps), /ffmpeg died/);
  const saved = loadState(state.dir)!;
  assert.equal(saved.best!.score, 76);
  const versions = saved.edls.length;

  const second = harness(FALLING);
  const s = await direct(saved, second.deps);
  assert.equal(s.edls.length, versions, 'the second run found the draft already restored');
  assert.deepEqual(second.finals[0].edl.clips, s.edls.find((e) => e.version === s.renders[0].edlVersion)!.clips);
  assert.equal(second.finals[0].edl.version, versions);
  assert.equal(doneOf().score, 76);
});
