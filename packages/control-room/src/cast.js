// The cast: the one place that pairs the model's actor ids with the crew's characters, and the only module
// that talks to prototypes/crew. The scene asks for a bot by actor id and never learns a character's name.
// To recast a role, change one line of CAST.
import * as THREE from 'three';
import { portraitRig, posePortrait } from './crew/portrait.js';
import { cast } from './identity.ts';
import { CREW } from './crew/crew.js';
import { botScale } from './world.js';

export const CAST = {
  director: 'maestro', archivist: 'reel', storyEditor: 'plot', cutter: 'snip', captioner: 'quill', critic: 'lens',
};

// What the HUD needs to name an actor: { name, role, hue, does }.
export const castInfo = (actor) => { const c = CREW[CAST[actor]]; return { name: c.label, role: c.agent, hue: cast[actor][1], does: c.does }; };

// `botpx` is the height of an average bot. Each character stands a little taller or shorter than that in proportion to its own
// build (its natural height over the crew's mean, to the power STATURE), so Maestro still reads as the conductor with a larger headset.
export const STATURE = 0.3;
export const standsPx = (natural, mean, botpx) => botpx * (natural / mean) ** STATURE;
// Each actor's scale for a canvas `cssH` tall, from each body's natural height ({ actor: units }). Pure; `fitCast` applies it and the tests check it.
export function castScales(naturals, botpx, cssH) {
  const hs = Object.values(naturals), mean = hs.reduce((s, h) => s + h, 0) / hs.length;
  return Object.fromEntries(Object.entries(naturals).map(([a, h]) => [a, botScale(standsPx(h, mean, botpx), h, cssH)]));
}

// One crew character. `root` stands with its feet at root.position. `fitCast` sizes it in screen pixels.
export function buildCastBot(actor) {
  const rig = portraitRig(actor);
  const natural = 1.2;
  const size = actor === 'director' ? 1.14 : 1;
  rig.body.scale.setScalar(size);
  return { actor, root: rig.root, rig, height: 0, scale: 1, natural: natural * size, hue: new THREE.Color(cast[actor][1]) };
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

export const poseCastBot = posePortrait;

// Props a character carries that other things in the scene need to start from, in world space.
export function anchorOf(bot, name, out) {
  return bot.rig.anchors[name].getWorldPosition(out);
}
