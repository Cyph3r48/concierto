// The engine behind buildBot / styleBot. It knows nothing about any one character: a character is a table
// entry (crew.js) and this file turns an entry into three.js objects and into motion.
//
// Rig:  root  (the caller places this; floor decals live here)
//        └ stand  (walk offset, hop, turn)       legs hang from here
//            └ body (squash / lean)               skin, face, arms, the character's own props
// Screen side naming: arm "L" is the one on the left of the screen when the bot faces the camera (-x), "R" is +x.
import * as THREE from 'three';
import { surface, furMesh } from './shade.js';
import { bodyShape, mitten, foot } from './shapes.js';
import { buildFace } from './face.js';
import { Ribbon, floorDecal, softTexture } from './glow.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const DOWN = V(0, -1, 0), STATES = ['idle', 'thinking', 'working', 'blocked'];
const ALARM = new THREE.Color('#ff4a32');

// How each state reads, on every bot alike. Numbers are blended by the state weights.
export const STATE_LOOK = {
  idle:     { bobHz: 1.3, bob: 0.018, pitch: 0, roll: 0, squash: 0, open: 1, tilt: 0, lid: 0, size: 1, glow: 0.5, lookY: 0, step: 0, tally: 0.35, pool: 0.35 },
  thinking: { bobHz: 1.0, bob: 0.014, pitch: -0.2, roll: 0.1, squash: 0.02, open: 1, tilt: -0.12, lid: 0, size: 0.95, glow: 0.9, lookY: 0.85, step: 0, tally: 0.8, pool: 0.5 },
  working:  { bobHz: 3.4, bob: 0.03, pitch: 0.1, roll: 0, squash: 0, open: 0.85, tilt: -0.55, lid: 0.12, size: 0.95, glow: 1.25, lookY: -0.25, step: 0.4, tally: 1, pool: 0.85 },
  blocked:  { bobHz: 0.6, bob: 0.01, pitch: 0.3, roll: -0.05, squash: -0.07, open: 0.9, tilt: 0.85, lid: 0.0, size: 1.08, glow: 0.7, lookY: -0.55, step: 0, tally: 1, pool: 0.3 },
};
const POSE_DEFAULT = {
  idle: { L: [-0.34, -1, 0.1], R: [0.34, -1, 0.1] },
  thinking: { L: [-0.6, -0.5, 0.6], R: 'chin' },
  working: { L: [-0.5, -0.65, 0.55], R: [0.5, -0.65, 0.55] },
  blocked: { L: [-0.2, -1, -0.12], R: [0.2, -1, -0.12] },
};

function makeSurface(s, shells) {
  const m = surface(s.kind, s);
  if (s.rim) m.userData.u.uRim.value.set(s.rim);
  return m;
}

export function buildFromDef(def, { shells = 24 } = {}) {
  const hue = new THREE.Color(def.hue);
  const shape = bodyShape(def.body);
  const L = { shoulderY: shape.H * 0.55, armLen: 0.4, armR: 0.1, mittR: 0.15, legX: 0.27, legR: 0.11, foot: [0.17, 0.12, 0.27], lift: 0.2, ...def.limbs };
  const root = new THREE.Group(); root.name = def.name;
  const stand = new THREE.Group(), body = new THREE.Group();
  body.position.y = L.lift;
  root.add(stand); stand.add(body);
  const rig = { def, root, stand, body, shape, L, hue, shells, t: undefined, w: { idle: 1, thinking: 0, working: 0, blocked: 0 }, rimMats: [], x: {}, hand: {}, arm: {} };
  root.userData.rig = rig;

  // Materials
  const skinIsFur = def.skin.kind === 'fur';
  const skin = makeSurface(def.skin);
  const accent = makeSurface(def.accent), boots = makeSurface(def.boots);
  rig.mats = { skin, accent, boots, hue };
  rig.rimMats.push(skin, accent, boots);
  const skinMesh = (geo) => skinIsFur ? furMesh(geo, skin, shells) : new THREE.Mesh(geo, skin);

  // Body and face
  body.add(skinMesh(shape.geometry));
  const bezel = makeSurface(def.face.bezel ?? def.accent); rig.rimMats.push(bezel);
  rig.face = buildFace(def.face, shape, def.hue, bezel);
  body.add(rig.face.group);
  if (skinIsFur) skin.userData.u.uFace.value.set(def.face.y, def.face.w * 0.62, def.face.h * 0.7, 0);

  // Arms: a stubby capsule from the shoulder with a mitten at the end. Screen-side L is -x.
  const armGeo = new THREE.CapsuleGeometry(L.armR, L.armLen - L.armR * 1.6, 6, 12); armGeo.translate(0, -L.armLen / 2 + L.armR * 0.3, 0);
  const mitGeo = mitten(L.mittR);
  const tint = (g) => { if (def.skin.limbColor) { const c = new THREE.Color(def.skin.limbColor), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); } return g; };
  for (const side of [-1, 1]) {
    const key = side < 0 ? 'L' : 'R', pivot = new THREE.Group();
    pivot.position.set(side * (shape.halfWidth(L.shoulderY) * 0.96), L.shoulderY, 0.03);
    pivot.add(skinMesh(tint(armGeo)));
    const hand = new THREE.Group(); hand.position.y = -L.armLen + L.armR * 0.1;
    const mit = new THREE.Mesh(mitGeo, accent); mit.scale.x = side; hand.add(mit);   // the thumb always points out
    pivot.add(hand); body.add(pivot);
    rig.arm[key] = pivot; rig.hand[key] = hand; pivot.userData.side = side;
  }
  // Legs: a short stub from the hip and a chunky foot
  const legGeo = new THREE.CapsuleGeometry(L.legR, 0.05, 5, 10); legGeo.translate(0, -0.05, 0);
  const footGeo = foot(...L.foot);
  rig.leg = {};
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group(); pivot.position.set(side * L.legX, L.lift + 0.1, 0.02);
    pivot.add(skinMesh(tint(legGeo)));
    const f = new THREE.Mesh(footGeo, boots); f.position.set(0, -(L.lift + 0.1) + L.foot[1] * 0.7, 0.07); pivot.add(f);
    stand.add(pivot); rig.leg[side < 0 ? 'L' : 'R'] = pivot;
  }

  // Floor decals: soft contact shadow and a pool of the bot's own light
  const wide = shape.halfWidth(shape.H * 0.3) * 2;
  rig.shadow = floorDecal('shadow', wide * 2.2); rig.pool = floorDecal('pool', wide * 3.6, def.hue);
  root.add(rig.shadow, rig.pool);

  // States: thinking dots and the blocked "!" bubble sit above the head
  const topY = def.topY ?? shape.H + L.lift;
  rig.dots = new THREE.Group(); rig.dots.position.set(0, topY + 0.38, 0.1);
  const dotMat = new THREE.MeshBasicMaterial({ color: hue, toneMapped: false });
  for (let i = 0; i < 3; i++) { const d = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 8), dotMat.clone()); d.position.x = (i - 1) * 0.17; rig.dots.add(d); }
  rig.alert = new THREE.Group(); rig.alert.position.set(0.1, topY + 0.55, 0.1);
  const redMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff3b2a').multiplyScalar(1.6), toneMapped: false });
  const bub = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 14), new THREE.MeshStandardMaterial({ color: '#7d1410', emissive: '#ff2a1a', emissiveIntensity: 0.55, roughness: 0.4 }));
  bub.scale.set(1, 1.15, 0.7);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.15, 10), bub.material); tail.position.set(-0.04, -0.23, 0); tail.rotation.z = Math.PI;
  const bar = new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.1, 4, 8), redMat); bar.position.set(0, 0.04, 0.14);
  const pip = new THREE.Mesh(new THREE.SphereGeometry(0.034, 10, 8), redMat); pip.position.set(0, -0.1, 0.14);
  bar.material = pip.material = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd7cf').multiplyScalar(1.4), toneMapped: false });
  rig.alert.add(bub, tail, bar, pip);
  body.add(rig.dots, rig.alert);

  // The character's own props and effects
  const k = {
    THREE, rig, shape, hue, def, shells, mats: rig.mats, skinMesh,
    add: (parent, geo, mat, pos, rot, scl) => { const m = new THREE.Mesh(geo, mat); if (pos) m.position.set(...pos); if (rot) m.rotation.set(...rot); if (scl) m.scale.set(...scl); parent.add(m); return m; },
    ribbon: (n, color, flat, parent = root) => { const r = new Ribbon(n, color ?? def.hue, { flat }); parent.add(r.mesh); (rig.ribbons ??= []).push(r); return r; },
    glow: (color, size) => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: softTexture(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })); s.scale.setScalar(size); return s; },
    mat: (kind, o) => { const m = makeSurface({ kind, ...o }); rig.rimMats.push(m); return m; },
    glowMat: (color, k = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), toneMapped: false }),
  };
  def.build(k);
  return root;
}

// ---- motion ------------------------------------------------------------------------------------
const _a = V(), _b = V(), _c = V(), _d = V(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _col = new THREE.Color(), _cam = V(0, 2, 10);

function aim(pivot, dir, twist = 0) {
  _q.setFromUnitVectors(DOWN, _a.copy(dir).normalize());
  if (twist) { _q2.setFromAxisAngle(DOWN, twist); _q.multiply(_q2); }
  pivot.quaternion.copy(_q);
}

function blink(t, seed) {
  const P = 3.6, ph = t + seed * 7, k = Math.floor(ph / P), local = ph - k * P;
  const d = local - (0.3 + hash(k + seed * 13) * (P - 0.8));
  return d < 0 || d > 0.17 ? 0 : Math.sin(Math.PI * d / 0.17);
}

// One-shot actions. Each edits `pose` by weight `a`; p runs 0..1 over the action.
const lerpTo = (v, target, a) => v.lerp(target, a);
const hump = (p, rise, fall) => smooth(p / rise) * (1 - smooth((p - (1 - fall)) / fall));
export const ACTIONS = {
  // Bow from the waist: arms swing back, eyes close into happy arches while down.
  bow(c) {
    const e = hump(c.p, 0.3, 0.3);
    c.pose.pitch += 0.95 * e; c.pose.squash -= 0.05 * e; c.pose.lookY -= 0.6 * e;
    c.pose.eye.arch = Math.max(c.pose.eye.arch, e); c.pose.eye.open = Math.max(c.pose.eye.open, 1);
    lerpTo(c.pose.L, _b.set(-0.55, -0.55, -0.75), e); lerpTo(c.pose.R, _b.set(0.55, -0.55, -0.75), e);
  },
  // Stand tall, arms out, hop: the pose after a bow (and the finale grin).
  cheer(c) {
    const e = smooth(c.p * 3) * (1 - smooth((c.p - 0.85) * 6));
    c.pose.hop += Math.abs(Math.sin(c.t * 7)) * 0.16 * e; c.pose.squash += 0.04 * e;
    c.pose.eye.arch = Math.max(c.pose.eye.arch, e); c.pose.eye.lid = 0;
    lerpTo(c.pose.L, _b.set(-0.6, 0.85, 0.25), e); lerpTo(c.pose.R, _b.set(0.6, 0.85, 0.25), e);
  },
  // Wind up with the R arm, throw along `aim`, follow through.
  toss(c) {
    const p = c.p, wind = smooth(p / 0.38), thr = smooth((p - 0.38) / 0.12), rec = smooth((p - 0.62) / 0.3);
    c.pose.pitch += (-0.2 * wind + 0.45 * thr) * (1 - rec); c.pose.squash += (-0.05 * wind + 0.07 * thr) * (1 - rec);
    _b.copy(c.aim).multiplyScalar(0.8).add(_c.set(0.1, 0.6, 0));
    _a.set(0.35, 0.75, -0.7).lerp(_b, thr);
    lerpTo(c.pose.R, _a.normalize(), (1 - rec) * smooth(p / 0.15));
    lerpTo(c.pose.L, _c.set(-0.5, -0.4, 0.6), 0.6 * (1 - rec));
    c.pose.look.x = c.look.x; c.pose.eye.tilt -= 0.25;
  },
  // Cup both mittens up and out, take the impact with a little squash, light up.
  catch(c) {
    const p = c.p, reach = smooth(p / 0.3) * (1 - smooth((p - 0.8) / 0.2)), hit = Math.exp(-((p - 0.45) ** 2) / 0.006);
    c.pose.squash -= 0.1 * hit; c.pose.hop += 0.06 * smooth((p - 0.5) / 0.15) * (1 - smooth((p - 0.7) / 0.15));
    _a.copy(c.aim).multiplyScalar(0.6).add(_c.set(0, 0.55, 0.15));
    lerpTo(c.pose.L, _b.copy(_a).add(_c.set(-0.35, 0, 0)), reach); lerpTo(c.pose.R, _b.copy(_a).add(_c.set(0.35, 0, 0)), reach);
    c.pose.eye.size += 0.18 * reach; c.pose.eye.arch = Math.max(c.pose.eye.arch, smooth((p - 0.55) / 0.15) * (1 - smooth((p - 0.9) / 0.1)) * 0.8);
  },
  // Point the R arm along `aim`.
  point(c) {
    const e = hump(c.p, 0.2, 0.25);
    lerpTo(c.pose.R, _b.copy(c.aim).add(_c.set(0, 0.12, 0)), e); c.pose.pitch += 0.08 * e;
  },
};

// styleBot(bot, { state, intensity, time, lookAt, action, walk, dim, camera, cycle, dest, world })
//   state: idle | thinking | working | blocked        intensity: 0..1, how hard the whole job is working
//   time: seconds (any monotone clock; the motion is a pure function of it)
//   lookAt: world-space Vector3 the bot looks at, or null      action: 'name' | { id, p } (p 0..1 for one-shots)
//   walk: { x, z, vx, vz } offset from where the root stands, and its velocity, for legs and waddle
// For a host that stages the bot in a larger scene (all optional; leaving them out gives the lineup's behaviour):
//   cycle: the clock the signature loop runs on, so a host can start the loop when the work starts (default: time)
//   dest: world-space Vector3 that the bot's thrown props fly to (Reel's card, Quill's letters, Plot's pencil), or null
//   world: true when the host draws the thrown props itself (Plot's flags, Snip's offcuts, Lens's ticket and beam)
export function styleBotImpl(bot, o = {}) {
  const rig = bot.userData.rig, def = rig.def, { w, L } = rig, mo = { stepHz: 2.6, seed: 0, ...def.motion };
  const t = o.time ?? 0, I = clamp(o.intensity ?? 0.5), state = STATES.includes(o.state) ? o.state : 'idle', dim = o.dim ?? 1;
  const snap = rig.t === undefined || t < rig.t - 0.5 || t - rig.t > 0.5 || o.snap;
  const dt = snap ? 0 : clamp(t - rig.t, 0, 0.1); rig.t = t;
  for (const s of STATES) { const target = s === state ? 1 : 0; w[s] = snap ? target : w[s] + (target - w[s]) * (1 - Math.exp(-7 * dt)); }

  // Action (one-shot or loop)
  const act = typeof o.action === 'string' ? { id: o.action } : o.action ?? null;
  const looped = act && act.p === undefined ? ((t * 0.5) % 1) : act?.p;
  rig.root.updateWorldMatrix(true, false);

  // Where to look, in the root's frame
  const wk = o.walk ?? { x: 0, z: 0, vx: 0, vz: 0 }, speed = Math.hypot(wk.vx, wk.vz);
  const target = o.lookAt ? rig.root.worldToLocal(_c.copy(o.lookAt)) : null;
  let yaw = 0, look = { x: 0, y: 0 };
  if (target) {
    const dx = target.x - wk.x, dz = target.z - wk.z, yawT = Math.atan2(dx, dz);
    yaw = clamp(yawT * 0.65, -0.9, 0.9);
    look.x = clamp((yawT - yaw) / 0.45, -1, 1); look.y = clamp((target.y - (L.lift + rig.shape.H * 0.7)) / Math.max(1, Math.hypot(dx, dz)) / 0.35, -1, 1);
  } else {
    look.x = 0.55 * Math.sin(t * 0.43 + mo.seed * 5) * Math.sin(t * 0.17 + mo.seed); look.y = 0.25 * Math.sin(t * 0.31 + mo.seed * 3);
  }
  if (speed > 0.05) yaw += clamp(Math.atan2(wk.vx, wk.vz) * 0.12, -0.25, 0.25) * clamp(speed / 0.3);
  const aimDir = target ? _b.set(target.x - wk.x - rig.arm.R.position.x, target.y - (L.lift + L.shoulderY), target.z - wk.z).normalize().clone() : V(0, 0.1, 1);

  // Blend the four states
  const P = { bobHz: 0, bob: 0, pitch: 0, roll: 0, squash: 0, size: 0, open: 0, tilt: 0, lid: 0, glow: 0, lookY: 0, step: 0, tally: 0, pool: 0 };
  for (const s of STATES) for (const key in P) P[key] += w[s] * STATE_LOOK[s][key];
  const pose = { L: V(), R: V(), pitch: P.pitch, roll: P.roll, squash: P.squash, hop: 0, look, lookY: P.lookY, eye: { open: P.open, tilt: P.tilt, lid: P.lid, arch: 0, size: P.size, glow: P.glow } };
  const poses = Object.fromEntries(STATES.map((s) => [s, { ...POSE_DEFAULT[s], ...def.pose?.[s] }]));
  const chinT = (side) => {   // the mitten tucks under the visor on its own side
    const f = def.face, x = side * f.w * 0.2, y = f.y - f.h * 0.78, zz = rig.shape.front(x, y).z + 0.12;
    return _a.set(x - side * (rig.shape.halfWidth(L.shoulderY) * 0.96), y - L.shoulderY, zz - 0.03).clone();
  };
  for (const key of ['L', 'R']) {
    pose[key].set(0, 0, 0);
    for (const s of STATES) { const d = poses[s][key]; pose[key].addScaledVector(d === 'chin' ? chinT(key === 'L' ? -1 : 1) : _c.set(...d), w[s]); }
  }

  // Walk cycle and waddle, then idle bob
  const ph = t * mo.stepHz * Math.PI * 2, stepAmp = Math.max(clamp(speed / 0.5), P.step * (1 - clamp(speed / 0.5) * 0.5)), sw = Math.sin(ph);
  const bob = Math.sin(t * P.bobHz * Math.PI * 2 + mo.seed) * P.bob * (0.6 + 0.8 * I) + Math.abs(sw) * 0.05 * stepAmp;
  pose.hop = Math.max(0, bob); pose.roll += sw * 0.07 * stepAmp; pose.squash += Math.sin(t * P.bobHz * Math.PI * 2 + mo.seed) * 0.012;
  rig.leg.L.rotation.x = sw * 0.85 * stepAmp; rig.leg.R.rotation.x = -sw * 0.85 * stepAmp;

  // The character's signature loop while working, then any one-shot action on top
  const cyc = o.cycle ?? t, dest = o.dest ? rig.root.worldToLocal(_d.copy(o.dest)).clone() : null;
  const c = { rig, pose, t, I, p: 0, a: 0, aim: aimDir, look, state, w, cam: o.camera ? rig.root.worldToLocal(_cam.copy(o.camera.position)).clone() : V(0, 2, 10), camB: V(0, 2, 10), dt, dest, world: !!o.world };
  def.work?.({ ...c, t: cyc, a: w.working, p: ((t * (0.7 + 0.5 * I)) % 1) });
  if (act && ACTIONS[act.id]) ACTIONS[act.id]({ ...c, p: looped });
  else if (act && def.acts?.[act.id]) def.acts[act.id]({ ...c, p: looped });
  look.y += pose.lookY * (target ? 0.4 : 1);
  pose.eye.open = clamp(pose.eye.open); look.x = clamp(look.x, -1, 1); look.y = clamp(look.y, -1, 1);

  // Apply: stand, body, arms
  rig.stand.position.set(wk.x, pose.hop, wk.z); rig.stand.rotation.y = yaw;
  const sq = pose.squash, sy = 1 + sq, sxz = 1 / Math.sqrt(Math.max(0.3, sy));
  rig.body.scale.set(sxz, sy, sxz); rig.body.rotation.set(pose.pitch, 0, pose.roll);
  aim(rig.arm.L, pose.L, pose.twL ?? 0); aim(rig.arm.R, pose.R, pose.twR ?? 0);

  // Face
  const bl = blink(t, mo.seed), e = pose.eye;
  _col.set(def.hue).lerp(ALARM, 0.65 * w.blocked).multiplyScalar(0.65 + 0.3 * e.glow * (0.55 + 0.65 * I)).multiplyScalar(dim);
  const talCol = _col.clone().multiplyScalar(0.55 + 0.45 * (w.blocked ? (0.6 + 0.4 * Math.sin(t * 6)) : 1)).multiplyScalar(0.4 + 0.6 * P.tally);
  rig.face.update(look, { open: e.open * (1 - 0.94 * bl), tilt: e.tilt, lid: e.lid, arch: e.arch, size: e.size, glow: e.glow * dim, color: _col, tally: talCol });

  // Thinking dots and blocked bubble
  rig.dots.visible = w.thinking > 0.02;
  rig.dots.children.forEach((d, i) => { const k = 0.5 + 0.5 * Math.sin(t * 5 - i * 0.9); d.scale.setScalar(w.thinking * (0.55 + 0.6 * k)); d.material.color.set(def.hue).multiplyScalar(2 * (0.4 + 0.6 * k) * dim); d.position.y = 0.05 * k; });
  rig.alert.visible = w.blocked > 0.02;
  rig.alert.scale.setScalar(smooth(w.blocked * 1.2) * (1 + 0.06 * Math.sin(t * 6))); rig.alert.position.y = rig.def.topY ? rig.def.topY + 0.55 : rig.shape.H + L.lift + 0.55 + 0.04 * Math.sin(t * 3);
  rig.alert.rotation.z = 0.12 * Math.sin(t * 4.2) * w.blocked;

  // Rim light, floor light, contact shadow
  const rimK = (0.18 + 0.28 * P.glow * (0.7 + 0.5 * I)) * dim;
  _col.set(def.hue).lerp(ALARM, 0.7 * w.blocked).multiplyScalar(rimK * (def.rim ?? 1));
  for (const m of rig.rimMats) m.userData.u?.uRim.value.copy(_col);
  for (const m of rig.rimMats) if (m.userData.u) { m.userData.u.uTime.value = t; m.userData.u.uWind.value = Math.max(0.25 * w.working + 0.1 * I, 0.04); }
  rig.pool.material.color.set(def.hue).lerp(ALARM, 0.7 * w.blocked).multiplyScalar((0.12 + 0.55 * P.pool * (0.6 + 0.6 * I)) * dim);
  rig.pool.position.set(wk.x, 0.002, wk.z);
  rig.shadow.material.opacity = 0.55 * (1 - clamp(pose.hop * 2.2)); rig.shadow.position.set(wk.x, 0.004, wk.z);
  rig.shadow.scale.setScalar(1 - clamp(pose.hop) * 0.5);

  if (o.camera) { rig.body.updateWorldMatrix(true, false); c.camB = rig.body.worldToLocal(_cam.copy(o.camera.position)).clone(); }
  def.update?.({ ...c, t: cyc, dim, act, blinkV: bl });
}
