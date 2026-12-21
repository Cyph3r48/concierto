import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitFilter, frameOf } from '../src/frame.ts';
import { outputSize } from '../src/render.ts';
import { syntheticMedia, testPack } from './helpers.ts';

const media = { ...syntheticMedia(), width: 1920, height: 1080 };
const vertical = { ...testPack, frame: { width: 1080, height: 1920 } };
const canvas = { width: 1080, height: 1920, frameRate: { num: 30, den: 1 } };

test('the frame comes from the pack when it names one, else the bundle canvas, else the first asset', () => {
  assert.deepEqual(frameOf({ stylePack: vertical, media, output: undefined }), { width: 1080, height: 1920 });
  assert.deepEqual(frameOf({ stylePack: vertical, media, output: { ...canvas, width: 1920, height: 1080 } }), { width: 1080, height: 1920 }, 'the pack wins over a landscape canvas');
  assert.deepEqual(frameOf({ stylePack: testPack, media, output: canvas }), { width: 1080, height: 1920 }, 'a pack with no frame keeps the bundle canvas');
  assert.deepEqual(frameOf({ stylePack: testPack, media, output: undefined }), { width: 1920, height: 1080 }, 'and the first asset without one');
});

test('final is the frame, and a proxy is the same shape with its short side at 540', () => {
  const sizes = (stylePack: typeof testPack, output?: typeof canvas) => (['final', 'proxy'] as const).map((k) => outputSize({ stylePack, media, output }, k));
  assert.deepEqual(sizes(vertical), [{ width: 1080, height: 1920 }, { width: 540, height: 960 }]);
  assert.deepEqual(sizes(testPack), [{ width: 1920, height: 1080 }, { width: 960, height: 540 }], 'landscape proxies are as they were');
  assert.deepEqual(sizes(testPack, canvas), [{ width: 1080, height: 1920 }, { width: 540, height: 960 }]);
});

test('without a pack frame a clip is padded as before; with one it is cropped, and focusX is kept inside 0..1', () => {
  const f = { width: 1080, height: 1920 };
  assert.match(fitFilter(f, false, 0.3), /^scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920/);
  assert.doesNotMatch(fitFilter(f, false, 0.3), /crop/);
  assert.match(fitFilter(f, true, 0.3), /^crop=.*:x='min\(max\(0\.3\*iw-ow\/2,0\),iw-ow\)'.*,scale=1080:1920,setsar=1$/);
  assert.match(fitFilter(f, true), /max\(0\.5\*iw/, 'no focus is the centre');
  assert.match(fitFilter(f, true, 7), /max\(1\*iw/);
  assert.match(fitFilter(f, true, -2), /max\(0\*iw/);
  assert.match(fitFilter(f, true, NaN), /max\(0\.5\*iw/);
});
