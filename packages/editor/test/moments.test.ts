import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMoments, scriptedMoments, tidy } from '../src/moments.ts';
import { joinPieces } from '../src/speech.ts';
import type { Moment } from '../src/moments.ts';
import type { LLMRequest } from '../src/types.ts';

// One ten-word sentence every five seconds.
const speech = (seconds: number) => Array.from({ length: seconds / 5 }, (_, s) => Array.from({ length: 10 }, (_, w) => ({ text: `w${s}${w === 9 ? '.' : ''}`, start: s * 5 + w * 0.4, end: s * 5 + w * 0.4 + 0.3 }))).flat();
const m = (start: number, end: number, score: number, title = `t${start}`): Moment => ({ title, hook: 'h', why: 'w', score, start, end });

test('tidy puts edges on sentence borders, drops overlaps and unusable answers, and lists the best first', () => {
  const words = speech(300);
  const out = tidy([m(11, 38, 60), m(20, 50, 90), m(101, 131, 70), m(200, Number.NaN, 99), m(210, 240, 250, ' '), m(298, 400, 99)], words);
  assert.deepEqual(out.map((x) => [x.start, +x.end.toFixed(1), x.score]), [[20, 48.9, 90], [100, 128.9, 70]], 'the weaker of two that overlap goes; the last has no room left for a clip');
  const long = tidy([m(0, 290, 80), m(150, 152, 50)], words);
  assert.ok(long.every((x) => x.end - x.start >= 15 && x.end - x.start <= 75), JSON.stringify(long));
  assert.equal(long.length, 2);
});

test('a chosen length sets what is asked for and what is kept, with room for the edit to tighten', async () => {
  const words = speech(300);
  let prompt = '';
  const out = await findMoments(words, async (req) => { prompt = req.prompt; return { moments: [m(0, 20, 90), m(50, 120, 80), m(150, 250, 70)] }; }, '', [60, 90]);
  assert.match(prompt, /Each runs 66-113 seconds/);
  assert.equal(out.length, 2, 'the one that would run into the next is dropped');
  assert.ok(out.every((x) => x.end - x.start >= 66 && x.end - x.start <= 113), JSON.stringify(out));
});

test('a long video is asked about in parts, and every part is heard', async () => {
  const asked: LLMRequest[] = [];
  const out = await findMoments(speech(2 * 3600), async (req) => {
    asked.push(req);
    const start = Number(/^\[([\d.]+)-/m.exec(req.prompt)![1]);
    return { moments: [m(start, start + 30, 50 + asked.length)] };
  }, 'money advice');
  assert.equal(asked.length, 4);
  assert.ok(asked.every((r) => r.prompt.includes('looking for: money advice')));
  assert.deepEqual(out.map((x) => x.score), [54, 53, 52, 51]);
  assert.ok(out[0].start >= 5400, 'the last half hour counts as much as the first');
});

test('silence is refused in words, a malformed answer never gets through, and the scripted model works offline', async () => {
  await assert.rejects(findMoments([], scriptedMoments, ''), /nobody speaks/);
  await assert.rejects(findMoments(speech(60), async () => ({ moments: [{ title: 'x' }] }), ''));
  assert.ok((await findMoments(speech(300), scriptedMoments, '')).length >= 3);
});

test('joinPieces puts a split word back together', () => {
  assert.deepEqual(joinPieces([{ text: ' grass', start: 0, end: 1 }, { text: '-fed', start: 1, end: 2 }, { text: ' beef', start: 2, end: 3 }]), [{ text: 'grass-fed', start: 0, end: 2 }, { text: 'beef', start: 2, end: 3 }]);
});
