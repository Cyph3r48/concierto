// The renderer. It reads the state model (model.js) and never writes to it.
// Everything that moves here is derived from the model plus time; the only private state is
// physical smoothing (bot positions, trail history) and clip transfers.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { castInfo, buildCastBot, fitCast, poseCastBot, anchorOf } from './cast.js';
import { Ribbon, Sparks, BarSet } from './fx.js';
import { Stage } from './stage.js';
import { STRIP, WELL, PANEL, CAM, camZ, LAYOUT, layoutFor, layoutK, studioZoom, studioBotPx, clampBotPx } from './world.js';
import { ACTORS } from './model.js';
import { choreograph, xOf as xOfSrc, ticketAt, ticketFlight } from './choreo.js';

const TICKET_HUE = new THREE.Color('#ff5a32'), FIXED_HUE = new THREE.Color('#ffd36a');
const TRAIL_MAX = 120;
const GAIT = { sweep: 7, glide: 2.6, rest: 1.8, hold: 2.2 };   // spring stiffness per choreography gait (a blocked bot settles slowly, then stays put)
const WALK_MAX = 6.5;                                          // world units per second: a hurried walk, never a flight
const DOWN = new THREE.Vector3(0, -1, 0);
const TRAIL_K = { idle: 0.35, thinking: 1, working: 1, blocked: 0.2 };   // how bright the footpath is in each mode
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const bezier = (a, c, b, u, out) => { const w0 = (1 - u) ** 2, w1 = 2 * u * (1 - u), w2 = u * u; return out.set(w0 * a.x + w1 * c.x + w2 * b.x, w0 * a.y + w1 * c.y + w2 * b.y, w0 * a.z + w1 * c.z + w2 * b.z); };
export function createScene(canvas, { reduced, capture, botpx }) {

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: capture });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.95;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#000000');
  scene.fog = new THREE.Fog('#000000', 30, 60);
  const camera = new THREE.PerspectiveCamera(CAM.fov, 16 / 9, 0.1, 200);
  camera.position.set(0, CAM.y + Math.sin(CAM.el) * CAM.dist, CAM.z + CAM.dist * Math.cos(CAM.el));
  camera.lookAt(0, CAM.y, CAM.z);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.maxPolarAngle = 1.45; controls.minDistance = 4; controls.maxDistance = 45;

  // The crew is lit like the lineup: a soft studio environment, a warm key, a cool fill and a back light for the rim.
  let environment;
  function lightRoom() {
    const generator = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    environment = generator.fromScene(room, 0.04);
    scene.environment = environment.texture;
    room.dispose();
    generator.dispose();
  }
  lightRoom();
  scene.environmentIntensity = 0.32;
  const hemi = new THREE.HemisphereLight(0xaab6ff, 0x241c34, 0.3);
  const key = new THREE.DirectionalLight(0xfff6ef, 2.1); key.position.set(-6, 10, 10);
  const fill = new THREE.DirectionalLight(0xb2c4ff, 0.74); fill.position.set(10, 4, 8);
  const back = new THREE.DirectionalLight(0xbfa8ff, 1.65); back.position.set(2, 6, -9);
  scene.add(hemi, key, fill, back);

  let bloom, composer;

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
    const view = buildCastBot(name);
    view.root.position.set(...L.slots[name].park);
    scene.add(view.root);
    const trail = new Ribbon(TRAIL_MAX, view.hue, { flat: true }); scene.add(trail.mesh);
    const hit = new THREE.Mesh(new THREE.SphereGeometry(.57), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.y = view.natural / 2; hit.userData.bot = name; view.root.add(hit);
    return [name, { name, view, hit, vel: new THREE.Vector3(), trail, hist: [], pos: view.root.position, head: new THREE.Vector3(), lightPos: new THREE.Vector3(), beam: false, mode: 'idle', dim: 1, touch: 0, look: null, cue: null }];
  }));
  // Reuse a clip token for each thread. Peer transfers carry the clip, Maestro cues the receiver.
  const transfers = new THREE.InstancedMesh(new THREE.BoxGeometry(.54,.34,.085), new THREE.MeshBasicMaterial(), 10);
  transfers.frustumCulled = false;
  const token = new THREE.Object3D();
  scene.add(transfers);
  const threads = Array.from({ length: 10 }, () => { const r = new Ribbon(40, '#ffffff'); scene.add(r.mesh); return r; });
  const arcs = new Map();       // ticket id -> Ribbon
  let S = null;                  // the model, for the helpers below
  const xOf = (src) => xOfSrc(S, src);

  // ---- per-frame update ----------------------------------------------------------------
  const tmp = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), col = new THREE.Color();
  const pts = Array.from({ length: TRAIL_MAX }, () => new THREE.Vector3());
  let scanY = 1;


  function update(s, dt) {
    S = s;
    const now = s.now, gain = s.intensity;
    const C = choreograph(s, now, L);   // where each bot is heading; this file only smooths and draws it

    // Bots: spring toward their target, record trail points.
    for (const name of ACTORS) {
      const bot = bots[name];
      const cb = C.bots[name]; bot.mode = cb.mode; bot.dim = cb.dim; bot.look = cb.look; bot.cue = cb.cue; bot.cycle = cb.cycle;
      tmp.set(...cb.pos);
      const omega = GAIT[cb.gait];
      if (reduced) {
        bot.pos.copy(tmp);
        bot.vel.set(0,0,0);
      } else if (dt > 0) {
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

    for (const kind of ['beat', 'cut', 'caption']) {
      const set = s.marks[kind]; if (!set) continue;

      for (const m of set.items) {
        const rt = C.revealAt(set, m);
        if (now < rt) continue;
        const age = now - rt, flash = reduced ? 0 : Math.exp(-age * 4), hue = hues[kind];
        const x0 = xOf(m.src[0]), x1 = xOf(m.src[1]);
        if (kind === 'beat') {
          const grow = reduced ? 1 : smooth(age * 2.5);
          marks.bar(x0 - 0.02, x0 + 0.02, bottom - 0.05, top + 0.32 * grow, 0.07, hue, residue * 1.3 + flash * 3);
          marks.bar(x0, x1, top + 0.03, top + 0.07, 0.06, hue, residue * 0.7 + flash);
          if (grow >= 1) beatTops.push({ x: x0, y: top + 0.32 });
        } else if (kind === 'cut') {
          marks.bar(x0 - 0.014, x0 + 0.014, bottom - 0.06, top + 0.06, 0.08, hue, residue * 1.5 + flash * 5);
        } else {
          marks.bar(x0 + 0.01, Math.max(x0 + 0.03, x1 - 0.01), bottom - 0.17, bottom - 0.1, 0.08, hue, residue * 1.1 + flash * 2.5);
        }
      }
    }

    // The story's shape: an arc through the beat posts, highest at the middle of the story.
    // Beats the cut removed collapse onto one boundary; keep one point per place.
    const tops = beatTops.sort((p, q) => p.x - q.x).filter((p, i, arr) => i === 0 || p.x - arr[i - 1].x > 0.05);
    if (tops.length > 1) {
      const curve = new THREE.CatmullRomCurve3(tops.map((p, i) => new THREE.Vector3(p.x, p.y + 0.05 + 0.12 * Math.sin(Math.PI * i / (tops.length - 1)), 0.07)));
      const n = 60; for (let i = 0; i < n; i++) curve.getPoint(i / (n - 1), pts[i]);
      beatArc.update(pts, n, camera.position, () => 0.04, () => 0.25 + 0.45 * gain);
    } else beatArc.update(pts, 0, camera.position);

    // Tickets: a band on the strip and an arc thrown from the critic to the owner.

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
      r.update(pts, n, camera.position, () => 0.045, (i, u) => alpha * (0.45 + 0.3 * gain) * (reduced ? 1 : 0.7 + 0.3 * Math.sin(u * 18 - now * 3)));
    }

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
  const halos = ACTORS.map(name => {
    const ring = new THREE.Mesh(new THREE.RingGeometry(.59,.605,40), new THREE.MeshBasicMaterial({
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
      halo.position.y += .055;
      halo.scale.setScalar(L.k);
      halo.material.opacity = receiving || follow === name ? .98 : bot.mode === 'idle' ? 0 : .55;
      const stride = reduced ? 0 : 1;      // reduced motion: no gait, so the bot glides without bounce
      poseCastBot(bot.view, { state: bot.mode, intensity: gain, time: now, lookAt: watch(bot), action: bot.cue, vx: bot.vel.x * stride, vz: bot.vel.z * stride, dim, camera, cycle: bot.cycle, still: reduced });
      // Footpath: the ground it just walked, fading over 2-4 s (0.8 s in reduced motion). Newest point first.
      const life = reduced ? 0.8 : 2 + 2 * gain;
      while (bot.hist.length && now - bot.hist[0].t > life) bot.hist.shift();
      const n = bot.hist.length + 1;
      pts[0].copy(bot.pos); for (let j = 1; j < n; j++) pts[j].copy(bot.hist[n - 1 - j].p);
      for (let j = 0; j < n; j++) pts[j].y = 0.012;
      const ages = (j) => (j === 0 ? 0 : now - bot.hist[n - 1 - j].t);
      const k = TRAIL_K[bot.mode] * (0.5 + 0.5 * gain) * dim;
      bot.trail.update(pts, n, camera.position, (j) => 0.22 * L.k * (1 - 0.6 * ages(j) / life), (j) => 0.045 * k * (1 - ages(j) / life) ** 1.6);
      lights.push({ pos: bot.lightPos.set(bot.pos.x, 0.45 * L.k, bot.pos.z), color: col.clone().copy(bot.view.hue).multiplyScalar((bot.mode === 'idle' ? 0.25 : 0.9) * (0.4 + 0.8 * gain) * dim) });
    });
    const panelLit = s.render.kind === 'final' ? s.render.progress : 0;
    lights.push({ pos: new THREE.Vector3(PANEL.x, 1.2, PANEL.z + 1), color: new THREE.Color(.04, .45, 1).multiplyScalar(0.2 + 1.2 * panelLit) });
    stage.setLights(lights);

    bloom.strength = 0.09 + 0.11 * gain;
    hemi.intensity = 0.44 + 0.18 * gain;

    // Camera: slow drift, easing toward where the work is. Never cuts. After the job it eases back to take in the front row that bows.
    const coda = reduced || s.doneAt == null ? 0 : smooth((now - s.doneAt) / 3);
    if (follow) camT.lerp(bots[follow].pos, 1 - Math.exp(-dt * 3));
    else if (auto) {
      const busy = ACTORS.filter((n) => n !== 'director' && bots[n].mode !== 'idle');
      const fx = busy.length ? busy.reduce((p, n) => p + bots[n].pos.x, 0) / busy.length : 0;
      if (reduced) camT.set(0, CAM.y, camZ(L.k));   // reduced motion: the camera stays where it is
      else camT.lerp(tmp.set(fx * 0.045, CAM.y - 0.22 * coda, camZ(L.k)), 1 - Math.exp(-dt * 0.6));
    }
    if (auto || follow) {
      const az = reduced ? 0 : Math.sin(now * 0.05) * 0.012 * (0.3 + gain);
      const r = CAM.dist * (1 - 0.018 * gain) * (1 + 0.1 * coda), el = CAM.el - 0.03 * gain;   // elevation (rad) eases lower as the job builds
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
  canvas.addEventListener('pointerleave', () => { hovered = null; });
  canvas.addEventListener('click', (ev) => { const n = pick(ev); if (n) follow = n; });
  controls.addEventListener('start', () => { auto = false; follow = null; });
  const onKey = (e) => { if (e.key === 'Escape') { follow = null; auto = true; } };
  addEventListener('keydown', onKey);

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    if (!composer) {
      const pr = renderer.getPixelRatio();
      composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: 4 }));
      bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.38, 0.6, 0.95);
      composer.addPass(new RenderPass(scene, camera));
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
    }
    composer.setSize(w, h);
    camera.aspect = w / h;
    // Leave the outer desks and the final lineup inside narrow or fixed camera views.
    camera.zoom = studioZoom(w, h, reduced);
    camera.updateProjectionMatrix();
    const px = botpx == null ? studioBotPx(h) : clampBotPx(botpx);
    L = layoutFor(layoutK(px, h));
    fitCast(ACTORS.map((n) => bots[n].view), px, h);
    if (!S) for (const name of ACTORS) bots[name].pos.set(...L.slots[name].park);
    stage.setLayout(L);
    sparks.uniforms.uScale.value = h * renderer.getPixelRatio() * 0.9;
  }

  // One frame, with the renderer's counters cleared first so info() covers the whole frame (every pass), not the last pass.
  renderer.info.autoReset = false;
  function draw() { renderer.info.reset(); composer.render(); }
  const info = () => { const { calls, triangles } = renderer.info.render; return { calls, triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }; };

  // Project labels below each desk. A note on the timeline should always remain visible.
  function tags() {
    return ACTORS.map((name) => {
      const me = bots[name].pos;
      const p = tmp.set(me.x, me.y, me.z + 1.04 * L.k).project(camera);
      const covered = ACTORS.some((n) => n !== name && bots[n].pos.z > me.z + L.foot.rz && Math.abs(bots[n].pos.x - me.x) < 2 * L.foot.rx);   // a bot standing in front hides this one's tag
      return { name, mode: bots[name].mode, x: (p.x + 1) / 2 * canvas.clientWidth, y: (1 - p.y) / 2 * canvas.clientHeight, hovered: hovered === name, followed: follow === name, covered };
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
      for (const part of [rig.housing, ...rig.feet]) walk(part, body, new Set()); walk(v.root, all, new Set());
      const r = (q) => ({ x: Math.round(q.x0), y: Math.round(q.y0), w: Math.round(q.x1 - q.x0), h: Math.round(q.y1 - q.y0) });
      return [n, { body: r(body), all: r(all), mode: bots[n].mode, pos: bots[n].pos.toArray().map((x) => +x.toFixed(2)) }];
    }));
  }

  // Retained for renderer integrations that project a label under the render strip.
  function panelAnchor() {
    const p = tmp.set(PANEL.x, PANEL.y - PANEL.h / 2 - 0.55, PANEL.z + 0.6).project(camera);
    return { x: (p.x + 1) / 2 * canvas.clientWidth, y: (1 - p.y) / 2 * canvas.clientHeight };
  }

  function releaseTargets() {
    environment.dispose();
    if (!composer) return;
    for (const pass of composer.passes) pass.dispose();
    composer.dispose();
    composer = null;
  }

  function restore() {
    releaseTargets();
    lightRoom();
    resize();
  }

  // Release everything the scene holds: the window listener, the controls, the composer and the GL context. Safe to call once.
  function dispose() {
    removeEventListener('keydown', onKey);
    controls.dispose();
    releaseTargets();
    scene.traverse((o) => { o.geometry?.dispose?.(); for (const m of [o.material].flat()) { if (!m) continue; for (const v of Object.values(m)) v?.isTexture && v.dispose(); m.dispose?.(); } });
    renderer.dispose();
    renderer.forceContextLoss();
  }

  return { update, draw, resize, restore, tags, panelAnchor, info, measure, dispose };
}
