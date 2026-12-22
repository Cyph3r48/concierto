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

// Draft 1 is the best. The cutter reworks it (draft 2) and that scores lower, so the loop stops there.
const FALLING: Run = { scores: [76, 72, 55, 50], tickets: [['pause'], ['cap-len'], ['cap-len'], ['cap-len']] };
// Every draft scores higher than the one before, so the loop runs all its rounds.
const RISING: Run = { scores: [50, 60, 70, 80], tickets: [['pause'], ['cap-len'], ['cap-len'], ['cap-len']] };
const doneOf = () => events.find((e) => e.kind === 'job.done') as Extract<SceneEvent, { kind: 'job.done' }>;

test('the final render is the best reviewed draft, not the latest, and the feed says which and why', async () => {
  const { deps, finals } = harness(FALLING);
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);

  assert.deepEqual(s.reviews.map((r) => r.score), [76, 72], 'the loop stopped at the first drop');
  assert.equal(finals.length, 1);
  const draft1 = s.edls.find((e) => e.version === s.renders[0].edlVersion)!;
  assert.deepEqual(finals[0].edl.clips, draft1.clips, 'the final is cut like draft 1');
  assert.notDeepEqual(s.edls.find((e) => e.version === s.renders[1].edlVersion)!.clips, draft1.clips, 'the latest draft was cut differently');
  assert.deepEqual(finals[0].captions, s.best!.captions, 'with draft 1 captions');
  assert.deepEqual(s.captions, finals[0].captions, 'the state the result bundle is built from carries them');
  assert.ok(s.edls.map((e) => e.version).every((v, i) => v === i + 1), 'EDL history is still append-only');

  assert.equal(doneOf().score, 76, 'the job reports the shipped draft score');
  assert.equal(doneOf().note, undefined, 'nothing went wrong, so no early-finish note');
  const said = events.filter((e) => e.kind === 'note' && e.agent === 'director').map((e) => e.msg);
  assert.ok(said.some((m) => /Draft 1 ships, not the latest: it scored 76, and the later draft scored 72/.test(m)), said.join('\n'));
  assert.ok(said.some((m) => /Stopping the rework rounds/.test(m) && /scored 72, lower than the best so far \(76\)/.test(m)), 'one note says why the loop stopped');
  assert.equal(said.filter((m) => /Stopping the rework rounds/.test(m)).length, 1);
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
  const { deps, finals } = harness({ ...RISING, failCaptioner: 4 });   // call 1 first caption, 2 the cutter rework, 3 round 2; call 4 is round 3
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);

  assert.deepEqual(s.reviews.map((r) => r.score), [50, 60, 70], 'three drafts were reviewed before the failure');
  assert.equal(finals.length, 1, 'a final was rendered');
  assert.deepEqual(finals[0].edl.clips, s.edls.find((e) => e.version === s.renders[2].edlVersion)!.clips);
  const done = doneOf();
  assert.equal(events.at(-1), done, 'the stream ends with job.done');
  assert.equal(done.score, 70);
  assert.match(done.note!, /^Captioner failed: glm-5\.3-flash did not call the submit tool\. Finished with draft 3, score 70\.$/);
  assert.match(done.msg, /finished early/);
  assert.ok(!events.some((e) => e.kind === 'job.stopped'));
  assert.deepEqual(streamProblems(events), []);
});

test('a failure while the Critic reviews a rework (an unreviewed draft) also ships the best one', async () => {
  const { deps, finals } = harness({ ...RISING, failCritic: 3 });
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);
  assert.deepEqual(s.reviews.map((r) => r.score), [50, 60]);
  assert.deepEqual(finals[0].edl.clips, s.edls.find((e) => e.version === s.renders[1].edlVersion)!.clips);
  assert.match(doneOf().note!, /^Critic failed: the critic crashed\. Finished with draft 2, score 60\.$/);
});

test('scores that keep rising keep the loop going until the pass cap', async () => {
  const { deps, calls } = harness(RISING);
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);
  assert.deepEqual(s.reviews.map((r) => r.score), [50, 60, 70, 80]);
  assert.equal(calls.critic, 4);
  assert.ok(!events.some((e) => e.kind === 'note' && /Stopping the rework rounds/.test(e.msg)));
  assert.equal(doneOf().score, 80);
});

test('the Captioner failing in round one ships the cut unreviewed, without captions, and says so', async () => {
  const { deps, finals, calls } = harness({ ...FALLING, failCaptioner: 1 });
  const s = await direct(baseState(tmp(), '/fake/src.mp4'), deps);
  assert.equal(s.reviews.length, 0);
  assert.equal(calls.critic, 0, 'nothing was reviewed');
  assert.equal(finals.length, 1);
  assert.equal(finals[0].captions, undefined, 'no captions');
  assert.equal(finals[0].edl.version, s.edls.at(-1)!.version);
  const done = doneOf();
  assert.equal(events.at(-1), done);
  assert.equal(done.score, null);
  assert.match(done.note!, /^Captioner failed: glm-5\.3-flash did not call the submit tool\. No draft was reviewed, so this cut has no score\. Finished with the latest cut, without captions\.$/);
  assert.match(done.msg, /finished early with no score/);
  assert.ok(!events.some((e) => e.kind === 'job.stopped'));
  assert.deepEqual(streamProblems(events), []);
});

test('the Critic failing in round one ships the captioned cut unreviewed', async () => {
  const { deps, finals } = harness({ ...FALLING, failCritic: 1 });
  await direct(baseState(tmp(), '/fake/src.mp4'), deps);
  assert.ok(finals[0].captions);
  assert.equal(doneOf().score, null);
  assert.match(doneOf().note!, /^Critic failed: the critic crashed\..*with the captions it had\.$/);
});

test('the Cutter failing in round one still fails the job', async () => {
  const { deps, finals } = harness(FALLING);
  deps.agents.cutter = { run: async () => { throw new Error('cutter blew up'); } };
  await assert.rejects(direct(baseState(tmp(), '/fake/src.mp4'), deps), /cutter blew up/);
  assert.equal(finals.length, 0);
  assert.ok(events.at(-1)!.kind === 'job.stopped' && !events.some((e) => e.kind === 'job.done'));
});

test('an unreviewed finish whose final render fails fails the job', async () => {
  const { deps } = harness({ ...FALLING, failCaptioner: 1, failFinal: true });
  await assert.rejects(direct(baseState(tmp(), '/fake/src.mp4'), deps), /ffmpeg died/);
  assert.ok(events.at(-1)!.kind === 'job.stopped');
});

test('a run that dies after an unreviewed final render resumes without editing on, and reports the same finish', async () => {
  const state = baseState(tmp(), '/fake/src.mp4');
  const first = harness({ ...FALLING, failCaptioner: 1 });
  first.deps.finish = async () => { throw new Error('export refused'); };
  await assert.rejects(direct(state, first.deps), /export refused/);
  const saved = loadState(state.dir)!;
  const versions = saved.edls.length;

  const second = harness(RISING);
  let exported: { edl: number; captions: boolean } | undefined;
  second.deps.finish = async (s) => { exported = { edl: s.edls.at(-1)!.version, captions: !!s.captions }; };
  await direct(saved, second.deps);
  assert.deepEqual(second.calls, { cutter: 0, captioner: 0, critic: 0 }, 'no agent ran again');
  assert.equal(second.finals.length, 0, 'the final render is not redone');
  assert.deepEqual(exported, { edl: versions, captions: false }, 'the bundle matches the video');
  assert.equal(doneOf().score, null);
  assert.match(doneOf().note!, /^Captioner failed:/);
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
