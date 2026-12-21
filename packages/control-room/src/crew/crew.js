// The crew: six characters, one table. Each entry is the whole visual definition of a bot (body, surface,
// face, props, resting pose, and what it does when it works). `buildBot(name)` turns an entry into a
// three.js Group, and `styleBot(bot, { state, intensity, time, lookAt, action })` poses it each frame,
// the same shape as control-room/src/bots.js so the choreography can stay as it is.
//
// Coordinates inside `build` and `work`: the body's own space, +Y up, +Z the way the bot faces, y = 0 at the
// bottom of the body (the floor is at y = -lift). Screen-side arms: "L" is -x, "R" is +x.
import * as THREE from 'three';
import { buildFromDef, styleBotImpl, ACTIONS, STATE_LOOK } from './kit/bot.js';
import { teardrop, tube, slab, stitchRing } from './kit/shapes.js';
import { Ribbon } from './kit/glow.js';

export { Ribbon, ACTIONS, STATE_LOOK };

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const easeOut = (u) => 1 - (1 - u) * (1 - u);
const DOWN = V(0, -1, 0);
const _p = V(), _q = new THREE.Quaternion(), _pts = Array.from({ length: 48 }, () => V());

// Position of a mitten in the bot's root space (the space its effects live in).
function handPos(rig, key, out) {
  rig.body.updateWorldMatrix(true, true);
  return rig.root.worldToLocal(rig.hand[key].getWorldPosition(out));
}
function shoulder(rig, key) { return rig.arm[key].position; }
// Where a prop at `rest` (in the arm pivot's frame) ends up when the arm points along `dir`, in body space.
function armTip(rig, key, dir, rest, out) {
  _q.setFromUnitVectors(DOWN, _p.copy(dir).normalize());
  return out.copy(rest).applyQuaternion(_q).add(shoulder(rig, key));
}
// Draw a ribbon through `n` points; at(i, out) fills point i (0 = head).
function trail(r, c, n, at, width, alpha, keep = false, body = false) {
  for (let i = 0; i < n; i++) at(i, _pts[i]);
  r.update(_pts, n, body ? c.camB : c.cam, (i, u) => width * (keep ? 0.6 + 0.4 * Math.min(1, u * 12) : 1 - 0.75 * u), (i, u) => alpha * (keep ? Math.min(1, u * 14 + 0.25) * (1 - 0.35 * u) : (1 - u) ** 1.6));
}

// ---- shared props ------------------------------------------------------------------------------
const cardTex = new Map();
function cardTexture(hueIn) {
  const hue = new THREE.Color(hueIn).getStyle();
  if (cardTex.has(hue)) return cardTex.get(hue);
  const c = document.createElement('canvas'); c.width = 128; c.height = 80; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 128, 80); gr.addColorStop(0, '#0d1424'); gr.addColorStop(1, hue);
  g.fillStyle = gr; g.fillRect(0, 0, 128, 80);
  g.fillStyle = 'rgba(255,255,255,0.85)'; g.beginPath(); g.moveTo(52, 24); g.lineTo(52, 56); g.lineTo(80, 40); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; cardTex.set(hue, t); return t;
}
// A glowing clip card: a thumbnail in a bright frame. Size is the card width.
export function makeCard(hue, size = 0.42) {
  const g = new THREE.Group();
  const frame = new THREE.Mesh(slab(1, 0.64, 0.07, 0.04, 0.012), new THREE.MeshBasicMaterial({ color: new THREE.Color(hue).multiplyScalar(2.2), toneMapped: false }));
  const pic = new THREE.Mesh(new THREE.PlaneGeometry(0.88, 0.52), new THREE.MeshBasicMaterial({ map: cardTexture(hue), toneMapped: false }));
  pic.position.z = 0.04; g.add(frame, pic); g.scale.setScalar(size); g.userData.size = size;
  return g;
}
const flagTri = () => { const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(0.26, 0.09); s.lineTo(0, 0.18); s.closePath(); return new THREE.ShapeGeometry(s); };
// A beat flag: a pole with a bright pennant (pole material: the lineup lights it like the character; a host may pass its own).
export function makeFlag(hue, pole = new THREE.MeshStandardMaterial({ color: '#e7dcc4', roughness: 0.8 })) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.5, 6).translate(0, 0.25, 0), pole));
  const cloth = new THREE.Mesh(flagTri(), new THREE.MeshBasicMaterial({ color: new THREE.Color(hue).multiplyScalar(1.5), side: THREE.DoubleSide, toneMapped: false }));
  cloth.position.set(0, 0.3, 0); g.add(cloth); g.userData.cloth = cloth;
  return g;
}
// An offcut: a glowing scrap of film, one unit wide.
export const makeChip = (hue) => new THREE.Mesh(slab(1, 0.64, 0.08, 0.05, 0.015), new THREE.MeshBasicMaterial({ color: new THREE.Color(hue).multiplyScalar(1.3), toneMapped: false }));
// A glowing paper plane, pointing down +Z.
export function makePlane(hue) {
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.2, -0.12, 0.02, -0.12, 0, -0.03, -0.06, 0, 0, 0.2, 0.12, 0.02, -0.12, 0, -0.03, -0.06], 3)); pg.computeVertexNormals();
  return new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ color: new THREE.Color(hue).multiplyScalar(2.2), side: THREE.DoubleSide, toneMapped: false }));
}

// ---- the table ---------------------------------------------------------------------------------
export const CREW = {
  maestro: {
    name: 'maestro', label: 'Maestro', agent: 'Director', does: 'Conducts the crew and hands work along',
    hue: '#ffd9a0',
    body: { H: 1.8, R: 0.5, k: 0.5, w: [[0, 0.85], [0.25, 1], [0.6, 1], [0.85, 0.85], [1, 0.6]], sz: 0.94 },
    skin: { kind: 'fur', color: '#efdfbf', tip: '#fff5e0', root: '#b08c5a', len: 0.04, density: 90 },
    accent: { kind: 'felt', color: '#a8693f' }, boots: { kind: 'felt', color: '#6a4731' },
    limbs: { shoulderY: 0.98, armLen: 0.42 },
    face: { y: 1.3, w: 0.76, h: 0.46, eyeDx: 0.16, eyeR: 0.078, eyeY: 0, bezel: { kind: 'felt', color: '#4a382e' } },
    motion: { seed: 0.1, stepHz: 2.2 },
    pose: { idle: { L: [-0.4, -1, 0.1], R: [0.85, -0.45, 0.35] }, thinking: { L: [-0.3, -0.6, 0.7] } },
    build(k) {
      const { rig, add, hue } = k, body = rig.body;
      const dark = k.mat('clay', { color: '#2a2a35' }), glow = k.glowMat(hue, 2.4), cream = k.mat('felt', { color: '#f6ead2' });
      // headset: band over the top, glowing ear cups, a mic on a boom
      add(body, new THREE.TorusGeometry(0.56, 0.035, 10, 44, Math.PI), dark, [0, 1.28, 0]);
      for (const s of [-1, 1]) {
        add(body, new THREE.CylinderGeometry(0.15, 0.15, 0.13, 22), dark, [s * 0.56, 1.28, 0], [0, 0, Math.PI / 2]);
        add(body, new THREE.TorusGeometry(0.085, 0.016, 8, 26), glow, [s * 0.635, 1.28, 0], [0, Math.PI / 2, 0]);
      }
      add(body, tube([[0.58, 1.2, 0.05], [0.62, 1.08, 0.3], [0.46, 0.99, 0.56], [0.28, 0.95, 0.66]], 0.014), dark);
      add(body, new THREE.SphereGeometry(0.05, 14, 10), glow, [0.28, 0.95, 0.66]);
      // a quiff of fur, a bow tie, a coat-tail of fluff
      for (const [x, rx, rz, len] of [[0.03, 0.95, -0.2, 0.22], [-0.07, 0.75, 0.55, 0.15]]) {
        const tuft = k.skinMesh(teardrop(len, 0.11)); tuft.position.set(x, 1.74, 0.1); tuft.rotation.set(rx, 0, rz); body.add(tuft);
      }
      const tail = k.skinMesh(teardrop(0.45, 0.18)); tail.position.set(0, 0.32, -0.46); tail.rotation.x = -1.35; body.add(tail);
      const tie = k.mat('felt', { color: '#8e2a46' });
      for (const s of [-1, 1]) add(body, new THREE.SphereGeometry(0.1, 14, 10), tie, [s * 0.12, 0.84, rig.shape.front(0, 0.84).z + 0.1], [0, 0, 0], [1.5, 0.85, 0.55]);
      add(body, new THREE.SphereGeometry(0.045, 12, 8), k.mat('felt', { color: '#e6bf68' }), [0, 0.84, rig.shape.front(0, 0.84).z + 0.13]);
      // the baton, held in the R mitten: set so that when the arm points forward it angles up and away from the face
      const baton = new THREE.Group(); rig.hand.R.add(baton);
      const qW = new THREE.Quaternion().setFromUnitVectors(DOWN, V(0.2, 0.3, 0.9).normalize());
      const ld = V(0.35, 0.85, 0.45).normalize().applyQuaternion(qW.clone().invert());
      baton.quaternion.setFromUnitVectors(V(0, -1, 0), ld);
      add(baton, new THREE.CylinderGeometry(0.013, 0.024, 0.8, 10).translate(0, -0.4, 0), cream);
      add(baton, new THREE.SphereGeometry(0.04, 10, 8), cream, [0, 0.02, 0]);
      const tip = k.glow(hue, 0.34); tip.position.y = -0.8; baton.add(tip);
      rig.x.tip = new THREE.Object3D(); rig.x.tip.position.y = -0.8; baton.add(rig.x.tip); rig.x.tipGlow = tip;
      rig.x.rest = V(0, -(rig.L.armLen - rig.L.armR * 0.1), 0).add(ld.clone().multiplyScalar(0.8));   // the baton tip in the R arm's frame
      rig.x.trail = k.ribbon(40, hue, false, body);
      rig.x.path = new THREE.CatmullRomCurve3([V(0.75, 0.9, 0.3), V(0.55, -0.35, 0.6), V(0.0, 0.25, 0.75), V(1.0, 0.3, 0.2)], true, 'centripetal');
    },
    work({ rig, pose, a, t, I }) {   // a four-beat pattern: down, out, across, up
      const u = (t * (0.4 + 0.35 * I)) % 1;
      pose.R.lerp(rig.x.path.getPoint(u), a); pose.L.lerp(V(-0.6, 0.25 + 0.25 * Math.sin(t * 1.6), 0.5), a * 0.8);
      pose.hop += a * 0.045 * Math.abs(Math.sin(u * Math.PI * 4)); pose.roll += 0.05 * a * Math.sin(u * Math.PI * 2);
    },
    update(c) {
      const { rig, t, I, w } = c, f = 0.4 + 0.35 * I, on = w.working;
      const beat = Math.exp(-(((t * f * 4) % 1)) * 6);
      rig.x.tipGlow.scale.setScalar(0.26 + 0.22 * on + 0.35 * on * beat); rig.x.tipGlow.material.opacity = 0.5 + 0.5 * on;
      trail(rig.x.trail, c, on > 0.05 ? 34 : 0, (i, out) => armTip(rig, 'R', rig.x.path.getPoint((((t - i * 0.022) * f) % 1 + 1) % 1), rig.x.rest, out), 0.05, 0.7 * on * (0.5 + 0.5 * I), false, true);
    },
  },

  reel: {
    name: 'reel', label: 'Reel', agent: 'Archivist', does: 'Pulls clips from the footage and tosses them on',
    hue: '#3fe3b8',
    body: { H: 1.05, R: 0.6, k: 0.6, w: [[0, 0.9], [0.3, 1.02], [0.65, 1], [1, 0.8]], sx: 1.12 },
    skin: { kind: 'fur', color: '#22c9aa', tip: '#8ff7dc', root: '#0b5f52', len: 0.04, density: 90 },
    accent: { kind: 'felt', color: '#ff8a66' }, boots: { kind: 'felt', color: '#d9694a' },
    limbs: { shoulderY: 0.52, armLen: 0.4 },
    face: { y: 0.62, w: 0.8, h: 0.42, eyeDx: 0.16, eyeR: 0.082, eyeY: 0, bezel: { kind: 'felt', color: '#0f3b35' } },
    motion: { seed: 0.4, stepHz: 3 },
    pose: { idle: { L: [-0.55, -0.9, 0.12], R: [0.55, -0.9, 0.12] } },
    acts: {   // lifts a clip card up in front of its face (the card itself is the scene's)
      present({ pose, p }) {
        const e = smooth(p / 0.3) * (1 - smooth((p - 0.9) / 0.1));
        pose.L.lerp(V(-0.3, 0.1, 0.85), e); pose.R.lerp(V(0.3, 0.1, 0.85), e); pose.look.y -= 0.5 * e; pose.squash += 0.04 * e;
      },
    },
    build(k) {
      const { rig, add, hue } = k, body = rig.body;
      // the film-reel backpack: a charcoal disc with six holes and a glowing rim
      const s = new THREE.Shape(); s.absarc(0, 0, 0.72, 0, Math.PI * 2);
      const holes = [{ x: 0, y: 0, r: 0.1 }, ...Array.from({ length: 6 }, (_, i) => ({ x: Math.cos(i * Math.PI / 3) * 0.4, y: Math.sin(i * Math.PI / 3) * 0.4, r: 0.15 }))];
      for (const h of holes) { const p = new THREE.Path(); p.absarc(h.x, h.y, h.r, 0, Math.PI * 2, true); s.holes.push(p); }
      const disc = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 2, curveSegments: 40 }), k.mat('clay', { color: '#2d3b44' }));
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.735, 0.02, 8, 64), k.glowMat(hue, 1.8)); rim.position.z = 0.06;
      const spin = new THREE.Group(); spin.add(disc, rim);
      const reel = new THREE.Group(); reel.position.set(0, 0.86, -0.74); reel.rotation.set(-0.1, 0.22, 0); reel.add(spin); body.add(reel);
      rig.x.spin = spin;
      // a loop of film trailing off the reel
      const curve = new THREE.CatmullRomCurve3([V(0.7, 0.62, -0.76), V(1.0, 0.35, -0.6), V(1.18, 0.0, -0.1), V(1.1, -0.19, 0.5), V(0.7, -0.19, 0.95)]);
      const N = 40, pos = [], uv = [], idx = [], wd = 0.1;
      for (let i = 0; i <= N; i++) { const p = curve.getPoint(i / N), n = curve.getTangent(i / N); const sd = V(-n.z, 0, n.x).normalize().multiplyScalar(wd); pos.push(p.x - sd.x, p.y, p.z - sd.z, p.x + sd.x, p.y, p.z + sd.z); uv.push(0, i / N * 6, 1, i / N * 6); if (i) { const a = 2 * (i - 1); idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
      const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); fg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); fg.setIndex(idx); fg.computeVertexNormals();
      const fc = document.createElement('canvas'); fc.width = 64; fc.height = 128; const g = fc.getContext('2d');
      g.fillStyle = '#12161c'; g.fillRect(0, 0, 64, 128); g.fillStyle = '#e8e4d6'; for (let y = 6; y < 128; y += 21) for (const x of [6, 52]) g.fillRect(x, y, 6, 9);
      g.fillStyle = hue.getStyle(); g.globalAlpha = 0.85; for (let y = 6; y < 128; y += 64) g.fillRect(16, y + 4, 32, 50);
      const ft = new THREE.CanvasTexture(fc); ft.colorSpace = THREE.SRGBColorSpace; ft.wrapT = THREE.RepeatWrapping;
      body.add(new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ map: ft, roughness: 0.5, side: THREE.DoubleSide, emissive: hue, emissiveMap: ft, emissiveIntensity: 0.35 })));
      const tuft = k.skinMesh(teardrop(0.26, 0.12)); tuft.position.set(0.05, 1.0, 0.05); tuft.rotation.set(0.3, 0, -0.35); body.add(tuft);
      rig.x.cards = [makeCard(hue, 0.4)]; rig.x.cards.forEach((cd) => { cd.visible = false; rig.root.add(cd); });
      rig.x.trail = k.ribbon(30, hue); rig.x.tgt = V(2.1, 2.0, 0.5);
    },
    work({ pose, a, t }) {   // a 2.8 s cycle: pull a card, look at it, wind up, toss
      const ph = (t / 2.8) % 1;
      const reach = smooth(ph / 0.15) * (1 - smooth((ph - 0.2) / 0.1)), show = smooth((ph - 0.2) / 0.12) * (1 - smooth((ph - 0.42) / 0.1));
      const wind = smooth((ph - 0.45) / 0.15), throwK = smooth((ph - 0.62) / 0.08), rec = smooth((ph - 0.74) / 0.2);
      pose.L.lerp(V(-0.4, -0.6, 0.8), a * reach); pose.R.lerp(V(0.4, -0.6, 0.8), a * reach);
      pose.L.lerp(V(-0.3, 0.1, 0.85), a * show); pose.R.lerp(V(0.3, 0.1, 0.85), a * show);
      const toss = V(0.4, 0.85, -0.6).lerp(V(0.45, 0.6, 0.6), throwK);
      pose.R.lerp(toss, a * wind * (1 - rec)); pose.pitch += a * (-0.18 * wind + 0.35 * throwK) * (1 - rec); pose.look.y += a * show * -0.5;
      pose.squash += a * (-0.04 * reach + 0.05 * throwK * (1 - rec));
    },
    update(c) {
      const { rig, t, w, I } = c, card = rig.x.cards[0], ph = (t / 2.8) % 1, a = w.working, tgt = c.dest ?? rig.x.tgt;
      rig.x.spin.rotation.z = t * (0.4 + 1.8 * a);
      const L = handPos(rig, 'L', V()), R = handPos(rig, 'R', V());
      const held = ph < 0.46 ? L.clone().add(R).multiplyScalar(0.5).add(V(0, 0.12, 0.62)) : R.clone().add(V(0, 0.12, 0.1));
      let pos = held, scale = smooth((ph - 0.04) / 0.14), faces = 0;
      if (ph >= 0.68) {
        const u = (ph - 0.68) / 0.32, e = easeOut(u); pos = held.clone().lerp(tgt, e); pos.y += 0.5 * 4 * u * (1 - u); scale = 1 - smooth((u - 0.7) / 0.3); faces = u * 5;
        trail(rig.x.trail, c, 22, (i, out) => { const uu = Math.max(0, u - i * 0.018), ee = easeOut(uu); out.copy(held).lerp(tgt, ee); out.y += 0.5 * 4 * uu * (1 - uu); }, 0.09, 0.8 * a * (1 - smooth((u - 0.8) / 0.2)));
      } else rig.x.trail.hide();
      card.visible = a > 0.05 && ph > 0.03 && scale > 0.01;
      card.position.copy(pos); card.rotation.set(-0.1, 0.1 * Math.sin(t * 3) + faces * 0.3, 0.15 * Math.sin(t * 2)); card.scale.setScalar(card.userData.size * scale * a * (0.8 + 0.2 * I + 0.2));
    },
  },

  plot: {
    name: 'plot', label: 'Plot', agent: 'Story Editor', does: 'Plants beat flags and draws the story arc',
    hue: '#f4c25a',
    body: { H: 1.5, R: 0.66, k: 0.62, w: [[0, 0.9], [0.22, 1.1], [0.5, 0.92], [0.78, 0.68], [1, 0.5]], sz: 0.95 },
    skin: { kind: 'felt', color: '#f1ac22', grain: 0.16 },
    accent: { kind: 'felt', color: '#c4552f' }, boots: { kind: 'felt', color: '#5a3320' },
    limbs: { shoulderY: 0.76, armLen: 0.4 },
    face: { y: 0.98, w: 0.64, h: 0.36, eyeDx: 0.14, eyeR: 0.076, eyeY: 0, bezel: { kind: 'felt', color: '#8a5a14' } },
    motion: { seed: 0.7, stepHz: 2.6 },
    pose: { idle: { L: [-0.85, -0.7, -0.05], R: [0.4, -1, 0.1] }, thinking: { L: [-0.5, -0.8, 0.3] } },
    build(k) {
      const { rig, add, hue } = k, body = rig.body, shape = rig.shape;
      // the pencil antenna: the lead glows
      const pencil = new THREE.Group(); pencil.position.set(0, 1.47, 0); body.add(pencil);
      const wood = k.mat('clay', { color: '#d94a2b' }), glow = k.glowMat(hue, 2.6);
      add(pencil, new THREE.CylinderGeometry(0.05, 0.05, 0.62, 6).translate(0, 0.31, 0), wood);
      add(pencil, new THREE.CylinderGeometry(0.052, 0.052, 0.07, 10), k.mat('clay', { color: '#cfc7b8' }), [0, 0.04, 0]);
      add(pencil, new THREE.ConeGeometry(0.05, 0.2, 6).translate(0, 0.1, 0), k.mat('clay', { color: '#f1cf9c' }), [0, 0.62, 0]);
      add(pencil, new THREE.ConeGeometry(0.022, 0.07, 8).translate(0, 0.035, 0), glow, [0, 0.75, 0]);
      const tipG = k.glow(hue, 0.14); tipG.position.y = 0.79; pencil.add(tipG); rig.x.pencil = pencil; rig.x.tipGlow = tipG;
      // stitches round the belly and a patch
      body.add(stitchRing(shape, 0.5, 46, k.mat('felt', { color: '#7a4a14' })));
      // beat flags, planted dart-style in front of the feet, and the story arc drawn in the air
      rig.x.flags = Array.from({ length: 4 }, () => { const g = makeFlag(hue, k.mat('clay', { color: '#e7dcc4' })); g.visible = false; rig.root.add(g); return g; });
      rig.x.slots = [-0.9, -0.3, 0.3, 0.9].map((x) => V(x, 0, 0.82));
      rig.x.arc = k.ribbon(48, hue, false, body);
    },
    work({ rig, pose, a, t }) {   // a 6 s cycle: four flags, then the arc
      const ph = (t % 6), L = rig.L;
      for (let i = 0; i < 4; i++) {
        const t0 = i * 0.8 + 0.2, wind = smooth((ph - (t0 - 0.35)) / 0.3) * (1 - smooth((ph - (t0 + 0.12)) / 0.15)), thr = Math.exp(-((ph - (t0 + 0.04)) ** 2) / 0.012);
        const slot = rig.x.slots[i], sh = shoulder(rig, 'R');
        const dir = V(slot.x - sh.x * 1.0, -(L.lift + sh.y) * 0.8, slot.z - sh.z);
        pose.R.lerp(V(0.5, 0.85, -0.4), a * wind * (1 - thr)); pose.R.lerp(dir, a * thr);
        pose.pitch += a * 0.42 * thr; pose.squash -= a * 0.1 * thr; pose.hop += a * 0.05 * wind;
      }
      const uArc = clamp((ph - 3.5) / 1.8);
      if (uArc > 0 && uArc < 1) pose.roll += a * 0.1 * Math.sin(uArc * Math.PI * 2);
      pose.L.lerp(V(-0.85, -0.6, 0.0), a * 0.6);
    },
    update(c) {
      const { rig, t, w, I } = c, a = w.working, ph = t % 6, hue = rig.def.hue;
      // flags: thrown at t0, fly 0.3 s, wobble, shrink away as the arc ends
      const R = handPos(rig, 'R', V());
      rig.x.flags.forEach((g, i) => {
        const t0 = i * 0.8 + 0.2 + 0.04, age = ph - t0, slot = rig.x.slots[i], life = 5.4 - t0;
        g.visible = a > 0.05 && age > 0 && age < life + 0.5 && !c.world;
        if (!g.visible) return;
        const u = clamp(age / 0.3), e = easeOut(u), pos = R.clone().lerp(slot, e); pos.y += 0.35 * 4 * u * (1 - u);
        g.position.copy(pos); g.rotation.set(u < 1 ? (1 - u) * 1.3 : 0.18 * Math.exp(-(age - 0.3) * 4) * Math.sin((age - 0.3) * 22), 0, 0);
        g.scale.setScalar(a * (1 - smooth((age - life) / 0.5)) * (0.9 + 0.2 * I));
        g.userData.cloth.rotation.y = 0.35 * Math.sin(t * 3 + i);
      });
      // the arc: P(u) in body space, drawn by the pencil tip
      const uArc = clamp((ph - 3.5) / 1.8), fade = 1 - smooth((ph - 5.4) / 0.5), base = V(0, 1.47, 0);
      const P = (u, out) => out.set(-1.0 + 2.0 * u, 2.0 + 0.55 * Math.sin(Math.PI * u) ** 1.2 + 0.12 * Math.sin(u * 9), 0.85);
      const draw = a > 0.05 && ph > 3.5 && ph < 5.95;
      const aimv = (c.dest && draw ? c.dest.clone() : P(uArc, V())).sub(base).normalize();   // a host can have the pencil draw toward a point of its own
      rig.x.pencil.quaternion.setFromUnitVectors(V(0, 1, 0), draw ? aimv : V(Math.sin(t * 0.7) * 0.06, 1, Math.cos(t * 0.5) * 0.04).normalize());
      rig.x.tipGlow.scale.setScalar(0.1 + 0.08 * a * (draw ? 2.4 : 1)); rig.x.tipGlow.material.opacity = 0.5 + 0.5 * a;
      trail(rig.x.arc, c, draw && !c.world ? 44 : 0, (i, out) => P(uArc * (1 - i / 43), out), 0.06, 0.95 * a * fade, true, true);
    },
  },

  snip: {
    name: 'snip', label: 'Snip', agent: 'Cutter', does: 'Slices the strip; offcuts tumble away',
    hue: '#78c8ff',
    body: { box: [1.15, 1.0, 1.0], radius: 0.24 },
    skin: { kind: 'clay', color: '#cceaff', grain: 0.04, limbColor: '#86c4ea' },
    accent: { kind: 'clay', color: '#ff8a3d' }, boots: { kind: 'clay', color: '#2a3f73' },
    limbs: { shoulderY: 0.5, armLen: 0.4, legX: 0.3 },
    face: { y: 0.62, w: 0.66, h: 0.38, eyeDx: 0.15, eyeR: 0.078, eyeY: 0, bezel: { kind: 'clay', color: '#27406e' } },
    motion: { seed: 0.2, stepHz: 3 },
    pose: { idle: { L: [-0.5, -1, 0.3], R: [0.5, -1, 0.3] }, thinking: { L: [-0.5, -0.5, 0.6] } },
    build(k) {
      const { rig, add, hue } = k, body = rig.body, geo = rig.shape.geometry, pos = geo.attributes.position;
      // two-tone body: ice-blue above, navy below, with a lighter seam
      const col = new Float32Array(pos.count * 3), top = new THREE.Color('#86c4ea'), bot = new THREE.Color('#34508f'), seam = new THREE.Color('#e9f6ff'), c = new THREE.Color();
      for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); c.copy(bot).lerp(top, smooth((y - 0.3) / 0.03)).lerp(seam, Math.exp(-(((y - 0.325) / 0.012) ** 2)) * 0.6); col.set([c.r, c.g, c.b], i * 3); }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); rig.mats.skin.vertexColors = true;
      // scissor-handle loops for ears
      const loop = k.mat('clay', { color: '#ff8a3d' });
      for (const s of [-1, 1]) add(body, new THREE.TorusGeometry(0.15, 0.048, 12, 28), loop, [s * 0.3, 1.08, -0.02], [0.2, 0, -s * 0.75], [0.8, 1.35, 1]);
      // the light-blade, ignited from the R mitten
      const blade = new THREE.Group(); blade.rotation.x = -0.4; rig.hand.R.add(blade);
      const core = new THREE.Mesh(new THREE.BoxGeometry(0.035, 1, 0.13).translate(0, -0.5, 0), k.glowMat(hue, 2.2)); core.scale.y = 0.001; blade.add(core);
      const halo = k.glow(hue, 0.5); blade.add(halo); halo.position.y = -0.1;
      rig.x.blade = core; rig.x.bladeHalo = halo; rig.x.loops = body.children.filter((m) => m.material === loop);
      rig.x.rest = V(0, -(rig.L.armLen - rig.L.armR * 0.1), 0).add(V(0, -0.829, 0.35));   // blade tip in the arm's frame
      rig.x.cut = k.ribbon(40, '#8fd8ff', false, body); rig.x.d0 = V(0.7, 0.5, 0.35); rig.x.d1 = V(-0.35, -0.55, 0.9);
      rig.x.chips = Array.from({ length: 4 }, (_, i) => { const m = makeChip(hue); m.visible = false; m.userData.v = [[0.9, 1.5, 0.7], [-0.8, 1.7, 0.9], [0.3, 2.0, 1.2], [-0.2, 1.3, -0.4]][i]; rig.root.add(m); return m; });
    },
    work({ rig, pose, a, t }) {   // 2.4 s cycle: wind up, slash, offcuts, relax
      const ph = (t / 2.4) % 1, wind = smooth(ph / 0.28), sl = smooth((ph - 0.3) / 0.1), rec = smooth((ph - 0.5) / 0.3);
      const d = rig.x.d0.clone().lerp(rig.x.d1, sl);
      pose.R.lerp(d, a * wind * (1 - rec)); pose.L.lerp(V(-0.6, -0.35, 0.75), a * 0.7);
      pose.pitch += a * (-0.12 * wind + 0.35 * sl) * (1 - rec); pose.squash += a * (0.05 * wind - 0.09 * sl) * (1 - rec); pose.roll += a * -0.1 * sl * (1 - rec);
    },
    update(c) {
      const { rig, t, w, I } = c, a = w.working, ph = (t / 2.4) % 1;
      const on = a * (smooth(ph / 0.12) * (1 - smooth((ph - 0.78) / 0.15)));
      rig.x.blade.scale.y = Math.max(0.001, 0.9 * on); rig.x.bladeHalo.material.opacity = 0.55 * on; rig.x.bladeHalo.scale.setScalar(0.25 + 0.15 * on);
      rig.x.loops.forEach((l, i) => { l.rotation.z = (i ? 1 : -1) * (-0.5 + 0.35 * Math.exp(-((ph - 0.34) ** 2) / 0.004)); });
      // the cut line: the blade's path across the slash, fading
      const age = (ph - 0.3) / 0.45, sl = clamp((ph - 0.3) / 0.1), cut = a > 0.05 && ph > 0.3 && ph < 0.78;
      const at = (i, out) => { const uu = Math.max(0, sl - i * 0.03); return armTip(rig, 'R', rig.x.d0.clone().lerp(rig.x.d1, smooth(uu)), rig.x.rest, out); };
      trail(rig.x.cut, c, cut ? 30 : 0, at, 0.06, 1.4 * a * (1 - smooth(age)), false, true);
      // offcuts: film chips thrown from the cut, falling and bouncing
      rig.x.chips.forEach((m) => {
        const age2 = (ph - 0.38) * 2.4, v = m.userData.v; m.visible = a > 0.05 && age2 > 0 && age2 < 1.5 && !c.world;
        if (!m.visible) return;
        const g = -5.5; let y = 1.1 + v[1] * age2 + 0.5 * g * age2 * age2, bounce = 0;
        if (y < 0.05) { y = 0.05 + Math.abs(y - 0.05) * 0.3; bounce = 1; }
        m.position.set(v[0] * age2 * 0.8 + 0.1, y, v[2] * age2 * 0.8 + 0.4); m.rotation.set(age2 * 5 * v[0], age2 * 4, age2 * 6 * v[1] * 0.4);
        m.scale.setScalar(0.17 * a * (1 - smooth((age2 - 1) / 0.5)));
      });
    },
  },

  quill: {
    name: 'quill', label: 'Quill', agent: 'Captioner', does: 'Types captions that float down into place',
    hue: '#b79bff',
    body: { H: 1.12, R: 0.62, k: 0.62, w: [[0, 0.88], [0.3, 1], [0.7, 1], [1, 0.72]], sx: 1.22, sz: 0.86 },
    skin: { kind: 'fur', color: '#9c70ef', tip: '#dac9ff', root: '#3d238c', len: 0.04, density: 90 },
    accent: { kind: 'felt', color: '#ffd25e' }, boots: { kind: 'felt', color: '#463084' },
    limbs: { shoulderY: 0.54, armLen: 0.4, legX: 0.32 },
    face: { y: 0.65, w: 0.9, h: 0.42, eyeDx: 0.19, eyeR: 0.085, eyeY: 0, bezel: { kind: 'felt', color: '#2c1c68' } },
    motion: { seed: 0.9, stepHz: 2.8 },
    pose: { idle: { L: [-0.75, -0.85, 0.15], R: [0.75, -0.85, 0.15] }, thinking: { L: [-0.6, -0.6, 0.4] } },
    build(k) {
      const { rig, add, hue } = k, body = rig.body;
      // the speech-bubble tail, lower left
      const tail = add(body, teardrop(0.5, 0.24, 0.55), k.mat('felt', { color: '#a68cf7' }), [-0.5, 0.28, 0.12], [0.1, 0, 2.4], [1, 1, 0.55]);
      // a feather plume
      const fs = new THREE.Shape(), N = 14, pts = [];
      for (let i = 0; i <= N; i++) { const u = i / N, w = 0.17 * Math.sin(Math.PI * Math.pow(u, 0.75)) + (i % 2 ? 0.035 : 0) * Math.sin(Math.PI * u); pts.push([w, 0.82 * u]); }
      fs.moveTo(0, 0); pts.forEach(([w, y]) => fs.lineTo(w, y)); [...pts].reverse().forEach(([w, y]) => fs.lineTo(-w, y));
      const feather = new THREE.Group(); feather.position.set(0.3, 1.0, 0.0); feather.rotation.set(-0.15, 0, -0.5);
      const fg = new THREE.ExtrudeGeometry(fs, { depth: 0.025, bevelEnabled: false }).translate(0, 0, -0.012), fp = fg.attributes.position, fcol = new Float32Array(fp.count * 3), c0 = new THREE.Color('#fff1de'), c1 = new THREE.Color('#b79bff'), cc = new THREE.Color();
      for (let i = 0; i < fp.count; i++) { cc.copy(c0).lerp(c1, smooth((fp.getY(i) - 0.25) / 0.6)); fcol.set([cc.r, cc.g, cc.b], i * 3); }
      fg.setAttribute('color', new THREE.BufferAttribute(fcol, 3));
      const fm = k.mat('clay', { color: '#ffffff' }); fm.vertexColors = true;
      add(feather, fg, fm);
      add(feather, tube([[0, -0.05, 0.01], [0.01, 0.4, 0.015], [0, 0.82, 0.01]], 0.014), k.mat('clay', { color: '#8d6ee0' }));
      add(feather, new THREE.SphereGeometry(0.025, 8, 6), k.glowMat(hue, 2.5), [0, 0.82, 0]);
      body.add(feather); rig.x.feather = feather;
      // letters float from the mittens into two caption bars on the floor in front
      const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256; const g = cv.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, 512, 256); g.font = 'bold 96px ui-rounded, system-ui, sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const glyphs = ['A', 'g', 'e', '?', '!', 'k', 'M', 'o']; glyphs.forEach((ch, i) => g.fillText(ch, (i % 4) * 128 + 64, Math.floor(i / 4) * 128 + 68));
      const atlas = new THREE.CanvasTexture(cv); atlas.colorSpace = THREE.SRGBColorSpace;
      rig.x.letters = Array.from({ length: 8 }, (_, i) => {
        const pg = new THREE.PlaneGeometry(0.2, 0.2), uv = pg.attributes.uv; for (let j = 0; j < 4; j++) uv.setXY(j, ((i % 4) + uv.getX(j)) / 4, 1 - (Math.floor(i / 4) + 1 - uv.getY(j)) / 2);
        const m = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ map: atlas, color: new THREE.Color(hue).multiplyScalar(2.4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
        m.visible = false; rig.root.add(m); return m;
      });
      const barMat = k.glowMat(hue, 1.7);
      rig.x.bars = [[1.5, 0.12], [1.0, 0.26]].map(([w, y]) => { const m = new THREE.Mesh(slab(1, 0.08, 0.04, 0.02, 0.008), barMat.clone()); m.userData = { w, y }; m.position.set(0, y, 1.0); rig.root.add(m); return m; });
    },
    work({ pose, a, t }) {   // arms conjure letters, alternating
      const s = Math.sin(t * 5);
      pose.L.lerp(V(-0.5, 0.15 + 0.45 * Math.max(0, s), 0.7), a); pose.R.lerp(V(0.5, 0.15 + 0.45 * Math.max(0, -s), 0.7), a);
      pose.roll += 0.06 * a * Math.sin(t * 2.5); pose.hop += a * 0.03 * Math.abs(s);
    },
    update(c) {
      const { rig, t, w, I } = c, a = w.working, T = 3.2, cyc = (t / T) % 1, n = rig.x.letters.length;
      rig.x.feather.rotation.z = -0.5 + 0.06 * Math.sin(t * 1.7) + 0.08 * a * Math.sin(t * 5);
      const landed = [];
      rig.x.letters.forEach((m, i) => {
        const age = cyc * T - i * 0.3, fly = 1.1, u = age / fly, side = i % 2 ? 'R' : 'L';
        m.visible = a > 0.05 && age > 0 && u < 1.15;
        const barIx = i < 5 ? 0 : 1, bar = rig.x.bars[barIx], tx = (barIx ? -0.35 : -0.65) + ((barIx ? i - 5 : i) * (barIx ? 0.24 : 0.28)), tgt = c.dest ? c.dest.clone().add(V(tx * 0.8, 0, 0)) : V(tx, bar.userData.y + 0.02, 1.02);   // a host sends the letters to its own caption bar
        if (u >= 1) landed.push(barIx);
        if (!m.visible) return;
        const hp = handPos(rig, side, V()), uu = clamp(u), e = smooth(uu);
        m.position.copy(hp).lerp(tgt, e); m.position.y += 0.9 * Math.sin(Math.PI * Math.min(1, uu * 1.2)) * (1 - uu * 0.4);
        m.scale.setScalar((0.6 + 0.5 * Math.sin(Math.PI * uu)) * a * (u > 1 ? 1 - smooth((u - 1) / 0.15) : 1)); m.rotation.z = 0.5 * Math.sin(t * 6 + i) * (1 - uu);
        m.material.opacity = 0.35 + 0.65 * (1 - uu * uu);
      });
      const fill = [0, 0]; landed.forEach((b) => fill[b]++);
      const reset = 1 - smooth((cyc - 0.9) / 0.1);
      rig.x.bars.forEach((bm, i) => {
        const f = clamp(fill[i] / (i ? 3 : 5)) * reset * a, W = bm.userData.w;
        bm.visible = f > 0.01 && !c.world; bm.scale.set(Math.max(0.01, W * f), 1, 1); bm.position.x = -W / 2 + W * f / 2 - 0.15 + (i ? 0.2 : 0);
        bm.material.color.set(rig.def.hue).multiplyScalar(0.9 + 0.8 * I);
      });
    },
  },

  lens: {
    name: 'lens', label: 'Lens', agent: 'Critic', does: 'Scans the cut and stamps tickets',
    hue: '#ffaf87',
    body: { H: 1.2, R: 0.62, k: 0.9, w: [[0, 0.95], [0.5, 1], [1, 0.95]] },
    skin: { kind: 'vinyl', color: '#f7613e' },
    accent: { kind: 'vinyl', color: '#5a2a10' }, boots: { kind: 'vinyl', color: '#4a2410' },
    limbs: { shoulderY: 0.58, armLen: 0.4 },
    face: { y: 0.7, w: 0.8, h: 0.42, eyeDx: 0.17, eyeR: 0.082, eyeY: 0, bezel: { kind: 'vinyl', color: '#632833' } },
    motion: { seed: 0.55, stepHz: 2.4 },
    pose: { idle: { L: [-0.3, -0.35, 0.9], R: [0.5, -1, 0.15] }, thinking: { L: [-0.3, -0.35, 0.9] }, working: { L: [-0.3, -0.35, 0.9] }, blocked: { L: [-0.3, -0.5, 0.85] } },
    build(k) {
      const { rig, add, hue } = k, body = rig.body, shape = rig.shape;
      const amberDark = k.mat('vinyl', { color: '#c4650f' }), brass = new THREE.MeshStandardMaterial({ color: '#d9a441', metalness: 1, roughness: 0.28, envMapIntensity: 1.3 });
      // mould seam and a squeeze-toy nozzle on top
      const seam = add(body, new THREE.TorusGeometry(0.612, 0.013, 8, 72), amberDark, [0, 0.6, 0], [Math.PI / 2 + 0.12, 0, 0]);
      add(body, new THREE.CylinderGeometry(0.09, 0.115, 0.1, 18), amberDark, [0, 1.2, 0]); add(body, new THREE.CylinderGeometry(0.125, 0.125, 0.06, 18), amberDark, [0, 1.3, 0]);
      // the monocle over the R eye, with a chain
      const mz = shape.front(0.17, 0.7).z + 0.08, mono = new THREE.Group(); mono.position.set(0.17, 0.7, mz); body.add(mono);
      add(mono, new THREE.TorusGeometry(0.265, 0.034, 14, 48), brass);
      add(mono, new THREE.CircleGeometry(0.255, 36), new THREE.MeshPhysicalMaterial({ color: hue, transparent: true, opacity: 0.13, roughness: 0, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false, emissive: hue, emissiveIntensity: 0.2 }));
      add(body, tube([[0.28, 0.46, mz - 0.02], [0.4, 0.3, mz - 0.12], [0.5, 0.36, mz - 0.4], [0.58, 0.38, 0.1]], 0.012, 20, 6), brass);
      // the clipboard in the L mitten, face to the audience
      const cb = new THREE.Group(); cb.rotation.x = Math.PI / 2; cb.position.set(0.02, -0.1, 0.2); rig.hand.L.add(cb);
      add(cb, slab(0.46, 0.6, 0.04, 0.035, 0.01), k.mat('clay', { color: '#f1e3c6' }));
      add(cb, slab(0.2, 0.07, 0.02, 0.05, 0.005), brass, [0, 0.3, 0.02]);
      for (let i = 0; i < 3; i++) { add(cb, new THREE.BoxGeometry(0.22, 0.026, 0.01), k.mat('clay', { color: '#7a6f5a' }), [0.05, 0.14 - i * 0.13, 0.026]); add(cb, new THREE.BoxGeometry(0.05, 0.05, 0.012), k.glowMat(hue, 1.8 - i * 0.4), [-0.14, 0.14 - i * 0.13, 0.027]); }
      // the scanning beam, from the monocle along the look direction
      rig.x.mono = mono;
      const beam = new THREE.Mesh(new THREE.ConeGeometry(0.3, 1, 28, 1, true).translate(0, -0.5, 0), new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(hue) }, uK: { value: 0 } },
        vertexShader: 'varying float vY; void main(){ vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: 'uniform vec3 uColor; uniform float uK; varying float vY; void main(){ gl_FragColor = vec4(uColor, uK * (0.04 + 0.96 * vY * vY * vY)); }',
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      beam.userData.pivot = true; const bp = new THREE.Group(); bp.add(beam); mono.add(bp); rig.x.beam = beam; rig.x.beamPivot = bp;
      // a glowing paper-plane ticket
      const plane = makePlane(hue); plane.visible = false; rig.root.add(plane);
      rig.x.plane = plane; rig.x.trail = k.ribbon(26, hue); rig.x.tgt = V(2.0, 1.7, 0.2);
      rig.x.stampRing = new THREE.Mesh(new THREE.RingGeometry(0.1, 0.13, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(hue).multiplyScalar(2.2), transparent: true, side: THREE.DoubleSide, toneMapped: false, blending: THREE.AdditiveBlending, depthWrite: false })); rig.x.stampRing.visible = false; cb.add(rig.x.stampRing); rig.x.stampRing.position.z = 0.04;
    },
    work({ pose, a, t }) {   // 3 s cycle: peer and scan, stamp the clipboard, throw the ticket
      const ph = (t / 3) % 1, stamp = Math.exp(-((ph - 0.5) ** 2) / 0.004), up = smooth((ph - 0.35) / 0.12) * (1 - smooth((ph - 0.5) / 0.04)), thr = smooth((ph - 0.62) / 0.08) * (1 - smooth((ph - 0.82) / 0.15));
      pose.R.lerp(V(0.2, 0.75, 0.3), a * up); pose.R.lerp(V(-0.15, -0.2, 0.85), a * stamp);
      pose.R.lerp(V(0.5, 0.55, 0.6), a * thr);
      pose.pitch += a * (0.12 * stamp + 0.15 * thr - 0.05 * Math.sin(t * 0.9)); pose.squash -= a * 0.08 * stamp; pose.roll += a * 0.1 * Math.sin(t * 1.1);
    },
    update(c) {
      const { rig, t, w, I, aim } = c, a = w.working, ph = (t / 3) % 1;
      // beam sweeps while scanning, then rests
      const scan = a * (1 - smooth((ph - 0.35) / 0.1)) * (smooth((ph + 0.0) / 0.05)), sweep = Math.sin(t * 2.2) * 0.5;
      rig.x.beam.material.uniforms.uK.value = c.world ? 0 : scan * (0.1 + 0.1 * I); rig.x.beam.scale.set(1, 1.3, 1);
      rig.x.beamPivot.rotation.set(-(Math.PI / 2 - 0.45), 0, -0.35 + sweep * 0.7);   // points forward and down toward the floor
      // stamp flash on the clipboard
      const stamp = Math.exp(-((ph - 0.5) ** 2) / 0.003), sr = rig.x.stampRing; sr.visible = a > 0.05 && stamp > 0.05; sr.scale.setScalar(1 + (1 - stamp) * 1.4); sr.material.opacity = stamp;
      // the ticket flies off along an arc
      const u = (ph - 0.66) / 0.34, pl = rig.x.plane; pl.visible = a > 0.05 && u > 0 && u < 1 && !c.world;
      if (pl.visible) {
        const from = handPos(rig, 'R', V()).add(V(0, 0.1, 0.1)), e = easeOut(u), p = from.clone().lerp(rig.x.tgt, e); p.y += 0.7 * 4 * u * (1 - u);
        pl.position.copy(p); pl.lookAt(p.clone().add(rig.x.tgt.clone().sub(from).add(V(0, 1.4 * (1 - 2 * u), 0)))); pl.scale.setScalar((1 - smooth((u - 0.8) / 0.2)) * a);
        trail(rig.x.trail, c, 22, (i, out) => { const uu = Math.max(0, u - i * 0.02), ee = easeOut(uu); out.copy(from).lerp(rig.x.tgt, ee); out.y += 0.7 * 4 * uu * (1 - uu); }, 0.08, 0.8 * a * (1 - smooth((u - 0.8) / 0.2)));
      } else rig.x.trail.hide();
    },
  },
};

export const CREW_ORDER = ['maestro', 'reel', 'plot', 'snip', 'quill', 'lens'];

// ---- the API the Control Room will adopt ---------------------------------------------------------
export const buildBot = (name, opts) => buildFromDef(CREW[name], opts);
export const styleBot = styleBotImpl;
