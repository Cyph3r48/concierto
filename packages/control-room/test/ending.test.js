// A job's clock and scene stop when the job ends, whichever way it ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState, reduce, tick } from '../src/model.js';
import { scoreLabel, stationStatus } from '../src/stations.js';

const at = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const ev = (s, body) => ({ t: at(s), msg: body.kind, ...body });
const start = ev(0, { kind: 'job.start', plan: [], duration: 10 });
const working = ev(1, { kind: 'agent.state', agent: 'cutter', state: 'working' });

// Plays events, then lets `seconds` of wall time pass in 50 ms frames.
function play(events, seconds) {
  const s = createState();
  for (const e of events) reduce(s, e);
  for (let i = 0; i < seconds * 20; i++) tick(s, 0.05);
  return s;
}

test('while the job runs the clock follows the scene time', () => {
  const s = play([start, working], 5);
  assert.ok(s.clock > 4.9 && s.clock === s.now);
  assert.equal(s.endAt, null);
});

test('job.done stops the clock where it ended, while the scene keeps settling', () => {
  const s = play([start, working, ev(4, { kind: 'job.done', score: 80 })], 30);
  assert.equal(s.clock, 4);
  assert.ok(s.now > 30, 'the scene still ran on');
  assert.ok(s.intensity < 0.1, `the coda settled (${s.intensity})`);
});

test('job.done with a note says the job finished early', () => {
  const s = play([start, ev(4, { kind: 'job.done', score: 76, note: 'Captioner failed. Finished with draft 1, score 76.' })], 1);
  assert.equal(s.note, 'Captioner failed. Finished with draft 1, score 76.');
  assert.equal(s.stopped, null);
});

test('a failed or cancelled job stops the clock, stands the crew down and keeps the reason', () => {
  for (const outcome of ['failed', 'cancelled']) {
    const s = play([start, working, ev(3, { kind: 'phase', phase: 'critique' }), ev(6, { kind: 'job.stopped', outcome, reason: 'ffmpeg died' })], 30);
    assert.equal(s.clock, 6, 'the clock holds the moment it stopped');
    assert.ok(s.now > 30);
    assert.deepEqual(s.stopped, { outcome, reason: 'ffmpeg died' });
    assert.equal(s.doneAt, null, 'it is not a finish: no finale');
    assert.ok(Object.values(s.bots).every((b) => b.state === 'idle'), 'every bot stands down');
    assert.ok(s.intensity < 0.1, 'the room calms');
  }
});

test('a retry starts the job again: a new job.start clears the ending', () => {
  const s = play([start, ev(2, { kind: 'job.stopped', outcome: 'failed', reason: 'x' }), ev(10, { kind: 'job.start', plan: [], duration: 10 })], 2);
  assert.equal(s.stopped, null);
  assert.equal(s.endAt, null);
  assert.ok(s.clock > 1.9);
});

test('a job ends once: a second ending (the page and the server both saying so) changes nothing', () => {
  const s = play([start, working, ev(6, { kind: 'job.stopped', outcome: 'failed', reason: 'first' }), ev(9, { kind: 'job.stopped', outcome: 'cancelled', reason: 'second' }), ev(10, { kind: 'job.done', score: 1 })], 20);
  assert.equal(s.clock, 6);
  assert.equal(s.stopped.reason, 'first');
  assert.equal(s.doneAt, null);
  assert.equal(s.feed.filter((f) => /stopped/.test(f.msg)).length, 1);
});


test('an unreviewed final is distinct from a reviewed zero', () => {
  for (const [score, label, detail] of [[null, 'not reviewed', 'not reviewed'], [0, 'score 0', '0/100'], [78, 'score 78', '78/100']]) {
    const s = play([start, ev(3, { kind: 'job.done', score, note: 'Finished early' })], 4);
    assert.equal(scoreLabel(s.score), label);
    assert.equal(stationStatus(s).find(d => d.actor === 'critic').detail, detail);
  }
});
