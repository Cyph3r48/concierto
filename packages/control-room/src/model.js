// The state model and its one reducer. No three.js and no DOM here, so this file ports as-is
// into a React store (zustand, useReducer) and the renderer only ever reads the result.
//
// Time: every time below is "job seconds", counted from the latest job.start event.
// Space: every span is stored in source seconds. tl spans are converted at arrival through the
// EDL they referred to, so the renderer places everything with one function (stripFrac).

export const AGENTS = ['archivist', 'storyEditor', 'cutter', 'captioner', 'critic'];
export const ACTORS = ['director', ...AGENTS];

// The spec's phase weights give the arc its shape; live activity fills in the rest.
const PHASE_WEIGHT = { ingest: 0.2, story: 0.35, cut: 0.6, captions: 0.6, critique: 0.75, rework: 0.85, final: 1, done: 0.1 };
const REST = 0.07;           // intensity after the coda
const TAPER_S = 8;           // the job's ending (done or stopped) eases to REST over this long, whatever the job's length

export function createState() {
  return {
    t0: null, now: 0, lastEventTime: 0,
    clock: 0,                   // what the HUD shows: follows `now` until the job ends, then stays at the moment it ended
    plan: [], duration: 300, phase: null,
    bots: Object.fromEntries(ACTORS.map((a) => [a, { state: 'idle', since: 0, run: 0, task: null, focus: [] }])),
    marks: {},                  // kind -> { agent, run, items: [{ src, label, t, focus }] }
    layout: null, prevLayout: null, layoutT: -1,
    handoffs: [], tickets: {}, lastFinished: null,
    render: { kind: null, progress: 0, start: -1, t: -1 }, finalT: null,
    feed: [], doneAt: null, stopped: null, endAt: null, endIntensity: 0, score: null, note: null,   // doneAt: finished; stopped: { outcome, reason }; endAt: either, in job seconds
    pending: 0, rate: 0, intensity: 0.04,
  };
}

// ---- strip geometry (pure) -------------------------------------------------------------
export function makeLayout(edl) {
  let tl = 0;
  const clips = edl.clips.map((c) => { const o = { ...c, tlIn: tl }; tl += c.srcOut - c.srcIn; return o; });
  return { version: edl.version, clips, total: tl };
}

function tlToSrc(t, L) {
  if (!L) return t;
  for (const c of L.clips) if (t < c.tlIn + (c.srcOut - c.srcIn)) return c.srcIn + Math.max(0, t - c.tlIn);
  return L.clips.length ? L.clips[L.clips.length - 1].srcOut : t;
}

// Where a source second sits along the strip (0..1). kept=false when the cut removed it; it then
// collapses onto the clip boundary that replaced it.
export function stripFrac(src, L, duration) {
  if (!L) return { f: src / duration, kept: true };
  for (const c of L.clips) {
    if (src < c.srcIn) return { f: c.tlIn / L.total, kept: false };
    if (src <= c.srcOut) return { f: (c.tlIn + src - c.srcIn) / L.total, kept: true };
  }
  return { f: 1, kept: false };
}

export function stripRange(s) {
  const L = s.layout;
  return L ? [L.clips[0].srcIn, L.clips[L.clips.length - 1].srcOut] : [0, s.duration];
}

// ---- the reducer -----------------------------------------------------------------------
export function reduce(s, ev) {
  if ((ev.kind === 'job.done' || ev.kind === 'job.stopped') && s.endAt != null) return;      // a job ends once: the first ending wins
  if (ev.kind === 'job.start') { Object.assign(s, createState(), { t0: Date.parse(ev.t), plan: ev.plan, duration: ev.duration }); }
  if (s.t0 == null) s.t0 = Date.parse(ev.t);      // stream joined mid-job
  const time = (Date.parse(ev.t) - s.t0) / 1000;
  const toSrc = (span) => (span.time === 'src' ? [...span.range] : span.range.map((t) => tlToSrc(t, s.layout)));
  s.lastEventTime = Math.max(s.lastEventTime, time);
  s.pending += 1;
  if (ev.msg && ev.kind !== 'mark' && ev.kind !== 'render') { s.feed.push({ t: time, msg: ev.msg }); if (s.feed.length > 5) s.feed.shift(); }

  switch (ev.kind) {
    case 'phase': s.phase = ev.phase; break;

    case 'agent.state': {
      const b = s.bots[ev.agent];
      b.state = ev.state; b.since = time;
      if (ev.state === 'idle' && ev.agent !== 'director') s.lastFinished = { agent: ev.agent, t: time };
      if (ev.state === 'blocked') {
        const k = Object.values(s.tickets).find((x) => x.agent === ev.agent && x.status === 'escalated');
        if (k) b.focus.push({ kind: 'hold', src: k.src, t: time });
      }
      break;
    }

    case 'agent.focus': {
      const src = toSrc(ev.span);
      const [a, z] = stripRange(s);
      s.bots[ev.agent].focus.push({ kind: 'focus', src, t: time, sweep: (src[1] - src[0]) > 0.5 * (z - a) });
      break;
    }

    case 'handoff': {
      const b = s.bots[ev.to];
      b.run += 1; b.task = ev.task;
      const peer = s.lastFinished && time - s.lastFinished.t < 1 && s.lastFinished.agent !== ev.to ? s.lastFinished.agent : null;
      s.handoffs.push({ from: ev.from, to: ev.to, peer, task: ev.task, t: time });
      if (s.handoffs.length > 12) s.handoffs.shift();
      // A bot reworking a ticket goes to that ticket's stretch; otherwise to the middle of the strip.
      const owned = Object.values(s.tickets).filter((k) => k.agent === ev.to && k.status !== 'fixed');
      const src = owned.length ? [Math.min(...owned.map((k) => k.src[0])), Math.max(...owned.map((k) => k.src[1]))] : stripRange(s);
      if (ev.to !== 'archivist') b.focus.push({ kind: 'arrive', src, t: time });
      if (b.focus.length > 16) b.focus.splice(0, b.focus.length - 16);
      break;
    }

    case 'mark': {
      // Marks are re-announced as a set per run: the first mark of a new run replaces the old set.
      const b = s.bots[ev.agent];
      let set = s.marks[ev.mark];
      if (!set || set.run !== b.run || set.agent !== ev.agent) set = s.marks[ev.mark] = { agent: ev.agent, run: b.run, items: [] };
      const src = toSrc(ev.span);
      // A burst of marks becomes one sweep along the strip; the bot lays each mark as it passes.
      let f = b.focus[b.focus.length - 1];
      if (!f || f.kind !== 'marks' || f.run !== b.run || time - f.t > 0.5) {
        f = { kind: 'marks', mark: ev.mark, run: b.run, src: [...src], t: time, sweep: true };
        b.focus.push(f);
      } else { f.src[0] = Math.min(f.src[0], src[0]); f.src[1] = Math.max(f.src[1], src[1]); }
      set.items.push({ src, label: ev.label, t: time, focus: f });
      break;
    }

    case 'edl': s.prevLayout = s.layout; s.layout = makeLayout(ev); s.layoutT = time; break;

    case 'ticket': {
      const old = s.tickets[ev.ticket.id];
      s.tickets[ev.ticket.id] = { ...ev.ticket, src: toSrc({ time: 'tl', range: ev.ticket.tl }), t: old ? old.t : time, statusT: time };
      break;
    }

    case 'render':
      if (ev.progress === 0 || ev.render !== s.render.kind) s.render = { kind: ev.render, progress: 0, start: time, t: time };
      s.render.progress = Math.max(s.render.progress, ev.progress); s.render.t = time;
      if (ev.render === 'final' && s.finalT == null) s.finalT = time;
      break;

    case 'job.done': s.doneAt = s.endAt = time; s.endIntensity = s.intensity; s.score = ev.score; s.note = ev.note ?? null; break;

    // Failed or cancelled: no result follows. The crew stands down where it is, with no finale.
    case 'job.stopped':
      s.stopped = { outcome: ev.outcome, reason: ev.reason };
      s.endAt = time; s.endIntensity = s.intensity;
      for (const b of Object.values(s.bots)) { b.state = 'idle'; b.since = time; }
      break;
  }
}

// ---- intensity: the one 0..1 number every visual reads ---------------------------------
export function tick(s, dt) {
  // The clock runs on its own but never lags the events (a live stream's history arrives in a burst).
  s.now = Math.max(s.now + dt, s.lastEventTime);
  // The job's clock stops when the job does. `now` keeps going: the ending's animation (the coda, the settling) still needs it.
  s.clock = s.endAt != null ? s.endAt : s.now;
  if (dt <= 0) return;
  s.rate += (s.pending / dt - s.rate) * (1 - Math.exp(-dt / 2.5));   // events/s, 2.5 s moving average
  s.pending = 0;
  if (s.endAt != null) {
    const u = Math.min(1, Math.max(0, (s.now - s.endAt) / TAPER_S));
    s.intensity = s.endIntensity + (REST - s.endIntensity) * u * u * (3 - 2 * u);
    return;
  }
  const rendering = s.render.kind && s.render.progress < 1 ? 1 : 0;
  const busy = AGENTS.filter((a) => s.bots[a].state === 'working' || s.bots[a].state === 'thinking').length + rendering;
  const act = 0.5 * Math.min(1, busy / 2) + 0.5 * (1 - Math.exp(-s.rate / 6));
  const target = s.phase ? PHASE_WEIGHT[s.phase] * (0.6 + 0.4 * act) : 0.04;
  const tau = target > s.intensity ? 1.2 : 4;           // swell quickly, settle slowly
  s.intensity += (target - s.intensity) * (1 - Math.exp(-dt / tau));
}
