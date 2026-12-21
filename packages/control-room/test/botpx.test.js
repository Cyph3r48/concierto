// The bot size is derived from the camera and the canvas, not set in world units: check the derivation against a real three.js camera.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CAM, camZ, BOTPX, clampBotPx, layoutFor, layoutK } from '../src/world.js';
import { CAST, castScales } from '../src/cast.js';
import { CREW } from '../src/crew/crew.js';

const naturals = Object.fromEntries(Object.entries(CAST).map(([actor, name]) => [actor, (CREW[name].body.box ? CREW[name].body.box[1] : CREW[name].body.H) + (CREW[name].limbs?.lift ?? 0.2)]));

// The default camera looking at the middle of the stage, on a canvas `h` tall (16:9), for a bot of `px` (the floor is deeper for bigger bots, and the camera follows).
function camera(h, px = BOTPX.def) {
  const z = camZ(layoutK(px, h)), c = new THREE.PerspectiveCamera(CAM.fov, 16 / 9, 0.1, 200), target = new THREE.Vector3(0, CAM.y, z);
  c.position.set(0, CAM.y + Math.sin(CAM.el) * CAM.dist, z + Math.cos(CAM.el) * CAM.dist); c.lookAt(target); c.updateMatrixWorld(); c.updateProjectionMatrix();
  return { c, h };
}
// How tall a bot of `height` world units stands on the canvas, in CSS px, with its feet at (x, y, z).
const screenH = ({ c, h }, x, y, z, height) => {
  const foot = new THREE.Vector3(x, y, z).project(c), head = new THREE.Vector3(x, y + height, z).project(c);
  return ((head.y - foot.y) / 2) * h;
};
// Every bot everywhere it stands: the director on its riser, the others in the parked row and their lanes, across the width of the strip.
const stand = (cam, px) => {
  const L = layoutFor(layoutK(px, cam.h)), scale = castScales(naturals, px, cam.h), out = [];
  for (const [actor, nat] of Object.entries(naturals)) {
    const S = L.slots[actor], spots = actor === 'director' ? [[S.park[2], S.park[1]]] : [[S.park[2], 0], [S.lane.z, 0], [S.coda[2], 0]];
    for (const [z, y] of spots) for (const x of [-9, 0, 9]) out.push({ actor, z, x, px: screenH(cam, x, y, z, nat * scale[actor]) });
  }
  return out;
};

test('botpx is clamped to 32..160 and falls back to 64', () => {
  assert.deepEqual([clampBotPx(10), clampBotPx(500), clampBotPx(80), clampBotPx(NaN), clampBotPx(0)], [BOTPX.min, BOTPX.max, 80, BOTPX.def, BOTPX.def]);
});

test('a bot stands about botpx tall on the canvas, at every depth of the stage, at 1600x900 and 1280x720', () => {
  // Larger bots need a deeper floor, which spreads their sizes more (about -17% to +23% at 160 px), so the band is checked up to 96 px.
  for (const [h, sizes] of [[900, [BOTPX.min, 48, BOTPX.def, 96]], [720, [BOTPX.min, 48, BOTPX.def, 96]]]) {
    for (const px of sizes) for (const s of stand(camera(h, px), px)) {
      assert.ok(Math.abs(s.px / px - 1) <= 0.2, `${s.actor} at z=${s.z} x=${s.x} is ${s.px.toFixed(1)} px for botpx ${px} on ${h}`);
    }
  }
});

test('a larger botpx makes every bot larger in world units and on screen, and a taller canvas makes it smaller in world units', () => {
  for (const h of [900, 720]) {
    let prev = null;
    for (const px of [32, 48, 64, 96, 128, 160]) {
      const scale = castScales(naturals, px, h), shown = stand(camera(h, px), px).map((s) => s.px);
      if (prev) { for (const a in scale) assert.ok(scale[a] > prev.scale[a], `${a} scale at ${px}`); shown.forEach((p, i) => assert.ok(p > prev.shown[i], `screen px at ${px}`)); }
      prev = { scale, shown };
    }
  }
  const small = castScales(naturals, 64, 720), tall = castScales(naturals, 64, 900);
  for (const a in small) assert.ok(small[a] > tall[a], `${a}: the same 64 px is more world units on a shorter canvas`);
});

// Nobody stays hidden: across the whole job no bot has its face (the middle of its body) more than a quarter covered by a bot standing in front of it
// (the body plus a hat or a feather, so 15% taller) for more than 2.5 s at a time. The director on its riser counts too. A bot walking past another is fine.
import { readFileSync } from 'node:fs';
import { createState, reduce, tick, ACTORS } from '../src/model.js';
import { choreograph } from '../src/choreo.js';

test('across the whole job no bot has its face hidden behind another for long, at 64 px and 96 px', () => {
  const events = readFileSync(new URL('./job.ndjson', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), t0 = Date.parse(events[0].t);
  const halfW = (b) => (b.box ? b.box[0] / 2 : b.R * (b.sx ?? 1));
  const sizes = [64, 96].map((px) => ({ px, cam: camera(900, px), L: layoutFor(layoutK(px, 900)), scale: castScales(naturals, px, 900) }));
  // The bot's body as a screen rectangle, and the band of it a face sits in.
  const rect = (actor, p, scale, cam) => {
    const w = halfW(CREW[CAST[actor]].body) * scale[actor], foot = new THREE.Vector3(p[0], p[1], p[2]).project(cam.c), head = new THREE.Vector3(p[0], p[1] + naturals[actor] * scale[actor], p[2]).project(cam.c);
    const r = Math.abs(new THREE.Vector3(p[0] + w, p[1], p[2]).project(cam.c).x - foot.x) * 800, x = foot.x * 800, y0 = foot.y * 450, H = (head.y - foot.y) * 450;
    return { body: { x0: x - r, x1: x + r, y0, y1: y0 + 1.15 * H }, face: { x0: x - 0.35 * r, x1: x + 0.35 * r, y0: y0 + 0.45 * H, y1: y0 + 0.8 * H } };
  };
  const overlap = (A, B) => (Math.max(0, Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0)) * Math.max(0, Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0))) / ((A.x1 - A.x0) * (A.y1 - A.y0));
  const bad = [], since = new Map();   // since: the time each hidden pair was first seen hidden
  const s = createState(); let i = 0, next = 0;
  for (let c = 0; c <= 80; c += 1 / 60) {
    while (i < events.length && (Date.parse(events[i].t) - t0) / 1000 <= c) reduce(s, events[i++]);
    tick(s, 1 / 60);
    if (c < next) continue;
    next += 0.5;
    for (const { px, L, scale, cam } of sizes) {
      const C = choreograph(s, s.now, L), R = Object.fromEntries(ACTORS.map((a) => [a, rect(a, C.bots[a].pos, scale, cam)]));
      for (const a of ACTORS) for (const b of ACTORS) {
        if (a === b) continue;
        const key = `${a}/${b}/${px}`, hidden = C.bots[b].pos[2] > C.bots[a].pos[2] && overlap(R[a].face, R[b].body) > 0.25;   // b stands in front of a
        if (!hidden) since.delete(key);
        else if (!since.has(key)) since.set(key, c);
        else if (c - since.get(key) > 2.5) bad.push(`${c.toFixed(1)}s ${a} (${C.bots[a].gait} ${C.bots[a].mode}) hidden behind ${b} (${C.bots[b].gait} ${C.bots[b].mode}) since ${since.get(key).toFixed(1)}s at ${px} px`);
      }
    }
  }
  assert.deepEqual(bad, [], 'faces hidden');
});

test('the studio cast grows with the canvas while keeping the curtain call on screen', async () => {
  const { studioBotPx } = await import('../src/world.js');
  assert.deepEqual([260, 480, 720, 1080].map(studioBotPx), [33,60,90,94]);
  for (const h of [260,480,720,1080]) {
    const px = studioBotPx(h), { c } = camera(h, px);
    const stage = layoutFor(layoutK(px,h));
    for (const slot of Object.values(stage.slots)) {
      const foot = new THREE.Vector3(...slot.coda).project(c);
      assert.ok(Math.abs(foot.x) < 1 && Math.abs(foot.y) < 1);
    }
  }
});
