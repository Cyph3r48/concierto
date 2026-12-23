// Choreography: where each bot is heading and how it should read, as a pure function of the model
// and time. No three.js, no DOM and no characters: a bot is an actor id, and the renderer decides what
// that looks like. Everything here has a cause in the model: a focus span, a mark burst, a state, a
// handoff, a ticket or the finale. The renderer adds physical smoothing on top and nothing else.
import { ACTORS, AGENTS, stripFrac } from './model.js';
import { STRIP, WELL, LAYOUT } from './world.js';

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };

export const xOf = (s, src) => (stripFrac(src, s.layout, s.duration).f - 0.5) * STRIP.W;
const sweepDur = (s, f) => 0.9 + 2.6 * Math.abs(xOf(s, f.src[1]) - xOf(s, f.src[0])) / STRIP.W;

// One-shot cues and the finale's timings, in seconds. A handoff plays as: the director's stroke, the thread
// reaching the receiver (about 1 s later), the receiver's catch, and only then does the receiver set off.
export const HANDOFF = { point: 1.4, catchAt: 0.45, catch: 1.7, depart: 1.9 };
export const CODA = { leave: 0.3, first: 3.6, gap: 0.9, bow: 1.9, cheer: 1.4, dimOver: 2.2 };
// A ticket plays as the critic's toss (the paper leaves its hand `release` seconds in and flies for `fly`), and a cheer from the owner once it is fixed.
export const TICKET = { toss: 1.2, release: 0.5, fly: 0.7, cheer: 1.1, stagger: 0.35 };
// A character's signature loop is slow, and a sweep can lay 30 marks in 3 s. While a bot sweeps its marks its loop runs this much faster, so it reads as working flat out.
const TEMPO = { storyEditor: 1.8, cutter: 2.3 };

// When a ticket's paper leaves the critic's hand. Tickets opened in the same instant leave one after another.
export const ticketAt = (s, k) => k.t + TICKET.release + TICKET.stagger * Object.values(s.tickets).filter((o) => o.t === k.t && o.id < k.id).length;
// How far along its arc the ticket's paper is, 0..1.
export const ticketFlight = (s, k, now) => clamp01((now - ticketAt(s, k)) / TICKET.fly);
const BOW_ORDER = ['critic', 'captioner', 'cutter', 'storyEditor', 'archivist', 'director'];   // rightmost first, the director last

// A bot's focus items play one after another: each starts when it arrives or when the previous one ends.
function schedule(s, bot) {
  const at = new Map(); let end = -Infinity, active = null;
  for (const f of bot.focus) {
    const start = Math.max(f.t, end);
    const dur = f.kind === 'hold' ? (bot.state === 'blocked' ? Infinity : 0.3) : f.sweep ? sweepDur(s, f) : 1.3;
    at.set(f, { start, dur });
    if (start <= s.now) active = { f, start, dur };
    end = start + dur;
  }
  return { at, active };
}

// -> { bots: { [actor]: { pos: [x,y,z], mode, gait, beam, dim, look, cue, scan, cycle } }, revealAt(markSet, mark) }
//   pos: where its feet go (y is the floor). `L` is the layout for the bot size (world.js `layoutFor`); the default is the design size.
//   mode: what the bot shows (idle | thinking | working | blocked). A bot still sweeping its marks shows working.
//   gait: how it gets there (sweep | glide | rest | hold), which the renderer maps to a spring.
//   beam: the critic's scanning light is on. dim: 1 normally, falling in the coda.
//   look: what it watches. { actor } | { strip: x } (its span, above it) | { at: [x,y,z] } | 'camera' | null (let its eyes wander).
//   cue: a one-shot in progress, { id: 'point' | 'catch' | 'toss' | 'bow' | 'cheer', p: 0..1 }, or null.
//   cycle: the clock its signature loop runs on, in seconds. It equals `now` until the bot sweeps marks, then runs ahead.
//   at: the strip x the bot works at (where its pos is, except the critic stands off to one side). span: the critic's stretch, [x0, x1].
//   scan: for the archivist at the well, how far up the footage column it is reaching (0..1).
export function choreograph(s, now = s.now, L = LAYOUT) {
  const sched = Object.fromEntries(ACTORS.map((n) => [n, schedule(s, s.bots[n])]));
  const bots = {};
  for (const name of ACTORS) if (name !== 'director') bots[name] = place(s, name, sched[name], now, L);
  // A review note brings the critic alongside its owner. This only changes
  // positions. The editor remains the source of who is actually running.
  const handoff = s.handoffs.at(-1);
  const owner = handoff && bots[handoff.to];
  if (s.endAt == null && owner && handoff.to !== 'critic' && bots.critic.mode === 'idle'
      && ['working','thinking'].includes(s.bots[handoff.to].state)
      && Object.values(s.tickets).some(k => k.agent === handoff.to && k.status === 'open')) {
    const x = owner.pos[0];
    const beside = x + (x > 0 ? -1 : 1) * L.foot.rx * 2.6;
    bots.critic.pos = [beside, 0, L.slots.critic.lane.z];
    bots.critic.gait = 'glide';
    bots.critic.visiting = handoff.to;
  }
  bots.director = conduct(s, bots, now, L);
  for (const name of ACTORS) Object.assign(bots[name], attend(s, name, bots, now), { cycle: cycleOf(s, name, sched[name], now) });
  return { bots, revealAt: (set, m) => revealAt(s, sched[set.agent], m) };
}

const lastHandoffTo = (s, name) => { for (let i = s.handoffs.length - 1; i >= 0; i--) if (s.handoffs[i].to === name) return s.handoffs[i]; return null; };

function place(s, name, sc, now, L) {
  const slot = L.slots[name], st = s.bots[name], act = sc.active;
  const dim = coda(s, now).dim;
  const over = s.doneAt != null;                              // once the job is done, a late sweep no longer plays
  const sweeping = !over && !!act && act.f.kind !== 'hold' && (act.f.sweep || name === 'critic') && now < act.start + act.dur + 0.3;
  const beam = !over && name === 'critic' && !!act && act.f.kind === 'focus' && now < act.start + act.dur + 0.3;
  const mode = st.state !== 'idle' ? st.state : sweeping ? 'working' : 'idle';
  const out = (pos, gait, m = mode) => ({ pos, mode: m, gait, beam, dim, at: pos[0] });

  if (st.state === 'blocked' && act?.f.kind === 'hold') {      // waits near the stretch it is stuck on, at the gap in the rows that is closest
    const [a, z] = act.f.src;
    const mid = (xOf(s, a) + xOf(s, z)) / 2;
    return out([slot.hold.xs.reduce((best, x) => (Math.abs(x - mid) < Math.abs(best - mid) ? x : best)), 0, slot.hold.z], 'hold');
  }
  // Curtain call: the rightmost bot leaves first, so none walks into one that has not moved yet.
  if (over && now > s.doneAt + CODA.leave * BOW_ORDER.indexOf(name)) return out(slot.coda, 'rest');
  // The receiver of a handoff catches it where it stands, then sets off.
  const h = lastHandoffTo(s, name);
  if (h && now >= h.t && now < h.t + HANDOFF.depart) return out(slot.park, 'rest', 'idle');
  if (name === 'archivist' && st.state === 'working') {       // reaching into the footage well
    return { ...out([L.well, 0, slot.lane.z], 'glide'), scan: 0.5 + 0.5 * Math.sin(now * 1.3) };
  }
  // A bot stays on the strip until its last sweep is done, then lingers a moment before parking.
  const onStrip = st.state !== 'idle' || now < Math.max(st.since, act ? act.start + act.dur : 0) + 1.2;
  if (!onStrip || !act) return out(slot.park, 'rest');
  const x0 = xOf(s, act.f.src[0]), x1 = xOf(s, act.f.src[1]);
  // A bot sent to the whole strip with nothing to sweep yet (it is about to think) steps forward from its own slot. One sent to a stretch goes there.
  const x = act.f.sweep ? x0 + (x1 - x0) * smooth((now - act.start) / act.dur) : x1 - x0 > 0.9 * STRIP.W ? slot.park[0] : (x0 + x1) / 2;
  const gait = st.state === 'idle' ? 'rest' : act.f.sweep ? 'sweep' : 'glide';
  // The critic scans from a little way off toward the middle, so it never stands on the bot whose stretch it is judging.
  if (name === 'critic') return { ...out([x - L.standOff * Math.max(-1, Math.min(1, x / L.standOff)), 0, slot.lane.z], gait), at: x, span: [x0, x1] };
  return out([x, 0, slot.lane.z], gait);
}

// The director stands behind the others, drifting toward the busy bots and leaning toward the last handoff target.
function conduct(s, bots, now, L) {
  const slot = L.slots.director, st = s.bots.director;
  const out = (pos) => ({ pos, mode: st.state, gait: st.state === 'idle' ? 'rest' : 'glide', beam: false, dim: coda(s, now).dim, at: pos[0] });
  if (s.doneAt != null && now > s.doneAt + CODA.leave * BOW_ORDER.indexOf('director')) return out(slot.coda);
  const busy = AGENTS.filter((n) => s.bots[n].state !== 'idle').map((n) => bots[n].pos[0]);
  let x = slot.park[0] + (busy.length ? busy.reduce((p, c) => p + c, 0) / busy.length - slot.park[0] : 0) * 0.3;
  const h = s.handoffs[s.handoffs.length - 1];
  if (h && now - h.t < HANDOFF.point) x += (bots[h.to].pos[0] - x) * 0.2 * (1 - (now - h.t) / HANDOFF.point);
  x = slot.park[0] + Math.max(-slot.drift, Math.min(slot.drift, x - slot.park[0]));
  return out([x, slot.park[1], slot.park[2]]);
}

// The finale's clock: when each bot bows, and how far the lights have dimmed.
function coda(s, now) {
  if (s.doneAt == null) return { dim: 1, bow: () => null };
  const u = now - s.doneAt, last = CODA.first + 5 * CODA.gap;
  return {
    dim: 1 - 0.55 * smooth((u - last) / CODA.dimOver),
    bow: (name) => {
      const t0 = CODA.first + BOW_ORDER.indexOf(name) * CODA.gap;
      if (u >= t0 && u < t0 + CODA.bow) return { id: 'bow', p: (u - t0) / CODA.bow };
      const end = t0 + CODA.bow, cheerEnd = last + CODA.bow + CODA.cheer;
      return u >= end && u < cheerEnd ? { id: 'cheer', p: (u - end) / (cheerEnd - end) } : null;
    },
  };
}

// What a bot watches and which one-shot it is in. Handoffs and the finale are the only cues; everything else is mode.
function attend(s, name, bots, now) {
  const me = bots[name], st = s.bots[name];
  if (s.doneAt != null) {
    const cue = me.gait === 'hold' ? null : coda(s, now).bow(name);
    return { look: cue || now > s.doneAt + 2 ? 'camera' : null, cue };
  }
  const hs = s.handoffs, h = hs[hs.length - 1];
  if (h && name === 'director' && now >= h.t && now < h.t + HANDOFF.point) return { look: { actor: h.to }, cue: { id: 'point', p: (now - h.t) / HANDOFF.point } };
  const mine = lastHandoffTo(s, name);
  if (mine && now >= mine.t && now < mine.t + HANDOFF.depart) {
    const u = (now - mine.t - HANDOFF.catchAt) / HANDOFF.catch;
    return { look: { actor: 'director' }, cue: u >= 0 && u < 1 ? { id: 'catch', p: u } : null };
  }
  if (me.visiting) return { look: { actor: me.visiting }, cue: null };
  const tk = ticketCue(s, name, now);
  if (tk) return tk;
  if (name === 'archivist' && me.scan != null) return { look: { at: [WELL.x, WELL.y0 + (WELL.y1 - WELL.y0) * me.scan, WELL.z] }, cue: null };
  if (me.mode === 'working') return { look: { strip: me.at }, cue: null };
  if (me.mode === 'idle') {      // idle bots glance at whoever is working
    const other = ACTORS.find((n) => n !== name && bots[n].mode !== 'idle');
    return { look: other ? { actor: other } : null, cue: null };
  }
  return { look: null, cue: null };
}

// The critic tosses a ticket when it opens; the ticket's owner cheers when it is fixed.
function ticketCue(s, name, now) {
  for (const k of Object.values(s.tickets)) {
    if (name === 'critic' && now >= k.t && now < k.t + TICKET.toss + TICKET.stagger) return { look: { actor: k.agent }, cue: { id: 'toss', p: Math.min(1, (now - k.t) / TICKET.toss) } };
    if (name === k.agent && k.status === 'fixed' && now >= k.statusT && now < k.statusT + TICKET.cheer) return { look: 'camera', cue: { id: 'cheer', p: (now - k.statusT) / TICKET.cheer } };
  }
  return null;
}

// The bot's loop clock: real time, plus the extra a faster tempo has earned while it swept marks.
function cycleOf(s, name, sc, now) {
  const k = TEMPO[name];
  if (!k) return now;
  let extra = 0;
  for (const [f, at] of sc.at) if (f.kind === 'marks') extra += (k - 1) * Math.max(0, Math.min(now, at.start + at.dur) - at.start);
  return now + extra;
}

// A mark appears when its bot's sweep passes it.
function revealAt(s, sc, m) {
  const at = sc.at.get(m.focus);
  if (!at) return m.t;
  const x0 = xOf(s, m.focus.src[0]), x1 = xOf(s, m.focus.src[1]);
  return at.start + at.dur * (x1 > x0 ? clamp01((xOf(s, m.src[0]) - x0) / (x1 - x0)) : 0);
}
