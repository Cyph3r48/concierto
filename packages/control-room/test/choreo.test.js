// Checks the pure half of the prototype (reducer + choreography) against the recorded job, in plain node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, reduce, tick } from '../src/model.js';
import { choreograph, HANDOFF, CODA } from '../src/choreo.js';
import { LAYOUT, layoutFor, layoutK } from '../src/world.js';
import { ACTORS } from '../src/model.js';
import { CAST, castScales } from '../src/cast.js';
import { CREW } from '../src/crew/crew.js';

const events = readFileSync(new URL('./job.ndjson', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const t0 = Date.parse(events[0].t);

// Replays the job at 60 steps a second and calls visit(state) every half second until `end`.
function replay(end, visit) {
  const s = createState(); let i = 0, next = 0;
  for (let c = 0; c <= end; c += 1 / 60) {
    while (i < events.length && (Date.parse(events[i].t) - t0) / 1000 <= c) reduce(s, events[i++]);
    tick(s, 1 / 60);
    if (c >= next) { visit(s, c); next += 0.5; }
  }
  return s;
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// Footprints are ellipses on the floor; a bot is crowded when another bot's footprint overlaps its own.
const crowds = (a, b, foot = LAYOUT.foot) => ((a[0] - b[0]) / (2 * foot.rx)) ** 2 + ((a[2] - b[2]) / (2 * foot.rz)) ** 2 < 1;
// The bot sizes the layout must hold: the default (64 px on a 900 px canvas), the smallest and largest botpx, and a 720 px canvas.
const SIZES = [[64, 900], [32, 900], [96, 900], [160, 900], [64, 720]].map(([px, h]) => ({ px, h, L: layoutFor(layoutK(px, h)) }));
const AGENTS = ['archivist', 'storyEditor', 'cutter', 'captioner', 'critic'];

test('the model, choreography and world have no three.js in them, and choreography names no character', () => {
  for (const f of ['model.js', 'choreo.js', 'world.js']) assert.doesNotMatch(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'), /from 'three|THREE\./, f);
  assert.doesNotMatch(readFileSync(new URL('../src/choreo.js', import.meta.url), 'utf8'), /cast\.js|crew|\b(Maestro|Reel|Plot|Snip|Quill|Lens)\b/);
});

test('the cast is one table: every actor plays one crew member, and no two actors share one', () => {
  assert.deepEqual(Object.keys(CAST).sort(), [...ACTORS].sort());
  for (const name of Object.values(CAST)) assert.ok(CREW[name], name);
  assert.equal(new Set(Object.values(CAST)).size, ACTORS.length);
});

test('the footprint covers the widest crew body at every bot size', () => {
  const half = (b) => (b.box ? b.box[0] / 2 : b.R * (b.sx ?? 1));
  const naturals = Object.fromEntries(Object.entries(CAST).map(([actor, name]) => [actor, (CREW[name].body.box ? CREW[name].body.box[1] : CREW[name].body.H) + (CREW[name].limbs?.lift ?? 0.2)]));
  for (const { px, h, L } of SIZES) {
    const scale = castScales(naturals, px, h);
    for (const [actor, name] of Object.entries(CAST)) assert.ok(half(CREW[name].body) * scale[actor] <= L.foot.rx + 0.05, `${actor} at ${px} px on ${h} is wider than the footprint`);
  }
});

test('parked and coda slots are spread out, and agents that work at once have lanes a footprint apart, at every bot size', () => {
  for (const { px, h, L } of SIZES) {
    const { slots: S, foot } = L, at = `${px} px on ${h}`;
    for (const row of ['park', 'coda']) for (const a of ACTORS) for (const b of ACTORS) if (a < b) assert.ok(!crowds(S[a][row], S[b][row], foot), `${a}/${b} ${row} at ${at}`);
    // Pairs that overlap in time on the strip in the recorded job: the next agent starts thinking while the last one is still sweeping.
    for (const [a, b] of [['storyEditor', 'cutter'], ['cutter', 'captioner'], ['captioner', 'critic'], ['cutter', 'critic']]) {
      assert.ok(Math.abs(S[a].lane.z - S[b].lane.z) >= 2 * foot.rz, `${a}/${b} lanes at ${at}`);
    }
    for (const a of AGENTS) assert.ok(S[a].lane.z - S[a].park[2] >= 2 * foot.rz - 1e-9, `${a} lane is clear of the parked row at ${at}`);
    for (const a of ['storyEditor', 'cutter', 'captioner']) assert.ok(Math.abs(S[a].hold.z - S[a].coda[2]) >= 2 * foot.rz - 1e-9, `${a} can be blocked without sitting in the coda row at ${at}`);   // only agents that own tickets can be blocked
    assert.ok(S.director.park[2] <= S.archivist.park[2] - 2 * foot.rz + 1e-9, `the director's riser is behind the parked row at ${at}`);
    // The gaps a blocked bot may wait in are clear of every parked and curtain-call slot (up to the bot size where the rows stop spreading).
    if (L.k <= 1.6) for (const a of AGENTS) for (const x of S[a].hold.xs) for (const m of ACTORS) for (const row of ['park', 'coda']) assert.ok(Math.abs(x - S[m][row][0]) >= 2 * foot.rx - 1e-9 || S[m][row][2] <= S[a].hold.z - 2 * foot.rz, `${a}'s hold gap at x=${x.toFixed(1)} is clear of ${m}'s ${row} slot at ${at}`);
  }
});

test('across the whole job a bot at its slot is never crowded by another bot, and a blocked bot waits in the gap nearest its stretch, at every bot size', () => {
  let blockedSeen = 0, parkedSeen = 0;
  replay(80, (s, c) => {
    for (const { px, h, L } of SIZES) {
      const C = choreograph(s, s.now, L);
      for (const n of ACTORS) {
        const b = C.bots[n];
        assert.ok(b.pos.every(Number.isFinite), `${n} target at ${c.toFixed(1)}s`);
        const parked = b.gait === 'rest' && (dist(b.pos, L.slots[n].park) < 1e-9 || dist(b.pos, L.slots[n].coda) < 1e-9);
        const idleDirector = n === 'director' && b.pos[2] === L.slots.director.park[2];   // it wanders a little, within its drift
        if (parked || idleDirector) { parkedSeen++; for (const m of ACTORS) if (m !== n) assert.ok(!crowds(b.pos, C.bots[m].pos, L.foot), `${m} crowds ${n} at ${c.toFixed(1)}s (${px} px on ${h})`); }
        if (b.mode === 'blocked' && n !== 'director') { blockedSeen++; assert.equal(b.pos[2], L.slots[n].hold.z); assert.equal(b.gait, 'hold'); assert.ok(L.slots[n].hold.xs.includes(b.pos[0]), `${n} waits in a gap`); }
      }
    }
  });
  assert.ok(parkedSeen > 500 && blockedSeen > 50, 'the captioner is blocked from 58 s to the end');
});

test('choreograph is a pure function of (model, time)', () => {
  const s = replay(40, () => {});
  assert.deepEqual(choreograph(s, 40).bots, choreograph(s, 40).bots);
  assert.notDeepEqual(choreograph(s, 40).bots.cutter.pos, choreograph(s, 20).bots.cutter.pos);
});

test('a ticket keeps its place in source time across EDL versions', () => {
  const before = replay(33, () => {}).tickets.t2.src;       // raised against EDL 1, before EDL 2 arrives at 35.9 s
  const after = replay(60, () => {}).tickets.t2.src;        // escalated against EDL 2
  assert.ok(before[0] < after[1] && after[0] < before[1], `the stretches overlap: ${before} vs ${after}`);   // in tl time they differ by 3 s
});

test('a handoff plays as the director\'s stroke, the receiver\'s catch, and only then the receiver sets off', () => {
  const at = (t) => { const s = replay(t, () => {}); return choreograph(s, s.now).bots; };
  const t = 21.5;   // the captioner is handed its task
  assert.equal(at(t + 0.3).director.cue.id, 'point');
  assert.deepEqual(at(t + 0.3).director.look, { actor: 'captioner' });
  assert.equal(at(t + HANDOFF.catchAt + 0.5).captioner.cue.id, 'catch');
  assert.deepEqual(at(t + 1).captioner.look, { actor: 'director' });
  assert.equal(at(t + HANDOFF.depart - 0.2).captioner.gait, 'rest');      // still at its slot
  assert.notEqual(at(t + HANDOFF.depart + 1.5).captioner.gait, 'rest');   // walking to the strip
  assert.equal(at(t + HANDOFF.point + 0.2).director.cue, null);
});

test('the finale: the crew bows rightmost first and the director last, and a blocked bot stays at its stretch', () => {
  const bowStart = {}, seen = {};
  let doneAt = null, dimmed = 1;
  replay(80, (s) => {
    doneAt = s.doneAt;
    if (doneAt == null) return;
    const C = choreograph(s, s.now);
    for (const [n, b] of Object.entries(C.bots)) {
      if (b.cue?.id === 'bow') bowStart[n] ??= s.now - doneAt;
      seen[n] = (seen[n] ?? 0) + (b.cue ? 1 : 0);
    }
    dimmed = Math.min(dimmed, C.bots.critic.dim);
    assert.equal(C.bots.captioner.cue, null, 'the blocked bot does not bow');
    assert.equal(C.bots.captioner.mode, 'blocked');
  });
  const order = Object.entries(bowStart).sort((a, b) => a[1] - b[1]).map(([n]) => n);
  assert.deepEqual(order, ['critic', 'cutter', 'storyEditor', 'archivist', 'director']);   // rightmost first, the director last, the blocked captioner skipped
  assert.ok(bowStart.director > bowStart.archivist && bowStart.director - bowStart.critic >= 4 * CODA.gap - 0.6);
  assert.ok(dimmed < 0.5, 'the lights dim for the last bow');
});

test('every number the scene reads from the choreography is finite, in every frame of the job', () => {
  const bad = (v) => (typeof v === 'number' ? !Number.isFinite(v) : v && typeof v === 'object' ? Object.values(v).some(bad) : false);
  const missing = (b) => ['pos', 'mode', 'gait', 'dim', 'at', 'cycle'].filter((k) => b[k] === undefined);
  replay(80, (s, c) => {
    for (const [n, b] of Object.entries(choreograph(s, s.now).bots)) {
      assert.ok(!bad(b), `${n} at ${c.toFixed(1)}s: ${JSON.stringify(b)}`);
      assert.deepEqual(missing(b), [], `${n} at ${c.toFixed(1)}s`);
      if (b.look && b.look !== 'camera') assert.ok(b.look.actor || b.look.at?.every(Number.isFinite) || Number.isFinite(b.look.strip), `${n} look at ${c.toFixed(1)}s: ${JSON.stringify(b.look)}`);
    }
  });
});
