import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importBundle } from '../src/import.ts';
import { fitLayer } from '../src/layers.ts';
import { testPack, realBundle, tmp } from './helpers.ts';

const open = async (o?: Parameters<typeof realBundle>[1]) => {
  const dir = tmp();
  const r = importBundle(await realBundle(dir, o), join(dir, 'project'), 'brief', testPack);
  assert.ok(r.ok, r.ok ? '' : r.errors.join('; '));
  return r.state;
};

test('the main video track becomes the first EDL, in seconds, and its assets the project assets', { timeout: 120_000 }, async () => {
  const s = await open();
  assert.deepEqual(s.assets.map((a) => [a.id, a.duration, a.hasAudio]), [['c1', 3, true], ['c2', 3, true]]);
  assert.deepEqual(s.edls.map((e) => [e.version, e.author]), [[1, 'import']]);
  assert.deepEqual(s.edls[0].clips, [{ id: 'v-c1', assetId: 'c1', srcIn: 0.2, srcOut: 2.8 }, { id: 'v-c2', assetId: 'c2', srcIn: 0.2, srcOut: 2.8 }]);
  assert.deepEqual(s.output, { width: 1080, height: 1920, frameRate: { num: 30, den: 1 } });
  assert.equal(s.origin!.timeline, 5.2);
  assert.deepEqual([s.origin!.projectId, s.origin!.revision], ['fixture-campaign', 1]);
  assert.ok(s.assets.every((a) => a.path.startsWith('/') && !a.path.includes('..')));
});

test('music passes through as a layer with its gain and fades; the clips\' own audio track is not a layer', { timeout: 120_000 }, async () => {
  const s = await open();
  assert.deepEqual(s.layers.map((l) => l.id), ['music']);
  const [m1, m2] = s.layers[0].items;
  assert.deepEqual([m1.at, m1.gainDb, m1.fadeIn, m1.fadeOut], [0, -8.5, 0.6, 0]);
  assert.deepEqual([m2.at, m2.srcOut, m2.fadeOut], [4, 1.2, 1]);
  assert.deepEqual(s.layers[0].assets.map((a) => [a.id, a.duration]), [['music', 4]]);
  assert.ok(s.origin!.unsupported.some((u) => /ducked under the voice/.test(u)), 'what the Studio could not express stays reported');
  assert.ok(s.origin!.unsupported.some((u) => /fades on cut edges \(up to 12 ms\)/.test(u)));
});

test('a track the editor cannot edit is reported, never dropped silently', { timeout: 120_000 }, async () => {
  const overlay = await open({ extra: 'overlay' });
  assert.ok(overlay.origin!.unsupported.some((u) => /video track "overlay" \(1 item\) stacks over the main picture/.test(u)));
  assert.equal(overlay.edls[0].clips.length, 2, 'the main track is still the cut');

  const converted = await open({ extra: 'converted-voice' });
  assert.ok(converted.origin!.unsupported.some((u) => /audio track "voice" is not the picture clips' own audio/.test(u)));
  assert.deepEqual(converted.layers.map((l) => l.id), ['music'], 'the converted voice is not passed through; it would drift when the picture is cut');

  const sfx = await open({ extra: 'sfx' });
  assert.deepEqual(sfx.layers.map((l) => l.id), ['music', 'sfx']);
  assert.deepEqual([sfx.layers[1].items[0].at, sfx.layers[1].items[0].gainDb], [2, -3]);
});

test('captions become each asset\'s transcript; a bundle with none leaves ASR to the Archivist', { timeout: 120_000 }, async () => {
  assert.ok((await open()).assets.every((a) => a.words!.length > 0));
  assert.ok((await open({ captions: false })).assets.every((a) => a.words === undefined));
});

test('a bundle that fails the importer is refused with the reason', { timeout: 120_000 }, async () => {
  const dir = tmp();
  const good = await realBundle(dir);
  const bad = join(dir, 'hostile');
  cpSync(good, bad, { recursive: true });
  const m = JSON.parse(readFileSync(join(bad, 'manifest.json'), 'utf8'));
  m.assets[0].path = '../../../etc/passwd';
  writeFileSync(join(bad, 'manifest.json'), JSON.stringify(m));
  const r = importBundle(bad, join(dir, 'project'), 'brief', testPack);
  assert.ok(!r.ok && r.errors.some((e) => /assets\[0\]\.path/.test(e)), r.ok ? 'imported' : r.errors.join('; '));
});

test('a layer follows a shorter cut: later items drop, the last is trimmed, the closing fade moves to the new end', () => {
  const layer = { id: 'music', assets: [], items: [
    { assetId: 'm', srcIn: 0, srcOut: 4, at: 0, gainDb: -8, fadeIn: 0.6, fadeOut: 0 },
    { assetId: 'm', srcIn: 0, srcOut: 1.2, at: 4, gainDb: -8, fadeIn: 0, fadeOut: 1 },
  ] };
  assert.deepEqual(fitLayer(layer, 5.2, 5.2), { items: layer.items });
  const short = fitLayer(layer, 3.5, 5.2);
  assert.deepEqual(short.items, [{ assetId: 'm', srcIn: 0, srcOut: 3.5, at: 0, gainDb: -8, fadeIn: 0.6, fadeOut: 1 }]);
  assert.match(short.note!, /1 item starts after the cut ends and is dropped/);
  const long = fitLayer(layer, 7, 5.2);
  assert.match(long.note!, /stops 1.80 s before the cut ends/);
  const sfx = { id: 'sfx', assets: [], items: [{ assetId: 's', srcIn: 0, srcOut: 0.5, at: 2, gainDb: -3, fadeIn: 0, fadeOut: 0 }] };
  assert.equal(fitLayer(sfx, 7, 5.2).note, undefined, 'a sound that never reached the end of the old timeline is not a bed');
  assert.deepEqual(fitLayer(sfx, 2, 5.2).items, [], 'but it still drops when the cut ends before it starts');
});
