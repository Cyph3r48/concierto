import { HANDOFF } from './choreo.js';
// The Control Room, mounted into one element. This is what the prototype's main.js did, without the page around it:
// events go in through `dispatch`, the model and the scene read them, and the HUD labels sit in the DOM over the canvas.
// Nothing here fetches, opens a connection or reads the URL: the caller feeds it SceneEvents and chooses the options.
import { createState, reduce, tick, ACTORS } from './model.js';
import { createScene } from './scene.js';
import { watchContext } from './context.js';
import { stations, stationStatus, scoreLabel } from './stations.js';
import { castInfo } from './cast.js';
import { clampBotPx } from './world.js';

const esc = (text) => text.replace(/[<&>]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' })[c]);

// Labels never collide: where two would overlap, the lower one slides down. Returns the names that had to move.
function declutter(items) {
  const placed = [], moved = [];
  for (const it of items.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const w = it.el.offsetWidth, h = it.el.offsetHeight;
    let y = it.y, hit;
    while ((hit = placed.find((p) => Math.abs(p.x - it.x) < (p.w + w) / 2 + 4 && y < p.y + p.h + 2 && y + h + 2 > p.y))) y = hit.y + hit.h + 2;
    if (y !== it.y) moved.push(it.name);
    placed.push({ x: it.x, y, w, h });
    it.el.style.transform = `translate(${it.x}px, ${y}px) translate(-50%, 0)`;
  }
  return moved;
}

// options: reduced (no gait, fixed camera), shells (fur layers, 1..48), botpx (how tall a bot stands in CSS px, 32..160, adaptive default),
// patience and onGone (tell the caller when a lost canvas has not come back after that many ms, so it can mount a new room),
// capture (keep the drawing buffer so a screenshot tool can read the canvas), speed (clock multiplier, 1 = real time).
export function mountRoom(host, { reduced = false, botpx, capture = false, speed = 1, patience, onGone } = {}) {
  const px = botpx == null ? undefined : clampBotPx(Number(botpx));
  host.classList.add('cr-root');
  host.innerHTML = `<canvas class="cr-stage"></canvas><div class="cr-tags"></div>
    <div class="cr-recovery" role="status" hidden>The picture stopped, but your edit is not affected. Trying to bring it back…</div>
    <div class="cr-hud cr-top">
      <div class="cr-line"><span class="cr-phase">waiting</span><span class="cr-clock">00:00.0</span><span class="cr-panel"></span></div>
      <div class="cr-stations">${stations.map(([actor,label]) =>
        `<div class="cr-station" style="--hue:${castInfo(actor).hue}"><b>${label}</b><span></span></div>`
      ).join('')}</div>
    </div>
    <div class="cr-hud cr-feed"></div>`;
  const $ = (cls) => host.querySelector(`.${cls}`);
  const canvas = $('cr-stage');
  const desks = host.querySelectorAll('.cr-station');
  if (capture) host.classList.add('cr-still');

  const state = createState();
  const view = createScene(canvas, { reduced, capture, botpx: px });
  const context = watchContext(canvas, view, { patience, onGone });
  context.resize();
  const observer = new ResizeObserver(context.resize);
  observer.observe(canvas);

  const tagEls = Object.fromEntries(ACTORS.map((name) => {
    const c = castInfo(name), el = document.createElement('div');
    el.className = 'cr-tag'; el.style.setProperty('--hue', c.hue);
    el.innerHTML = `<b>${esc(c.name)}</b><i></i><span><u>${esc(c.role)}</u> </span>`; $('cr-tags').append(el);
    return [name, el];
  }));

  // Station labels update on events and when a brief receiving state elapses.
  let dirty = true, receivingUntil = -Infinity;
  function updateDesks() {
    const last = state.handoffs.at(-1);
    if (!dirty && state.now < receivingUntil) return;
    dirty = false;
    receivingUntil = last && state.now < last.t + HANDOFF.depart ? last.t + HANDOFF.depart : Infinity;
    stationStatus(state).forEach(({status,detail},i)=>{
      desks[i].dataset.state = status;
      desks[i].lastElementChild.textContent = status === 'idle' || status === 'current' ? detail : status;
    });
    const r = state.render;
    $('cr-panel').textContent = state.stopped ? 'Stopped' : state.doneAt != null ? 'Final · ' + scoreLabel(state.score)
      : r.kind ? (r.kind === 'final' ? 'Final' : 'Proxy') + ' · ' + Math.round(r.progress * 100) + '%'
      : state.layout ? 'Cut · ' + state.layout.total.toFixed(1) + ' s' : 'Timeline';
    $('cr-feed').textContent = state.feed.at(-1)?.msg ?? '';
  }

  function hud(ready) {
    updateDesks();
    const ending = state.stopped ? `stopped · ${state.stopped.outcome === 'cancelled' ? 'cancelled' : state.stopped.reason}` : state.doneAt != null ? `done · ${scoreLabel(state.score)}${state.note ? ' · finished early' : ''}` : null;
    const phase = $('cr-phase'); phase.textContent = ending ?? state.phase ?? 'waiting'; phase.title = state.stopped?.reason ?? state.note ?? '';
    host.dataset.ending = state.stopped ? 'stopped' : state.doneAt != null ? 'done' : '';
    const t = Math.max(0, state.clock); $('cr-clock').textContent = `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(1).padStart(4, '0')}`;

    if (!ready) return;
    const items = [];
    for (const tg of view.tags()) {
      const el = tagEls[tg.name], st = state.bots[tg.name];
      el.dataset.state = tg.mode; el.classList.toggle('cr-hover', tg.hovered || tg.followed); el.classList.toggle('cr-covered', tg.covered && !tg.hovered);
      el.querySelector('i').textContent = tg.mode;
      el.querySelector('span').lastChild.textContent = st.task ?? '';
      const pad = el.offsetWidth / 2 + 6;
      const x = Math.max(pad, Math.min(host.clientWidth - pad, tg.x));
      items.push({ name: tg.name, el, x, y: tg.y });
    }
    return declutter(items);
  }

  const recovery = $('cr-recovery'), tags = $('cr-tags');
  let last = performance.now(), frame = 0, gone = false;
  const loop = (now) => {
    if (gone) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    tick(state, dt * speed);
    const ready = context.ready(now);
    if (ready !== recovery.hidden) {
      recovery.hidden = ready;
      tags.hidden = !ready;
      canvas.style.opacity = ready ? '' : '0'; // a lost canvas can turn white
    }
    if (ready) {
      view.update(state, dt * speed);
      view.draw();
    }
    hud(ready);
    frame = requestAnimationFrame(loop);
  };
  frame = requestAnimationFrame(loop);

  return {
    /** One SceneEvent, as events.ndjson has it. */
    dispatch: (event) => { reduce(state, event); dirty = true; },
    /** What the crew is doing right now, for a test or a caption: phase, clock and each bot's mode. */
    snapshot: () => ({ phase: state.phase, done: state.doneAt != null, stopped: state.stopped?.outcome ?? null, score: state.score, now: state.now, clock: state.clock, intensity: state.intensity, bots: Object.fromEntries(ACTORS.map((n) => [n, state.bots[n].state])) }),
    /** The renderer's counters for the last frame, and where each bot stands on the canvas (CSS px): dev checks. */
    info: () => view.info(),
    measure: () => view.measure(),
    dispose() {
      gone = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      context.dispose();
      view.dispose();
      host.innerHTML = '';
      host.classList.remove('cr-root', 'cr-still');
    },
  };
}
