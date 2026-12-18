import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCues, wordsInCut } from '../src/captioner.ts';
import { tighten, validate } from '../src/cutter.ts';
import { checkShape } from '../src/llm.ts';
import { postProcess } from '../src/storyEditor.ts';

test('cutter splits clips at pauses longer than maxPause and drops sliver clips', () => {
  const r = tighten([{ srcIn: 0, srcOut: 20 }], [{ start: 5, end: 6.5 }, { start: 8, end: 8.5 }, { start: 12, end: 14 }], 0.6, 20);
  assert.equal(r.clips.length, 3);          // the 0.5 s pause stays
  assert.ok(r.clips[0].srcOut > 5 && r.clips[1].srcIn < 6.5);
  assert.throws(() => validate([{ id: 'x', srcIn: 3, srcOut: 3 }], 20));
  assert.throws(() => validate([{ id: 'x', srcIn: 3, srcOut: 21 }], 20));
});

test('story editor snaps beat edges to word boundaries and clamps to the duration', () => {
  const words = [{ text: 'a', start: 1, end: 1.4, filler: false }, { text: 'b', start: 2, end: 2.5, filler: false }];
  const pe = postProcess({ hook: 'h', beats: [{ label: 'x', srcIn: 1.2, srcOut: 2.4, why: '' }, { label: 'y', srcIn: 50, srcOut: 60, why: '' }] }, words, 3);
  assert.deepEqual(pe.beats.map((b) => [b.srcIn, b.srcOut]), [[1, 2.5]]);   // second beat clamps to nothing and is dropped
});

test('captions respect maxWords, never span a cut, and cover words the model skipped', () => {
  const edl = { version: 1, author: 'cutter' as const, reason: '', clips: [{ id: 'a', srcIn: 0, srcOut: 3 }, { id: 'b', srcIn: 10, srcOut: 12 }] };
  const words = [0, 1, 2, 10, 11, 5].map((t, i) => ({ text: `w${i}`, start: t, end: t + 0.5, filler: false }));
  const cut = wordsInCut(edl, words);
  assert.equal(cut.length, 5);   // the word at 5 s is outside the cut
  const cues = buildCues(cut, [{ from: 0, to: 4, emphasis: [1] }], 2);
  assert.deepEqual(cues.map((c) => c.text), ['w0 w1', 'w2', 'w3 w4']);
  assert.deepEqual(cues[0].emphasis, ['w1']);
  assert.deepEqual(buildCues(cut, [], 4).map((c) => c.text), ['w0 w1 w2', 'w3 w4']);
});

test('LLM boundary check names the bad key', () => {
  const schema = { type: 'object', required: ['a'], properties: { a: { type: 'number' } } };
  checkShape(schema, { a: 1 });
  assert.throws(() => checkShape(schema, {}), /missing required key "a"/);
  assert.throws(() => checkShape(schema, { a: 'x' }), /result\.a.*number/);
});
