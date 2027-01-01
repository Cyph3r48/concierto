// The vertical reframe: finding the speaker, putting the crop on each clip, and the Critic's ticket that moves it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assetFromFile, indexAssets } from '../src/archivist.ts';
import type { Indexers } from '../src/archivist.ts';
import { cutter } from '../src/cutter.ts';
import { defaultAgents, direct } from '../src/director.ts';
import type { Deps, Registry } from '../src/director.ts';
import { detectFocus, focusOf, focusPoints, speakerPoints } from '../src/focus.ts';
import type { Face } from '../src/focus.ts';
import type { RenderTools } from '../src/render.ts';
import { setEventSink } from '../src/state.ts';
import type { FocusPoint, LLMRequest, MediaIndex, StylePack } from '../src/types.ts';
import { barClip, baseState, syntheticMedia, testPack, tmp } from './helpers.ts';

setEventSink(() => {});
const ugcVertical: StylePack = JSON.parse(readFileSync(fileURLToPath(new URL('../stylepacks/ugc-vertical.json', import.meta.url)), 'utf8'));

// The grey pictures focusPoints reads: 64x36, four a second. A "head" over columns head[0]..head[1] flashes between two greys
// from one picture to the next; every other pixel holds still, with a little noise under the motion threshold.
function pictures(seconds: number, head: [number, number], opts: { still?: number[]; lowerThird?: boolean } = {}): Uint8Array {
  const W = 64, H = 36;
  const out = new Uint8Array(seconds * 4 * W * H);
  for (let f = 0; f < seconds * 4; f++) {
    const still = opts.still?.includes(Math.floor(f / 4));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let v = 60 + ((x * 7 + y * 3 + f) % 4);                                  // noise of 3 levels
      if (x >= head[0] && x < head[1] && y > 4 && y < 26 && !still) v = f % 2 ? 90 : 170;
      if (opts.lowerThird && y >= 30 && x < 40) v = f % 2 ? 30 : 230;          // a title blinking in the bottom rows
      out[f * W * H + y * W + x] = v;
    }
  }
  return out;
}

test('focusPoints finds the columns that move, one point a second, and says nothing for a held picture', () => {
  const pts = focusPoints(pictures(6, [40, 48], { still: [2, 3], lowerThird: true }));
  assert.ok(!pts.some((p) => p.t === 3.5), 'a second with a held picture has no point');
  assert.deepEqual(pts.map((p) => p.t), [0.5, 1.5, 2.5, 4.5, 5.5], 'second 2 still has the step into the hold');
  for (const p of pts) assert.ok(Math.abs(p.x - 44 / 64) < 0.03, `x ${p.x} is in the middle of columns 40-48 (0.69), not pulled toward the blinking title at the lower left`);
  const left = focusPoints(pictures(2, [6, 14]));
  assert.ok(left.every((p) => Math.abs(p.x - 10 / 64) < 0.03), JSON.stringify(left));
});

test('detectFocus reads a real clip: a swaying bar on the right of a 1280x720 picture gives a focus on the right', { timeout: 60_000 }, async () => {
  const dir = tmp();
  const right = await detectFocus(await barClip(dir, 'right.mp4', { size: '1280x720', bar: { x: 900, w: 80, sway: true }, seconds: 3 }));
  assert.ok(right.length >= 2 && right.every((p) => Math.abs(p.x - 940 / 1280) < 0.04), JSON.stringify(right));
  const left = await detectFocus(await barClip(dir, 'left.mp4', { size: '1280x720', bar: { x: 150, w: 80, sway: true }, seconds: 3 }));
  assert.ok(left.length >= 2 && left.every((p) => Math.abs(p.x - 190 / 1280) < 0.04), JSON.stringify(left));
});

// Two people, four pictures a second: `who` says, second by second, which of them talks.
const shot = (who: string): Face[][] => [...who].flatMap((c) => Array.from({ length: 4 }, (): Face[] => [[0.25, 0.15, c === 'L' ? 8 : 1], [0.75, 0.16, c === 'R' ? 8 : 1]]));

test('speakerPoints follows the face that talks, not the widest, and a short interjection does not move it', () => {
  const xs = (who: string) => speakerPoints(shot(who)).map((p) => p.x);
  assert.deepEqual(xs('LLLL'), [0.25, 0.25, 0.25, 0.25], 'the smaller face talks');
  const turn = xs('LLLLLLRRRRRR');
  assert.deepEqual([turn[0], turn.at(-1)], [0.25, 0.75]);
  assert.equal(turn.filter((x, i) => i && x !== turn[i - 1]).length, 1, 'one change, with no flicker around it');
  const pictures = shot('LL');
  pictures.forEach((p) => p.push([0.5, 0.03, 30]));
  assert.ok(speakerPoints(pictures).every((p) => p.x === 0.25), 'a small face in the background is never the speaker');
  assert.deepEqual(speakerPoints([[], [], [], [], ...shot('L')]).map((p) => p.t), [1.5], 'a second without a face has no point');
});

test('detectFocus prefers a face to motion second by second, and uses motion alone when faces cannot be looked for', { timeout: 60_000 }, async () => {
  const clip = await barClip(tmp(), 'bar.mp4', { size: '1280x720', bar: { x: 900, w: 80, sway: true }, seconds: 3 });
  const mixed = await detectFocus(clip, async () => shot('L'));
  assert.deepEqual(mixed[0], { t: 0.5, x: 0.25, face: true });
  assert.ok(mixed.length >= 2 && mixed.slice(1).every((p) => !p.face && p.x > 0.6), JSON.stringify(mixed));
  const without = await detectFocus(clip, async () => { throw new Error('uv is not installed'); });
  assert.ok(without.length >= 2 && without.every((p) => !p.face), JSON.stringify(without));
});

test('focusOf takes the median of the seconds a clip touches, and for a still stretch the nearest second of the same scene', () => {
  const focus: FocusPoint[] = [{ t: 0.5, x: 0.6 }, { t: 1.5, x: 0.62 }, { t: 2.5, x: 0.9 }, { t: 3.5, x: 0.64 }, { t: 9.5, x: 0.61 }, { t: 14.5, x: 0.3 }];
  const media = { focus, sceneCuts: [10] };
  assert.equal(focusOf(media, 0, 4), 0.63, 'the median of four seconds, not their mean, so one stray second does not move it');
  assert.equal(focusOf(media, 1.6, 1.7), 0.62, 'a clip shorter than a second is in the second it falls in');
  assert.equal(focusOf(media, 6, 8), 0.61, 'nothing found there: the nearest second of the same scene');
  assert.equal(focusOf(media, 10.2, 11), 0.3, 'and never one from the other side of a scene cut, even when that is nearer');
  assert.equal(focusOf({ focus: [{ t: 0.5, x: 0.6 }, { t: 10.5, x: 0.3 }], sceneCuts: [10] }, 8, 9), 0.6, 'nor one from the next scene');
  assert.equal(focusOf({ focus: [{ t: 0.5, x: 0.6 }], sceneCuts: [5] }, 6, 8), undefined, 'a scene with no point leaves the crop centred');
  assert.equal(focusOf({ sceneCuts: [] }, 0, 4), undefined);
});

test('the Archivist looks for the speaker only in footage wider than the pack frame', async () => {
  const dir = tmp();
  const a = await assetFromFile('a', await barClip(dir, 'a.mp4', { size: '640x360', bar: { x: 100, w: 40 }, seconds: 2 }));
  const b = await assetFromFile('b', await barClip(dir, 'b.mp4', { size: '360x640', bar: { x: 100, w: 40 }, seconds: 2 }));
  const looked: string[] = [];
  const meta = { 'a.mp4': { duration: 2, fps: 25, width: 640, height: 360 }, 'b.mp4': { duration: 2, fps: 25, width: 360, height: 640 } };
  const tools: Indexers = {
    probe: async (p) => meta[p.split('/').pop() as keyof typeof meta], detectSilences: async () => [], detectScenes: async () => [], transcribe: async () => [],
    detectFocus: async (p) => { looked.push(p.split('/').pop()!); return [{ t: 0.5, x: 0.7 }]; },
  };
  const frame = { width: 1080, height: 1920 };
  const media = await indexAssets([a, b], tools, frame);
  assert.deepEqual(looked, ['a.mp4'], 'the portrait asset already fits and is left alone');
  assert.deepEqual(media.focus, [{ t: 0.5, x: 0.7 }], 'its points are on the reel, shifted to where asset a starts (0)');
  looked.length = 0;
  assert.equal((await indexAssets([a, b], tools)).focus, undefined, 'with no frame there is nothing to crop for');
  assert.deepEqual(looked, []);
  const second = await indexAssets([b, a], tools, frame);
  assert.deepEqual(second.focus, [{ t: 2.5, x: 0.7 }], 'asset a now starts 2 s into the reel');
});

// ---- the Cutter -----------------------------------------------------------------------------------------------------------

function cutterState(pack: StylePack, focus?: FocusPoint[]) {
  const s = baseState(tmp(), '/fake/src.mp4');
  s.stylePack = pack;
  s.media = { ...syntheticMedia(), silences: [], sceneCuts: [10], ...(focus ? { focus } : {}) };
  s.paperEdit = { hook: 'h', beats: [] };
  return s;
}
const answer = (clips: object[]) => async (req: LLMRequest) => { seen.push(req); return { reason: 'r', clips }; };
const seen: LLMRequest[] = [];
const FOCUS: FocusPoint[] = [{ t: 0.5, x: 0.6 }, { t: 1.5, x: 0.6 }, { t: 2.5, x: 0.6 }, { t: 12.5, x: 0.35 }, { t: 13.5, x: 0.35 }];

test('the Cutter puts the speaker\'s position on each clip, and a pack without a frame gets clips as before', async () => {
  const s = cutterState(ugcVertical, FOCUS);
  const { edls } = await cutter.run(s, answer([{ srcIn: 0, srcOut: 3 }, { srcIn: 12, srcOut: 14 }]), []);
  assert.deepEqual(edls!.at(-1)!.clips.map((c) => c.focusX), [0.6, 0.35]);
  const schema = seen.at(-1)!.schema as { properties: { clips: { items: { properties: object } } } };
  assert.ok('focusX' in schema.properties.clips.items.properties, 'the model may move a crop');

  const plain = cutterState(testPack, FOCUS);
  const { edls: e2 } = await cutter.run(plain, answer([{ srcIn: 0, srcOut: 3 }]), []);
  assert.deepEqual(e2!.at(-1)!.clips, [{ id: 'c1', assetId: 'a1', srcIn: 0, srcOut: 3 }], 'no focusX key at all');
  assert.ok(!('focusX' in (seen.at(-1)!.schema as typeof schema).properties.clips.items.properties));
  assert.doesNotMatch(seen.at(-1)!.prompt, /cropped/);
});

test('a framing ticket lets the Cutter move the crop; a bad value is ignored; a fix is kept by the next cut', async () => {
  const s = cutterState(ugcVertical, FOCUS);
  s.edls = [{ version: 2, author: 'cutter', reason: 'before', clips: [{ id: 'c1', assetId: 'a1', srcIn: 0, srcOut: 3, focusX: 0.6 }, { id: 'c2', assetId: 'a1', srcIn: 12, srcOut: 14, focusX: 0.35 }] }];
  const ticket = { id: 't1', agent: 'cutter' as const, tl: [0, 2] as [number, number], rubricRef: 'speaker-in-frame', note: 'His face is cut off at the right edge.', round: 0, status: 'open' as const };
  const moved = await cutter.run(s, answer([{ srcIn: 0, srcOut: 3, focusX: 0.66 }, { srcIn: 12, srcOut: 14, focusX: 1.7 }]), [ticket]);
  assert.deepEqual(moved.edls!.at(-1)!.clips.map((c) => c.focusX), [0.66, 0.35], 'the model\'s 0.66 wins; 1.7 is not a position, so the clip keeps the 0.35 it had');
  const prompt = seen.at(-1)!.prompt;
  assert.match(prompt, /speaker-in-frame.*His face is cut off at the right edge/);
  assert.match(prompt, /"focusX":0\.6[,}]/, 'the previous cut, with its crop positions, is in front of the model');
  assert.match(prompt, /about 32% of the footage's width, so moving it by a quarter of the frame's width changes focusX by about 0\.08/);

  s.edls.push(moved.edls!.at(-1)!);
  const later = await cutter.run(s, answer([{ srcIn: 0, srcOut: 3 }, { srcIn: 12, srcOut: 14 }]), []);
  assert.deepEqual(later.edls!.at(-1)!.clips.map((c) => c.focusX), [0.66, 0.35], 'a later cut that does not mention the crop keeps the fix');
});

test('a clip is cut where the speaker changes, on a word, and each side is cropped to its own speaker', async () => {
  const s = cutterState(ugcVertical, Array.from({ length: 12 }, (_, i) => ({ t: i + 0.5, x: i < 6 ? 0.25 : 0.75, face: true as const })));
  s.media!.words = [{ text: 'so', start: 5.2, end: 5.4, filler: false }, { text: 'well', start: 6.3, end: 6.6, filler: false }];
  const cut = async (clips: object[]) => (await cutter.run(s, answer(clips), [])).edls!.at(-1)!.clips.map(({ srcIn, srcOut, focusX }) => [srcIn, srcOut, focusX]);
  assert.deepEqual(await cut([{ srcIn: 0, srcOut: 12 }]), [[0, 6.3, 0.25], [6.3, 12, 0.75]]);
  s.media!.sceneCuts = [5.6];
  assert.deepEqual(await cut([{ srcIn: 0, srcOut: 12 }]), [[0, 5.6, 0.25], [5.6, 12, 0.75]], 'a camera cut wins over a word');
  assert.deepEqual(await cut([{ srcIn: 0, srcOut: 5 }]), [[0, 5, 0.25]], 'one speaker, one clip');
  assert.deepEqual(await cut([{ srcIn: 0, srcOut: 12, focusX: 0.5 }]), [[0, 12, 0.5]], 'a crop the model placed is left alone');
  s.media!.focus!.forEach((p) => delete p.face);
  assert.equal((await cut([{ srcIn: 0, srcOut: 12 }])).length, 1, 'motion alone never cuts a clip');
});

// ---- the packs ------------------------------------------------------------------------------------------------------------

test('the UGC pack names the vertical frame and gives framing to the Cutter; the cinematic pack names none', () => {
  const dir = fileURLToPath(new URL('../stylepacks/', import.meta.url));
  const cinematic: StylePack = JSON.parse(readFileSync(dir + 'cinematic-founder.json', 'utf8'));
  assert.deepEqual(ugcVertical.frame, { width: 1080, height: 1920 });
  assert.equal(cinematic.frame, undefined);
  const line = ugcVertical.rubric.find((r) => r.id === 'speaker-in-frame');
  assert.equal(line?.owner, 'cutter');
  assert.match(line!.text, /edge/, 'it tells the Critic to name the edge that cuts the speaker');
});

// ---- the loop: Critic ticket -> Cutter -> a new crop -> the ticket is fixed ------------------------------------------------------

test('the Critic\'s speaker-in-frame ticket goes to the Cutter, which moves the crop, and the next critique closes it', async () => {
  const media: MediaIndex = { ...syntheticMedia(), silences: [], focus: [{ t: 0.5, x: 0.4 }, { t: 1.5, x: 0.4 }] };
  const cuts: string[] = [];
  let critiques = 0;
  const llm = async (req: LLMRequest): Promise<unknown> => {
    const title = (req.schema as { title: string }).title;
    if (title === 'paper_edit') return { hook: 'h', beats: [{ label: 'all', srcIn: 0, srcOut: 18, why: 'x' }] };
    if (title === 'edl') { cuts.push(req.prompt); return { reason: 'cut', clips: [{ srcIn: 0, srcOut: 18, ...(cuts.length > 1 ? { focusX: 0.47 } : {}) }] }; }
    if (title === 'captions') return { cues: [{ from: 0, to: 2, emphasis: [] }] };
    critiques++;
    return { score: 60 + critiques, summary: 's', perRubric: [], tickets: critiques === 1 ? [{ rubricRef: 'speaker-in-frame', tlStart: 1, tlEnd: 2, note: 'Cut off at the left edge; move the crop left.' }] : [] };
  };
  const render: RenderTools = {
    async render(s, kind) { return { id: `r${s.renders.length + 1}`, kind, edlVersion: s.edls.at(-1)!.version, path: `/fake/${kind}.mp4` }; },
    async sampleFrames() { return []; },
    async loudness() { return { lufs: -14, truePeak: -1.5 }; },
  };
  const real = defaultAgents(render);
  const agents: Registry = { ...real, archivist: { run: async () => ({ media }) } };
  const s = baseState(tmp(), '/fake/src.mp4');
  s.stylePack = ugcVertical;
  const done = await direct(s, { llm, agents, render } satisfies Deps);

  const t = done.tickets.find((x) => x.rubricRef === 'speaker-in-frame')!;
  assert.deepEqual([t.agent, t.status], ['cutter', 'fixed']);
  assert.deepEqual(done.edls.map((e) => [e.author, e.clips.map((c) => c.focusX)]), [['cutter', [0.4]], ['cutter', [0.47]]], 'the detector\'s 0.4 first, then the Cutter\'s fix');
  assert.match(cuts[1], /Rework tickets you must address:\n- \[speaker-in-frame\]/);
});
