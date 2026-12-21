// The renderer. It reads the state model (model.js) and never writes to it.
// Everything that moves here is derived from the model plus time; the only private state is
// physical smoothing (bot positions, trail history) and "already emitted" flags for sparks.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { castInfo, castProp, buildCastBot, fitCast, poseCastBot, anchorOf } from './cast.js';
import { Ribbon, Sparks, BarSet } from './fx.js';
import { Stage } from './stage.js';
import { STRIP, WELL, PANEL, CAM, camZ, LAYOUT, layoutFor, layoutK, studioBotPx, clampBotPx } from './world.js';
import { ACTORS } from './model.js';
import { choreograph, xOf as xOfSrc, ticketAt, ticketFlight, TICKET } from './choreo.js';

const TICKET_HUE = new THREE.Color('#ff5a32'), FIXED_HUE = new THREE.Color('#ffd36a');
const TRAIL_MAX = 120;
const GAIT = { sweep: 7, glide: 2.6, rest: 1.8, hold: 2.2 };   // spring stiffness per choreography gait (a blocked bot settles slowly, then stays put)
const WALK_MAX = 6.5;                                          // world units per second: a hurried walk, never a flight
const DOWN = new THREE.Vector3(0, -1, 0);
const TRAIL_K = { idle: 0.35, thinking: 1, working: 1, blocked: 0.2 };   // how bright the footpath is in each mode
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const rnd = (i, k) => { const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };   // the same offcut tumbles the same way every time
const bezier = (a, c, b, u, out) => { const w0 = (1 - u) ** 2, w1 = 2 * u * (1 - u), w2 = u * u; return out.set(w0 * a.x + w1 * c.x + w2 * b.x, w0 * a.y + w1 * c.y + w2 * b.y, w0 * a.z + w1 * c.z + w2 * b.z); };
const GRAVITY = -9, OFFCUT_LIFE = 1.6;

export function createScene(canvas, { reduced, capture, shells = 10, botpx }) {

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: capture });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.95;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#111127');
  scene.fog = new THREE.Fog('#111127', 30, 60);
  const camera = new THREE.PerspectiveCamera(CAM.fov, 16 / 9, 0.1, 200);
  camera.position.set(0, CAM.y + Math.sin(CAM.el) * CAM.dist, CAM.z + CAM.dist * Math.cos(CAM.el));
  camera.lookAt(0, CAM.y, CAM.z);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.maxPolarAngle = 1.45; controls.minDistance = 4; controls.maxDistance = 45;

  // The crew is lit like the lineup: a soft studio environment, a warm key, a cool fill and a back light for the rim.
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.32;
  const hemi = new THREE.HemisphereLight(0xaab6ff, 0x241c34, 0.3);
  const key = new THREE.DirectionalLight(0xffe2c4, 1.5); key.position.set(-6, 10, 10);
  const fill = new THREE.DirectionalLight(0xb2c4ff, 0.74); fill.position.set(10, 4, 8);
  const back = new THREE.DirectionalLight(0xbfa8ff, 1.65); back.position.set(2, 6, -9);
  scene.add(hemi, key, fill, back);

  const bloom = new UnrealBloomPass(new THREE.Vector2(800, 450), 0.38, 0.6, 0.95);
  let composer;     // rebuilt on resize with a multisampled target, so fur and thin props stay clean

  const stage = new Stage(scene);
  const sparks = new Sparks(reduced ? 8 : 1400); scene.add(sparks.points);
  const marks = new BarSet(900); scene.add(marks.mesh);
  const beatArc = new Ribbon(80, castInfo('storyEditor').hue); scene.add(beatArc.mesh);
  const beam = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1, 32, 1, true).translate(0, -0.5, 0), new THREE.ShaderMaterial({   // apex at the origin, widening along -Y
    uniforms: { uColor: { value: new THREE.Color(castInfo('critic').hue) }, uK: { value: 0 } },
    vertexShader: `varying float vY; void main(){ vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uColor; uniform float uK; varying float vY; void main(){ gl_FragColor = vec4(uColor, uK * (0.15 + 0.85 * vY * vY)); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  }));
  scene.add(beam);

  // The layout follows the bot's size in world units, which follows the canvas (see resize): bigger bots get wider lanes and slots.
  let L = LAYOUT;

  // One record per bot: its crew character plus motion smoothing and its footpath history.
  const bots = Object.fromEntries(ACTORS.map((name) => {
    const view = buildCastBot(name, shells);
    view.root.position.set(...L.slots[name].park);
    scene.add(view.root);
    const trail = new Ribbon(TRAIL_MAX, view.hue, { flat: true }); scene.add(trail.mesh);
    const hit = new THREE.Mesh(new THREE.SphereGeometry(1.1), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.y = view.natural / 2; hit.userData.bot = name; view.root.add(hit);
    return [name, { name, view, hit, vel: new THREE.Vector3(), trail, hist: [], pos: view.root.position, head: new THREE.Vector3(), lightPos: new THREE.Vector3(), beam: false, mode: 'idle', dim: 1, touch: 0, look: null, cue: null }];
  }));
  // Props the scene throws in world space, so they do not follow a body: a flag for each beat, an offcut for every third cut, a paper plane for each ticket.
  const flags = Array.from({ length: 16 }, () => { const g = castProp('flag', 'storyEditor'); g.visible = false; g.userData.cloth.position.y = 0.42; scene.add(g); return g; });
  const offcuts = Array.from({ length: 18 }, () => { const m = castProp('chip', 'cutter'); m.visible = false; scene.add(m); return m; });
  const planes = Array.from({ length: 6 }, () => { const m = castProp('plane', 'critic'); m.visible = false; scene.add(m); return m; });
  const dests = { archivist: new THREE.Vector3(), captioner: new THREE.Vector3(), storyEditor: null };   // where a bot's thrown props fly to; null is "the character's own"
  // Reuse a clip token for each thread. Peer transfers carry the clip, Maestro cues the receiver.
  const transfers = new THREE.InstancedMesh(new THREE.BoxGeometry(.54,.34,.085), new THREE.MeshBasicMaterial(), 10);
  transfers.frustumCulled = false;
  const token = new THREE.Object3D();
  scene.add(transfers);
  const threads = Array.from({ length: 10 }, () => { const r = new Ribbon(40, '#ffffff'); scene.add(r.mesh); return r; });
  const arcs = new Map();       // ticket id -> Ribbon
  const emitted = new WeakSet(); // marks whose reveal spark has fired
  const landed = new WeakSet();  // tickets whose paper has arrived

  let S = null;                  // the model, for the helpers below
  const xOf = (src) => xOfSrc(S, src);

  // ---- props in world space ------------------------------------------------------------
  const p0 = new THREE.Vector3(), p1 = new THREE.Vector3(), p2 = new THREE.Vector3();
  // A beat's flag flies from the story editor's hand and plants on the strip at the beat, then settles.
  function plantFlag(g, owner, x, top, age) {
    const u = reduced ? 1 : clamp01(1 + age / 0.4), e = 1 - (1 - u) ** 2;
    g.visible = u > 0;
    p0.set(x, top + 0.2, 0.12);
    g.position.lerpVectors(p1.copy(owner.head).add(p2.set(0.3 * L.k, 0, 0.5 * L.k)), p0, e).y += 1.1 * L.k * 4 * u * (1 - u);
    g.rotation.set(u < 1 ? (1 - u) * 1.2 : reduced ? 0 : 0.2 * Math.exp(-age * 4) * Math.sin(age * 22), 0, 0);
    g.scale.setScalar(1.7);
  }
  // An offcut leaves the cut with a toss that depends only on which cut it is, falls, bounces once on the floor and shrinks away.
  function tumble(m, i, x, age) {
    const vx = (rnd(i, 1) - 0.5) * 2.4, vy = 1.2 + 1.6 * rnd(i, 2), vz = 0.5 + 1.1 * rnd(i, 3);
    let y = STRIP.y + (rnd(i, 4) - 0.5) * 0.6 + vy * age + 0.5 * GRAVITY * age * age;
    if (y < 0.05) y = 0.05 + Math.abs(y - 0.05) * 0.3;
    m.visible = true; m.position.set(x + vx * age, y, 0.2 + vz * age);
    m.rotation.set(age * (3 + 4 * rnd(i, 5)), age * (2 + 3 * rnd(i, 6)), age * 2);
    m.scale.setScalar(0.5 * L.k * (1 - smooth((age - OFFCUT_LIFE + 0.35) / 0.35)));
  }
  // The ticket's paper rides the head of its arc, nose along the way it is going.
  function flyPlane(m, from, mid, to, u) {
    m.visible = true; bezier(from, mid, to, u, m.position);
    m.lookAt(bezier(from, mid, to, Math.min(1, u + 0.03), p0));
    m.scale.setScalar(2 * L.k * (1 - smooth((u - 0.85) / 0.15)));
  }
  // A little burst of the hue's light, for something that has just arrived.
  function burst(at, hue, now) {
    for (let i = 0; i < 10; i++) {
      p0.set((Math.random() - 0.5) * 0.8, Math.random() * 0.6, (Math.random() - 0.5) * 0.8).add(at);
      p2.copy(p0).add(at).multiplyScalar(0.5);
      sparks.emit(at, p2, p0, now, 0.6, 0.25, col.copy(hue).multiplyScalar(2.5));
    }
  }

  // ---- per-frame update ----------------------------------------------------------------
  const tmp = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), col = new THREE.Color();
  const pts = Array.from({ length: TRAIL_MAX }, () => new THREE.Vector3());
  let scanY = 1;
  let emitAcc = 0;

  function update(s, dt) {
    S = s;
    const now = s.now, gain = s.intensity;
    const C = choreograph(s, now, L);   // where each bot is heading; this file only smooths and draws it

    // Bots: spring toward their target, record trail points.
    for (const name of ACTORS) {
      const bot = bots[name], st = s.bots[name];
      const cb = C.bots[name]; bot.mode = cb.mode; bot.dim = cb.dim; bot.look = cb.look; bot.cue = cb.cue; bot.cycle = cb.cycle;
      tmp.set(...cb.pos);
      const omega = GAIT[cb.gait];
      if (dt > 0) {
        const ex = Math.exp(-omega * dt);
        for (const k of ['x', 'y', 'z']) {
          const x = bot.pos[k] - tmp[k], v = bot.vel[k];
          bot.pos[k] = tmp[k] + (x + (v + omega * x) * dt) * ex;
          bot.vel[k] = (v - omega * (v + omega * x) * dt) * ex;
        }
        const sp = Math.hypot(bot.vel.x, bot.vel.z);
        if (sp > WALK_MAX) { bot.vel.x *= WALK_MAX / sp; bot.vel.z *= WALK_MAX / sp; }
        const last = bot.hist[bot.hist.length - 1];
        if (!last || last.p.distanceTo(bot.pos) > 0.05) bot.hist.push({ p: bot.pos.clone(), t: now, v: bot.vel.length() });
        if (bot.hist.length > TRAIL_MAX - 1) bot.hist.shift();
      }
      if (name === 'archivist') scanY = WELL.y0 + (WELL.y1 - WELL.y0) * (cb.scan ?? 0.5);
      bot.head.set(bot.pos.x, bot.pos.y + bot.view.height * 0.8, bot.pos.z);
      bot.beam = cb.beam; bot.at = cb.at; bot.span = cb.span;
    }

    // Marks: each appears when its bot's sweep passes it, flashes, then settles to dim residue.
    marks.begin();
    const bottom = STRIP.y - STRIP.h / 2, top = STRIP.y + STRIP.h / 2;
    const residue = 0.3 + 0.35 * gain;
    const hues = { beat: bots.storyEditor.view.hue, cut: bots.cutter.view.hue, caption: bots.captioner.view.hue };
    const beatTops = [];
    let fi = 0, oi = 0;
    for (const kind of ['beat', 'cut', 'caption']) {
      const set = s.marks[kind]; if (!set) continue;
      const owner = bots[set.agent];
      for (const [mi, m] of set.items.entries()) {
        const rt = C.revealAt(set, m);
        if (now < rt) continue;
        const age = now - rt, flash = reduced ? 0 : Math.exp(-age * 4), hue = hues[kind];
        const x0 = xOf(m.src[0]), x1 = xOf(m.src[1]);
        if (!emitted.has(m)) {
          emitted.add(m);
          if (!reduced && age < 0.5) {
            if (kind === 'caption') { a.copy(owner.head); b.set((x0 + x1) / 2, bottom - 0.13, 0.08); c.lerpVectors(a, b, 0.5).y += 0.3; sparks.emit(a, c, b, now, 0.55, 0.32, col.copy(hue).multiplyScalar(3)); }
            else for (let i = 0; i < (kind === 'beat' ? 8 : 5); i++) {
              a.set(x0, kind === 'beat' ? top : STRIP.y, 0.1); b.set(x0 + (Math.random() - 0.5) * 0.5, kind === 'beat' ? top + 0.6 + Math.random() * 0.9 : STRIP.y + (Math.random() - 0.5) * 1.4, 0.3 + Math.random() * 0.3);
              c.lerpVectors(a, b, 0.5); sparks.emit(a, c, b, now, 0.7 + Math.random() * 0.5, 0.25, col.copy(hue).multiplyScalar(2.5));
            }
          }
        }
        if (kind === 'beat') {
          const grow = reduced ? 1 : smooth(age * 2.5);
          if (fi < flags.length) plantFlag(flags[fi++], owner, x0, top, age);
          marks.bar(x0 - 0.02, x0 + 0.02, bottom - 0.05, top + 0.8 * grow, 0.07, hue, residue * 1.3 + flash * 3);
          marks.bar(x0, x1, top + 0.03, top + 0.07, 0.06, hue, residue * 0.7 + flash);
          if (grow >= 1) beatTops.push({ x: x0, y: top + 0.8 });
        } else if (kind === 'cut') {
          marks.bar(x0 - 0.014, x0 + 0.014, bottom - 0.06, top + 0.06, 0.08, hue, residue * 1.5 + flash * 5);
          if (!reduced && mi % 3 === 0 && age < OFFCUT_LIFE && oi < offcuts.length) tumble(offcuts[oi++], mi, x0, age);
        } else {
          marks.bar(x0 + 0.01, Math.max(x0 + 0.03, x1 - 0.01), bottom - 0.17, bottom - 0.1, 0.08, hue, residue * 1.1 + flash * 2.5);
        }
      }
    }

    for (; fi < flags.length; fi++) flags[fi].visible = false;
    for (; oi < offcuts.length; oi++) offcuts[oi].visible = false;

    // The story's shape: an arc through the beat posts, highest at the middle of the story.
    // Beats the cut removed collapse onto one boundary; keep one point per place.
    const tops = beatTops.sort((p, q) => p.x - q.x).filter((p, i, arr) => i === 0 || p.x - arr[i - 1].x > 0.05);
    dests.storyEditor = tops.length ? (dests.storyEditor ?? new THREE.Vector3()).set(tops[tops.length - 1].x, tops[tops.length - 1].y + 0.1, 0.1) : null;   // the pencil draws toward the newest post
    if (tops.length > 1) {
      const curve = new THREE.CatmullRomCurve3(tops.map((p, i) => new THREE.Vector3(p.x, p.y + 0.15 + 0.7 * Math.sin(Math.PI * i / (tops.length - 1)), 0.07)));
      const n = 60; for (let i = 0; i < n; i++) curve.getPoint(i / (n - 1), pts[i]);
      beatArc.update(pts, n, camera.position, () => 0.04, () => 0.25 + 0.45 * gain);
    } else beatArc.update(pts, 0, camera.position);

    // Tickets: a band on the strip and an arc thrown from the critic to the owner.
    let planeI = 0;
    for (const k of Object.values(s.tickets)) {
      const age = now - k.statusT, x0 = xOf(k.src[0]), x1 = xOf(k.src[1]);
      let alpha, hue = TICKET_HUE, pulse = 1;
      if (k.status === 'fixed') { alpha = 1 - smooth(age / 2.5); hue = col.copy(TICKET_HUE).lerp(FIXED_HUE, smooth(age * 2)); }
      else if (k.status === 'escalated') { pulse = reduced ? 1 : 0.6 + 0.4 * Math.sin(now * 3); alpha = pulse; }
      else alpha = 0.75;
      marks.bar(x0, x1, bottom, top, 0.04, hue, 0.16 * alpha);
      let r = arcs.get(k.id);
      if (!r) { r = new Ribbon(48, TICKET_HUE); scene.add(r.mesh); arcs.set(k.id, r); }
      r.color.copy(hue);
      if (alpha <= 0.01) { r.update(pts, 0, camera.position); continue; }
      anchorOf(bots.critic.view, 'lens', a); b.copy(bots[k.agent].head).y += 0.35 * L.k; c.lerpVectors(a, b, 0.5); c.y += (1 + 0.1 * Math.abs(a.x - b.x)) * L.k;
      const flight = ticketFlight(s, k, now), thrown = reduced ? (now >= ticketAt(s, k) ? 1 : 0) : smooth(flight), n = Math.round(48 * thrown);
      if (n < 2) { r.update(pts, 0, camera.position); continue; }
      for (let i = 0; i < n; i++) bezier(a, c, b, i / 47, pts[i]);
      if (!reduced && flight < 1 && planeI < planes.length) flyPlane(planes[planeI++], a, c, b, thrown);
      else if (flight >= 1 && !landed.has(k) && now - ticketAt(s, k) - TICKET.fly < 0.5) { landed.add(k); if (!reduced) burst(b, hue, now); }   // the paper arrives
      r.update(pts, n, camera.position, () => 0.045, (i, u) => alpha * (0.45 + 0.3 * gain) * (reduced ? 1 : 0.7 + 0.3 * Math.sin(u * 18 - now * 3)));
    }

    for (; planeI < planes.length; planeI++) planes[planeI].visible = false;

    // Critic's scanning beam, and a pool of light where it lands.
    const cr = bots.critic;
    beam.material.uniforms.uK.value = cr.beam ? (0.018 + 0.03 * gain) : 0;
    const [s0, s1] = cr.span ?? [cr.at - 0.6, cr.at + 0.6], spread = Math.min(1.2, Math.max(0.5, (s1 - s0) / 1.8));
    anchorOf(cr.view, 'lens', a); b.set(cr.at, bottom, 0.05);
    const bl = a.distanceTo(b); beam.scale.set(spread, bl, spread); beam.position.copy(a); beam.quaternion.setFromUnitVectors(DOWN, c.subVectors(b, a).normalize());
    if (cr.beam) marks.bar(cr.at - spread * 0.6, cr.at + spread * 0.6, bottom, top, 0.05, cr.view.hue, 0.25 + 0.2 * gain);

    // Render progress: a thin bar under the panel, one fill for proxies and one for the final.
    if (s.render.kind) {
      const x0 = PANEL.x - PANEL.w / 2, w = PANEL.w * s.render.progress;
      marks.bar(x0, x0 + PANEL.w, PANEL.y - PANEL.h / 2 - 0.22, PANEL.y - PANEL.h / 2 - 0.19, PANEL.z + 0.6, col.setRGB(1, 1, 1), 0.06);
      marks.bar(x0, x0 + w, PANEL.y - PANEL.h / 2 - 0.22, PANEL.y - PANEL.h / 2 - 0.19, PANEL.z + 0.6, col.set(s.render.kind === 'final' ? '#ffe2b8' : '#8fb8ff'), s.render.kind === 'final' ? 1.4 : 0.6);
    }
    marks.end();

    // Handoffs: a bead of light runs down a thread from the director, and the agent that just
    // finished passes its work along a second thread in its own hue.
    let ti = 0;
    transfers.count = 0;
    for (const h of s.handoffs) {
      const age = now - h.t; if (age < 0 || age > 3.6) continue;
      for (const [from, delay] of [[h.from, 0], [h.peer, 0.2]]) {
        if (!from || ti >= threads.length) continue;
        const r = threads[ti++], ag = age - delay; r.color.copy(bots[from].view.hue);
        if (ag < 0) { r.update(pts, 0, camera.position); continue; }
        if (from === 'director') anchorOf(bots[from].view, 'tip', a); else a.copy(bots[from].head);   // the director's thread starts at the baton tip
        b.copy(bots[h.to].head); b.y += 0.3 * L.k; c.lerpVectors(a, b, 0.5); c.y += (0.8 + 0.06 * a.distanceTo(b)) * L.k;
        for (let i = 0; i < 40; i++) { const u = i / 39, w0 = (1 - u) ** 2, w1 = 2 * u * (1 - u), w2 = u * u; pts[i].set(w0 * a.x + w1 * c.x + w2 * b.x, w0 * a.y + w1 * c.y + w2 * b.y, w0 * a.z + w1 * c.z + w2 * b.z); }
        const bead = ag / 1.1, fade = reduced ? Math.exp(-ag * 2.5) : 1 - smooth((ag - 1.2) / 2.4);
        if (delay && !reduced && bead < 1) {
          bezier(a, c, b, bead, token.position);
          token.rotation.set(.1, 0, .32 * Math.cos(bead * Math.PI));
          token.scale.setScalar(L.k * Math.sin(Math.PI * bead));
          token.updateMatrix();
          transfers.setMatrixAt(transfers.count, token.matrix);
          transfers.setColorAt(transfers.count++, r.color);
        }
        const k = delay ? 0.75 : 1;
        r.update(pts, 40, camera.position,
          (i, u) => 0.035 + (reduced ? 0 : 0.09 * Math.exp(-((u - bead) ** 2) / 0.003)),
          (i, u) => k * fade * (0.3 + 0.25 * gain + (reduced ? 0.6 : 1.8 * Math.exp(-((u - bead) ** 2) / 0.004)) * (bead < 1.05 || reduced ? 1 : 0)));
      }
    }
    if (transfers.count) {
      transfers.instanceMatrix.needsUpdate = true;
      transfers.instanceColor.needsUpdate = true;
    }
    for (; ti < threads.length; ti++) threads[ti].update(pts, 0, camera.position);

    // Archivist: transcript words rise from the footage and drift onto the strip.
    if (!reduced && s.bots.archivist.state === 'working' && dt > 0) {
      emitAcc += dt * (9 + 14 * gain);
      while (emitAcc >= 1) {
        emitAcc -= 1;
        a.set(WELL.x + (Math.random() - 0.5) * 0.8, WELL.y0 + Math.random() * (WELL.y1 - WELL.y0), WELL.z);
        b.set((Math.random() - 0.5) * STRIP.W, STRIP.y + (Math.random() - 0.5) * STRIP.h, 0.06);
        c.set((a.x + b.x) / 2, STRIP.y + 0.6 + Math.random() * 1.2, 0.8);
        sparks.emit(a, c, b, now, 2 + Math.random() * 1.2, 0.22, col.copy(bots.archivist.view.hue).multiplyScalar(2));
      }
    }
    if (s.doneAt != null && !reduced && !bots.director.coda) { // coda: one soft ring of light rises off the finished video
      bots.director.coda = true;
      for (let i = 0; i < 60; i++) {
        const t = i / 60 * Math.PI * 2; a.set(PANEL.x + Math.cos(t) * 1.6, PANEL.y + Math.sin(t) * 0.9, PANEL.z);
        b.set(PANEL.x + Math.cos(t) * 2.6, PANEL.y + 1.2 + Math.sin(t) * 1.5, PANEL.z + 0.5); c.lerpVectors(a, b, 0.4);
        sparks.emit(a, c, b, now, 2.2, 0.3, col.setRGB(2.2, 1.9, 1.5));
      }
    }
    if (s.doneAt == null) bots.director.coda = false;

    // Frames take the hue of the bot working over them; a bot that is off the strip (the archivist at the well) touches nothing.
    const touch = ACTORS.filter((n) => n !== 'director').map((n) => {
      const bt = bots[n], on = n !== 'archivist' && Math.abs(bt.pos.x) < STRIP.W / 2 + 0.5 ? (bt.mode === 'working' ? 1 : bt.mode === 'thinking' ? 0.5 : 0) : 0;
      bt.touch += (on - bt.touch) * (1 - Math.exp(-dt * 5));
      return { x: bt.at ?? bt.pos.x, color: bt.view.hue, k: bt.touch };
    });
    stage.update(s, { sparks, now, gain, reduced, scanY, touch });
    sparks.update(now, 0.6 + 0.6 * gain);
    updateLook(s, dt);
  }

  // ---- styling, trails, camera (things the camera position feeds into) ------------------
  let follow = null, auto = true, camT = new THREE.Vector3(0, CAM.y, CAM.z);   // where the camera looks (y, z follow the bot size)
  const lights = [], lv = new THREE.Vector3(), aim = new THREE.Vector3();
  // What a bot watches, as a world point: another bot's head, the camera, or its span on the strip (above it, so its eyes lift and its body stays facing us).
  // A bot never turns its back on us to look at something behind it: the point is slid toward the camera until it is within
  // about 35 degrees (more for the director), so the bot looks across (with its eyes and a part turn) and its face stays on show.
  const watch = (bot) => {
    const W = bot.look;
    if (!W) return null;
    if (W === 'camera') return camera.position;
    const t = W.actor ? bots[W.actor].head : W.at ? lv.set(...W.at) : lv.set(W.strip, STRIP.y, bot.pos.z + 8);
    const slope = bot === bots.director ? 0.5 : 1.4;   // the conductor turns further to point at a receiver, and it stands where its face still shows
    return aim.copy(t).setZ(Math.max(t.z, bot.pos.z + slope * Math.abs(t.x - bot.pos.x) + 0.3 * L.k));
  };
  // Where a bot's own thrown props should land: Reel's cards at the start of the strip, Quill's letters on the caption line under it, Plot's pencil at the newest beat.
  function destOf(name) {
    if (name === 'archivist') return dests.archivist.set(-STRIP.W / 2 + 0.6, STRIP.y, 0.1);
    if (name === 'captioner') return dests.captioner.set(bots.captioner.pos.x, STRIP.y - STRIP.h / 2 - 0.13, 0.1);
    return dests[name] ?? null;
  }
  const halos = ACTORS.map(name => {
    const ring = new THREE.Mesh(new THREE.RingGeometry(.74,.79,40), new THREE.MeshBasicMaterial({
      color: bots[name].view.hue, transparent: true, depthWrite: false,
    }));
    ring.rotation.x = -Math.PI/2;
    scene.add(ring);
    return ring;
  });
  function updateLook(s, dt) {
    const now = s.now, gain = s.intensity;
    const lastH = s.handoffs[s.handoffs.length - 1];
    lights.length = 0;
    ACTORS.forEach((name,index) => {
      const bot = bots[name], dim = bot.dim;
      const halo = halos[index];
      const receiving = lastH?.to === name && now - lastH.t < 1.5;
      halo.position.copy(bot.pos);
      halo.position.y += .025;
      halo.scale.setScalar(L.k);
      halo.material.opacity = receiving || follow === name ? .98 : bot.mode === 'idle' ? .19 : .76;
      const stride = reduced ? 0 : 1;      // reduced motion: no gait, so the bot glides without bounce
      poseCastBot(bot.view, { state: bot.mode, intensity: gain, time: now, lookAt: watch(bot), action: bot.cue, vx: bot.vel.x * stride, vz: bot.vel.z * stride, dim, camera, cycle: bot.cycle, dest: destOf(name), still: reduced });
      // Footpath: the ground it just walked, fading over 2-4 s (0.8 s in reduced motion). Newest point first.
      const life = reduced ? 0.8 : 2 + 2 * gain;
      while (bot.hist.length && now - bot.hist[0].t > life) bot.hist.shift();
      const n = bot.hist.length + 1;
      pts[0].copy(bot.pos); for (let j = 1; j < n; j++) pts[j].copy(bot.hist[n - 1 - j].p);
      for (let j = 0; j < n; j++) pts[j].y = 0.012;
      const ages = (j) => (j === 0 ? 0 : now - bot.hist[n - 1 - j].t);
      const k = TRAIL_K[bot.mode] * (0.5 + 0.5 * gain) * dim;
      bot.trail.update(pts, n, camera.position, (j) => 0.22 * L.k * (1 - 0.6 * ages(j) / life), (j) => 0.2 * k * (1 - ages(j) / life) ** 1.6);
      lights.push({ pos: bot.lightPos.set(bot.pos.x, 0.45 * L.k, bot.pos.z), color: col.clone().copy(bot.view.hue).multiplyScalar((bot.mode === 'idle' ? 0.25 : 0.9) * (0.4 + 0.8 * gain) * dim) });
    });
    const panelLit = s.render.kind === 'final' ? s.render.progress : 0;
    lights.push({ pos: new THREE.Vector3(PANEL.x, 1.2, PANEL.z + 1), color: new THREE.Color(1, 0.85, 0.65).multiplyScalar(0.2 + 1.2 * panelLit) });
    stage.setLights(lights);

    bloom.strength = 0.25 + 0.3 * gain;
    hemi.intensity = 0.18 + 0.2 * gain;

    // Camera: slow drift, easing toward where the work is. Never cuts. After the job it eases back to take in the front row that bows.
    const coda = reduced || s.doneAt == null ? 0 : smooth((now - s.doneAt) / 3);
    if (follow) camT.lerp(bots[follow].pos, 1 - Math.exp(-dt * 3));
    else if (auto) {
      const busy = ACTORS.filter((n) => n !== 'director' && bots[n].mode !== 'idle');
      const fx = busy.length ? busy.reduce((p, n) => p + bots[n].pos.x, 0) / busy.length : 0;
      if (reduced) camT.set(0, CAM.y, camZ(L.k));   // reduced motion: the camera stays where it is
      else camT.lerp(tmp.set(fx * 0.15, CAM.y - 0.6 * coda, camZ(L.k)), 1 - Math.exp(-dt * 0.6));
    }
    if (auto || follow) {
      const az = reduced ? 0 : Math.sin(now * 0.05) * 0.05 * (0.3 + gain);
      const r = CAM.dist * (1 - 0.05 * gain) * (1 + 0.1 * coda), el = CAM.el - 0.03 * gain;   // elevation (rad) eases lower as the job builds
      camera.position.set(camT.x + Math.sin(az) * Math.cos(el) * r, camT.y + Math.sin(el) * r, camT.z + Math.cos(az) * Math.cos(el) * r);
      controls.target.copy(camT); camera.lookAt(camT);
    } else controls.update();
  }

  // ---- interaction: hover a bot for its task, click to follow, Escape to release --------
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  const hits = ACTORS.map((n) => bots[n].hit);
  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    mouse.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    return ray.intersectObjects(hits, false)[0]?.object.userData.bot ?? null;
  }
  let hovered = null;
  canvas.addEventListener('pointermove', (ev) => { hovered = pick(ev); canvas.style.cursor = hovered ? 'pointer' : ''; });
  canvas.addEventListener('click', (ev) => { const n = pick(ev); if (n) follow = n; });
  controls.addEventListener('start', () => { auto = false; follow = null; });
  const onKey = (e) => { if (e.key === 'Escape') { follow = null; auto = true; } };
  addEventListener('keydown', onKey);

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    const pr = renderer.getPixelRatio();
    composer?.dispose();
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: 4 }));
    composer.setSize(w, h);
    composer.addPass(new RenderPass(scene, camera)); composer.addPass(bloom); composer.addPass(new OutputPass());
    camera.aspect = w / h;
    camera.zoom = Math.min(1, camera.aspect / 1.78);
    camera.updateProjectionMatrix();
    const px = botpx == null ? studioBotPx(h) : clampBotPx(botpx);
    L = layoutFor(layoutK(px, h));
    fitCast(ACTORS.map((n) => bots[n].view), px, h);
    stage.setLayout(L);
    sparks.uniforms.uScale.value = h * renderer.getPixelRatio() * 0.9;
  }

  // One frame, with the renderer's counters cleared first so info() covers the whole frame (every pass), not the last pass.
  renderer.info.autoReset = false;
  function draw() { renderer.info.reset(); composer.render(); }
  const info = () => { const { calls, triangles } = renderer.info.render; return { calls, triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }; };

  // Screen positions for the HTML name tags: just under a bot's feet, or above the director's head (the front row would cover its feet).
  function tags() {
    return ACTORS.map((name) => {
      const me = bots[name].pos, beside = name === 'director';
      const p = beside ? tmp.copy(bots[name].head).setY(bots[name].head.y + 0.85 * L.k).project(camera) : tmp.set(me.x, me.y, me.z + 0.6 * L.k).project(camera);
      const covered = ACTORS.some((n) => n !== name && bots[n].pos.z > me.z + L.foot.rz && Math.abs(bots[n].pos.x - me.x) < 2 * L.foot.rx);   // a bot standing in front hides this one's tag
      return { name, mode: bots[name].mode, x: (p.x + 1) / 2 * canvas.clientWidth, y: (1 - p.y) / 2 * canvas.clientHeight, hovered: hovered === name, followed: follow === name, covered: covered && !beside };
    });
  }

  // Dev check (?measure): where each bot's body is on the canvas, in CSS px. `body` is its skin and legs (what botpx sizes); `all` adds the props it carries.
  const sk = new THREE.Vector3();
  function measure() {
    camera.updateMatrixWorld();
    const rect = () => ({ x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 });
    const grow = (r, v) => { v.project(camera); const x = (v.x + 1) / 2 * canvas.clientWidth, y = (1 - v.y) / 2 * canvas.clientHeight; r.x0 = Math.min(r.x0, x); r.x1 = Math.max(r.x1, x); r.y0 = Math.min(r.y0, y); r.y1 = Math.max(r.y1, y); };
    const walk = (obj, r, seen) => obj.traverse((o) => {
      if (!o.isMesh || !o.visible || !o.geometry || seen.has(o.geometry) || o.material.blending === THREE.AdditiveBlending) return;
      seen.add(o.geometry); const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i += 5) grow(r, sk.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
    });
    return Object.fromEntries(ACTORS.map((n) => {
      const v = bots[n].view, rig = v.rig; v.root.updateMatrixWorld(true);
      const body = rect(), all = rect();
      walk(rig.body.children[0], body, new Set()); walk(rig.leg.L, body, new Set()); walk(rig.leg.R, body, new Set()); walk(v.root, all, new Set());
      const r = (q) => ({ x: Math.round(q.x0), y: Math.round(q.y0), w: Math.round(q.x1 - q.x0), h: Math.round(q.y1 - q.y0) });
      return [n, { body: r(body), all: r(all), mode: bots[n].mode, pos: bots[n].pos.toArray().map((x) => +x.toFixed(2)) }];
    }));
  }

  // Screen position under the preview panel, for its HTML label.
  function panelAnchor() {
    const p = tmp.set(PANEL.x, PANEL.y - PANEL.h / 2 - 0.55, PANEL.z + 0.6).project(camera);
    return { x: (p.x + 1) / 2 * canvas.clientWidth, y: (1 - p.y) / 2 * canvas.clientHeight };
  }

  // Release everything the scene holds: the window listener, the controls, the composer and the GL context. Safe to call once.
  function dispose() {
    removeEventListener('keydown', onKey);
    controls.dispose();
    composer?.dispose();
    scene.traverse((o) => { o.geometry?.dispose?.(); for (const m of [o.material].flat()) { if (!m) continue; for (const v of Object.values(m)) v?.isTexture && v.dispose(); m.dispose?.(); } });
    renderer.dispose();
    renderer.forceContextLoss();
  }

  return { update, draw, resize, tags, panelAnchor, info, measure, dispose };
}
