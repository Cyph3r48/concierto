import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutWords, mapCues, srcToTl, tlToSrc, toAss } from '../src/timeline.ts';
import type { EDL } from '../src/types.ts';

// Timeline: clip a = src 2-5 (tl 0-3), clip b = src 10-12 (tl 3-5), clip c = src 20-24 (tl 5-9).
const edl: EDL = {
  version: 1, author: 'cutter', reason: '',
  clips: [{ id: 'a', srcIn: 2, srcOut: 5 }, { id: 'b', srcIn: 10, srcOut: 12 }, { id: 'c', srcIn: 20, srcOut: 24 }],
};

test('src and tl map across a multi-clip EDL, and cut-out time maps to nothing', () => {
  assert.equal(srcToTl(edl, 2), 0);
  assert.equal(srcToTl(edl, 4), 2);
  assert.equal(srcToTl(edl, 10), 3);
  assert.equal(srcToTl(edl, 21), 6);
  assert.equal(srcToTl(edl, 24), 9);
  assert.equal(srcToTl(edl, 7), undefined);
  assert.equal(srcToTl(edl, 1), undefined);
  for (const t of [0, 2.5, 3, 4.9, 5, 8.5, 9]) assert.equal(srcToTl(edl, tlToSrc(edl, t)!), t);
  assert.equal(tlToSrc(edl, 3.5), 10.5);
  assert.equal(tlToSrc(edl, 9.1), undefined);
});

test('cues outside the cut are dropped and cues crossing a cut are clipped', () => {
  const cue = (srcStart: number, srcEnd: number, text: string) => ({ srcStart, srcEnd, text, emphasis: [] });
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
  assert.deepEqual(cutWords(edl, words), [{ text: 'in', start: 1, end: 1.5 }]);
  const ass = toAss(
    [{ start: 0, end: 1.5, text: 'Make it Big.', emphasis: ['big'] }],
    { font: 'Inter', size: 60, color: '#FFFFFF', emphasisColor: '#FFCC00', maxWords: 4, position: 'bottom' },
    { width: 960, height: 540 },
  );
  assert.match(ass, /PlayResY: 540/);
  assert.match(ass, /Dialogue: 0,0:00:00.00,0:00:01.50,Default,,0,0,0,,Make it \{\\c&H00CCFF&\}Big\.\{\\c&HFFFFFF&\}/);
  assert.match(ass, /Style: Default,Inter,30,/);
});
