// Where things stand in the scene: the camera, the strip, the well, the preview panel and each bot's lanes and
// slots. Pure data and arithmetic (no three.js), shared by the choreography, the renderer and the tests.
//
// The pipeline is the big thing: the preview panel hangs above, the strip (the score) runs across the middle and the
// well (the source footage) stands at the left. The crew is small and works on the floor in front of the strip and
// the well, walking along the strip to its spans. A bot is sized in screen pixels (`botpx`), so the whole stage
// below is laid out in "design" units for a bot of 64 px on a 900 px tall canvas and scaled by `k` for any other size.

export const CAM = { fov: 30, dist: 30, el: 0.35, y: 3.85, z: 3.0 };   // the default camera: a 30 degree lens from 30 units back, looking at the stage's middle (y, z)
// Bigger bots stand on a deeper floor, so the camera looks a little further forward to keep them on screen.
export const camZ = (k = 1) => CAM.z + 2.4 * (k - 1);
export const STRIP = { W: 21, y: 4.25, h: 1.32 };
export const WELL = { x: -12.6, z: -0.3, y0: 0.5, y1: 6.2 };
export const PANEL = { x: 0, y: 6.95, z: -0.5, w: 21, h: .65 };

// ---- bot size, in screen pixels --------------------------------------------------------------------------------------
export const BOTPX = { def: 64, min: 32, max: 160 };      // CSS px tall: a dime to an inch and a half
export const clampBotPx = (n) => (Number.isFinite(n) && n > 0 ? Math.min(BOTPX.max, Math.max(BOTPX.min, n)) : BOTPX.def);
// Leave space for the foreground lane on compact canvases and cap the cast on large monitors.
export const studioZoom = (width, height, reduced) => Math.min(1, width / height / (reduced || width < 720 ? 1.92 : 1.78));
export const studioBotPx = (height) => Math.round(Math.min(94, Math.max(32, height / 8)));
export const REF_H = 900;                                  // the canvas height the layout below is drawn for

// How many CSS px one world unit of height spans on a canvas `cssH` tall, at `dist` from the camera (the middle of the stage).
// The camera looks down at `el`, so an upright thing is foreshortened by cos(el).
export const pxPerUnit = (cssH, dist = CAM.dist, fov = CAM.fov, el = CAM.el) => (cssH / (2 * dist * Math.tan((fov * Math.PI) / 360))) * Math.cos(el);
// The scale that makes a body `natural` units tall stand `px` CSS px tall on a canvas `cssH` tall. The only place bot size is derived.
export const botScale = (px, natural, cssH) => clampBotPx(px) / (pxPerUnit(cssH) * natural);
// How much bigger a bot stands in world units than the layout was drawn for (more at a smaller canvas or a larger botpx).
export const layoutK = (px, cssH) => (clampBotPx(px) / BOTPX.def) * (REF_H / cssH);

// ---- the layout for a bot of a given size ----------------------------------------------------------------------------
// foot: a bot's footprint on the floor, as half-width and half-depth of an ellipse. Two bots crowd each other when their
//   footprints overlap. The widest crew body is Quill at about 0.6 units at the design size.
// Slots are feet positions [x, y, z]. Six fixed desks match the homepage lineup. In the curtain-call row the
// director's slot at the left end of it, so the gaps between them are the same in both rows:
//   park: its own resting slot when idle. The director stands on its riser behind, in the gap in the middle of the row
//   lane: where it steps forward to work. x follows its span. Bots that work at the same time have different lanes,
//         a lane's depth apart, so they can pass each other on the strip without hiding each other's faces.
//   hold: where a blocked bot waits, between the first two lanes, at the gap nearest its stuck stretch (`hold.xs` are the gaps),
//         so neither the parked row behind nor the curtain call in front hides it
//   coda: its own slot after job.done, in the front lane
//   drift: how far the director may lean from its riser toward the busy bots
// well: where the archivist stands to reach into the footage. standOff: how far toward the middle of the strip the critic stands from the stretch it scans.
const ROW = ['archivist', 'storyEditor', 'cutter', 'captioner', 'critic'];
const ROW_X = [-4.2, -1.4, 1.4, 4.2, 7], DIRECTOR_CODA_X = -7;
const HOLD_XS = [-8.4, -5.6, -2.8, 0, 2.8, 5.6, 8.4];
export function layoutFor(k = 1) {
  const foot = { rx: 0.7 * k, rz: 0.48 * k }, xs = Math.max(1, Math.min(k, 1.6));   // the rows spread as the bots grow, so a bot still fits in the gaps (up to 1.6x, which keeps the rows on screen)
  const Z = { riser: 0.4 * k, park: 1.4 * k, a: 3.7 * k, b: 4.9 * k, c: 6.1 * k, hold: 4.3 * k };
  const riser = { x: -2, z: Z.riser, w: 3.1, d: 1.7, h: .35 * k };
  const park = (name) => [[-10,-6,2,6,10][ROW.indexOf(name)], 0, Z.park];
  const coda = (name) => [(name === 'director' ? DIRECTOR_CODA_X : ROW_X[ROW.indexOf(name)]) * xs, 0, Z.c];
  const slot = (name, z) => ({ lane: { z }, hold: { z: Z.hold, xs: HOLD_XS.map((x) => x * xs) }, park: park(name), coda: coda(name) });
  return {
    k, foot, riser, standOff: 1.2 * k, well: WELL.x + 1.9 * k,
    slots: {
      director:    { park: [riser.x, riser.h, riser.z], coda: coda('director'), drift: 0.4 },
      archivist:   slot('archivist', Z.a),
      storyEditor: slot('storyEditor', Z.b),
      cutter:      slot('cutter', Z.a),
      captioner:   slot('captioner', Z.b),
      critic:      slot('critic', Z.c),
    },
  };
}
export const LAYOUT = layoutFor(1);
export const SLOTS = LAYOUT.slots, FOOT = LAYOUT.foot, RISER = LAYOUT.riser;
