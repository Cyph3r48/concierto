// The cast: the one place that pairs the model's actor ids with the crew's characters, and the only module
// that talks to prototypes/crew. The scene asks for a bot by actor id and never learns a character's name.
// To recast a role, change one line of CAST.
import * as THREE from 'three';
import { CREW, buildBot, styleBot, makeFlag, makeChip, makePlane } from './crew/crew.js';
import { botScale } from './world.js';

export const CAST = {
  director: 'maestro', archivist: 'reel', storyEditor: 'plot', cutter: 'snip', captioner: 'quill', critic: 'lens',
};

// What the HUD needs to name an actor: { name, role, hue, does }.
export const castInfo = (actor) => { const c = CREW[CAST[actor]]; return { name: c.label, role: c.agent, hue: c.hue, does: c.does }; };

// `botpx` is the height of an average bot. Each character stands a little taller or shorter than that in proportion to its own
// build (its natural height over the crew's mean, to the power STATURE), so Maestro still reads as the conductor and Reel as the dumpling.
export const STATURE = 0.3;
export const standsPx = (natural, mean, botpx) => botpx * (natural / mean) ** STATURE;
// Each actor's scale for a canvas `cssH` tall, from each body's natural height ({ actor: units }). Pure; `fitCast` applies it and the tests check it.
export function castScales(naturals, botpx, cssH) {
  const hs = Object.values(naturals), mean = hs.reduce((s, h) => s + h, 0) / hs.length;
  return Object.fromEntries(Object.entries(naturals).map(([a, h]) => [a, botScale(standsPx(h, mean, botpx), h, cssH)]));
}

// One crew character. `root` stands with its feet at root.position. `fitCast` sizes it in screen pixels.
export function buildCastBot(actor, shells) {
  const root = buildBot(CAST[actor], { shells }), rig = root.userData.rig;
  rig.pool.visible = false;      // the stage lights the floor, so the character's own coloured floor pool would double it
  return { actor, root, rig, height: 0, scale: 1, natural: rig.shape.H + rig.L.lift, hue: new THREE.Color(rig.def.hue) };
}

// Size every bot so it stands about `botpx` CSS px tall (see standsPx) at the middle of the stage on a canvas `cssH` tall.
// The one place a bot's scale is set; call it on build and on every resize.
export function fitCast(bots, botpx, cssH) {
  const scales = castScales(Object.fromEntries(bots.map((b) => [b.actor, b.natural])), botpx, cssH);
  for (const b of bots) {
    b.scale = scales[b.actor];
    b.root.scale.setScalar(b.scale);
    b.height = b.natural * b.scale;
  }
}

// Pose one bot for this frame. lookAt: a world point or null. action: { id, p } or null. v: the bot's world velocity
// (x, z), which the crew turns into a gait. dim and intensity are the finale's and the job's 0..1. cycle: the clock of
// its signature loop. dest: the world point its thrown props fly to, or null. The scene draws the props that other things
// in the scene depend on (flags, offcuts, tickets, the scan beam), so the bot's own copies are switched off.
export function poseCastBot(bot, { state, intensity, time, lookAt, action, vx, vz, dim, camera, cycle, dest, still }) {
  styleBot(bot.root, { state, intensity, time, lookAt, action, dim, camera, cycle, dest, world: true, walk: { x: 0, z: 0, vx: vx / bot.scale, vz: vz / bot.scale } });
  readable(bot.rig);
  if (still) hideThrown(bot.rig.x);
}

// At 64 px a character is about a third of its lineup size, so its edge, its eyes and its state marks are lifted a little to stay readable. These run after the
// crew's own styling each frame and only scale what it just set, so the crew's numbers stay the lineup's.
const BOOST = { rim: 1.5, eye: 1.25, halo: 1.3, dots: 1.8, bubble: 1.25, thrown: 1.6 };
function readable(rig) {
  for (const m of rig.rimMats) m.userData.u?.uRim.value.multiplyScalar(BOOST.rim);
  for (const e of rig.face.eyes) { const u = e.material.uniforms; u.uColor.value.multiplyScalar(BOOST.eye); u.uGlow.value *= BOOST.halo; }
  for (const o of [rig.x.cards, rig.x.letters].flat()) if (o?.visible) o.scale.multiplyScalar(BOOST.thrown);   // Reel's cards and Quill's letters, which the crew resizes every frame
  rig.dots.scale.setScalar(BOOST.dots); rig.alert.scale.multiplyScalar(BOOST.bubble);   // the thinking dots and the blocked bubble are the state at a glance
}

// Reduced motion: nothing flies, so the props a character throws stay hidden (the marks they make still appear in place).
const THROWN = ['cards', 'letters', 'chips', 'flags', 'plane'];
function hideThrown(x) {
  for (const k of THROWN) for (const o of [x[k]].flat()) if (o) o.visible = false;
  x.trail?.hide();
}

// A prop in an actor's colour, for the scene to place in world space: a beat flag, an offcut or a paper ticket.
const PROPS = { flag: makeFlag, chip: makeChip, plane: makePlane };
export const castProp = (kind, actor) => PROPS[kind](CREW[CAST[actor]].hue);

// Props a character carries that other things in the scene need to start from, in world space.
const ANCHORS = { tip: (rig) => rig.x.tip, lens: (rig) => rig.x.mono };
export function anchorOf(bot, name, out) {
  const o = ANCHORS[name]?.(bot.rig);
  if (!o) return out.set(bot.root.position.x, bot.root.position.y + bot.height * 0.8, bot.root.position.z);
  bot.root.updateWorldMatrix(true, true);
  return o.getWorldPosition(out);
}
