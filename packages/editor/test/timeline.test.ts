import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReel } from '../src/reel.ts';
import { cutWords, mapCues, srcToTl, tlToSrc, toAss } from '../src/timeline.ts';
import type { EDL } from '../src/types.ts';

// One asset, "v". Timeline: clip a = src 2-5 (tl 0-3), clip b = src 10-12 (tl 3-5), clip c = src 20-24 (tl 5-9).
const edl: EDL = {
  version: 1, author: 'cutter', reason: '',
  clips: [{ id: 'a', assetId: 'v', srcIn: 2, srcOut: 5 }, { id: 'b', assetId: 'v', srcIn: 10, srcOut: 12 }, { id: 'c', assetId: 'v', srcIn: 20, srcOut: 24 }],
};
const reel = buildReel([{ assetId: 'v', duration: 30 }]);

test('src and tl map across a multi-clip EDL, and cut-out time maps to nothing', () => {
  assert.equal(srcToTl(edl, 'v', 2), 0);
  assert.equal(srcToTl(edl, 'v', 4), 2);
  assert.equal(srcToTl(edl, 'v', 10), 3);
  assert.equal(srcToTl(edl, 'v', 21), 6);
  assert.equal(srcToTl(edl, 'v', 24), 9);
  assert.equal(srcToTl(edl, 'v', 7), undefined);
  assert.equal(srcToTl(edl, 'v', 1), undefined);
  for (const t of [0, 2.5, 3, 4.9, 5, 8.5, 9]) assert.equal((({ assetId, t: u }) => srcToTl(edl, assetId, u))(tlToSrc(edl, t)!), t);
  assert.deepEqual(tlToSrc(edl, 3.5), { assetId: 'v', t: 10.5 });
  assert.equal(tlToSrc(edl, 9.1), undefined);
});

test('cues outside the cut are dropped and cues crossing a cut are clipped', () => {
  const cue = (srcStart: number, srcEnd: number, text: string) => ({ assetId: 'v', srcStart, srcEnd, text, emphasis: [] });
  const out = mapCues(edl, [
    cue(0, 1.5, 'before'),
    cue(2.5, 4, 'inside a'),
    cue(6, 9, 'in the gap'),
    cue(4.5, 5.2, 'tail of a'),     // 0.5s in clip a, 0.2s past the cut
    cue(11, 13, 'head of b'),       // clipped at clip b's end
    cue(21, 23, 'inside c'),
  ]);
  assert.deepEqual(out.map((q) => [q.text, q.start, q.end]), [
    ['inside a', 0.5, 2], ['tail of a', 2.5, 3], ['head of b', 4, 5], ['inside c', 6, 8],
  ]);
});

test('cut words move to tl time and ASS colours emphasis words', () => {
  const words = [{ text: 'in', start: 3, end: 3.5, filler: false }, { text: 'gap', start: 7, end: 7.5, filler: false }];
  assert.deepEqual(cutWords(edl, reel, words), [{ text: 'in', start: 1, end: 1.5 }]);
  const ass = toAss(
    [{ start: 0, end: 1.5, text: 'Make it Big.', emphasis: ['big'] }],
    { font: 'Inter', size: 60, color: '#FFFFFF', emphasisColor: '#FFCC00', maxWords: 4, position: 'bottom' },
    { width: 960, height: 540 },
  );
  assert.match(ass, /PlayResY: 540/);
  assert.match(ass, /Dialogue: 0,0:00:00.00,0:00:01.50,Default,,0,0,0,,Make it \{\\c&H00CCFF&\}Big\.\{\\c&HFFFFFF&\}/);
  assert.match(ass, /Style: Default,Inter,30,/);
});

// Two assets. Timeline: a = x 1-3 (tl 0-2), b = y 1-3 (tl 2-4), c = x 5-6 (tl 4-5). Both assets have a "1-3" in their own time.
const two: EDL = {
  version: 1, author: 'cutter', reason: '',
  clips: [{ id: 'a', assetId: 'x', srcIn: 1, srcOut: 3 }, { id: 'b', assetId: 'y', srcIn: 1, srcOut: 3 }, { id: 'c', assetId: 'x', srcIn: 5, srcOut: 6 }],
};

test('with two assets the same asset time maps to different places, and a cue follows its own asset', () => {
  assert.equal(srcToTl(two, 'x', 1.5), 0.5);
  assert.equal(srcToTl(two, 'y', 1.5), 2.5);
  assert.equal(srcToTl(two, 'x', 5.5), 4.5);
  assert.equal(srcToTl(two, 'y', 5.5), undefined, 'asset y was never cut at 5.5 s');
  assert.deepEqual(tlToSrc(two, 2.5), { assetId: 'y', t: 1.5 });
  const cue = (assetId: string, srcStart: number, srcEnd: number, text: string) => ({ assetId, srcStart, srcEnd, text, emphasis: [] });
  const out = mapCues(two, [cue('x', 1.2, 2, 'x early'), cue('y', 1.2, 2, 'y early'), cue('y', 5, 5.5, 'y late')]);
  assert.deepEqual(out.map((q) => [q.text, +q.start.toFixed(3), +q.end.toFixed(3)]), [['x early', 0.2, 1], ['y early', 2.2, 3]]);
  // Reel time: x is 0-10, y is 10-20. A word at reel 11.5 is y at 1.5 s.
  const words = [{ text: 'x1', start: 1.2, end: 1.8, filler: false }, { text: 'y1', start: 11.2, end: 11.8, filler: false }, { text: 'y9', start: 15.2, end: 15.8, filler: false }];
  assert.deepEqual(cutWords(two, buildReel([{ assetId: 'x', duration: 10 }, { assetId: 'y', duration: 10 }]), words).map((w) => [w.text, +w.start.toFixed(2)]), [['x1', 0.2], ['y1', 2.2]]);
});
