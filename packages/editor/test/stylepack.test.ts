import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/proc.ts';
import { toAss } from '../src/timeline.ts';
import type { StylePack } from '../src/types.ts';
import { tmp } from './helpers.ts';

const dir = fileURLToPath(new URL('../stylepacks/', import.meta.url));
const pack = (name: string): StylePack => JSON.parse(readFileSync(dir + name, 'utf8'));
const OWNERS = ['storyEditor', 'cutter', 'captioner'];

test('every style pack has unique rubric ids with a real owner, and a loudness target', () => {
  for (const f of readdirSync(dir)) {
    const p = pack(f);
    assert.equal(new Set(p.rubric.map((r) => r.id)).size, p.rubric.length, `${f} repeats a rubric id`);
    assert.ok(p.rubric.every((r) => OWNERS.includes(r.owner)), `${f} has a rubric line with an unknown owner`);
    assert.ok(Number.isFinite(p.audio.lufs));
  }
});

test('the UGC vertical pack targets -14 LUFS and keeps captions inside the phone safe area the Studio shows', () => {
  const p = pack('ugc-vertical.json');
  assert.equal(p.audio.lufs, -14);
  // The Studio's preview draws these zones (PhoneFrame.tsx): top 131, bottom 367 of 1920 lines, right 140 of 1080 columns.
  const studio = readFileSync(fileURLToPath(new URL('../../../apps/studio/src/components/PhoneFrame.tsx', import.meta.url)), 'utf8');
  const [top, bottom, right] = /SAFE_ZONES = \{ top: (\d+) \/ 1920, bottom: (\d+) \/ 1920, right: (\d+) \/ 1080/.exec(studio)!.slice(1).map(Number);
  const area = p.captions.safeArea!;
  assert.ok(Math.abs(area.top - top / 1920) < 1e-3 && Math.abs(area.bottom - bottom / 1920) < 1e-3 && Math.abs(area.side - right / 1080) < 1e-3, JSON.stringify(area));
  assert.ok(p.pacing.hookMax <= 3 && p.captions.maxWords <= 4);
  for (const id of ['caption-safe-area', 'no-long-pause', 'caption-max-words']) assert.ok(p.rubric.some((r) => r.id === id), `rubric lacks ${id}`);
});

test('burned captions on a 1080x1920 frame keep the pack\'s safe-area margins and font size', () => {
  const ass = toAss([{ start: 0, end: 1, text: 'hello there', emphasis: [] }], pack('ugc-vertical.json').captions, { width: 1080, height: 1920 });
  assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/);
  const style = /^Style: Default,([^,]*),(\d+),.*,(\d+),(\d+),(\d+),(\d+),1$/m.exec(ass)!;
  const [font, fs, align, marginL, marginR, marginV] = [style[1], Number(style[2]), ...style.slice(3).map(Number)];
  assert.deepEqual([font, fs, align, marginL, marginR, marginV], ['Liberation Sans', 62, 2, 140, 140, 367]);
  // Left and right margin leave 800 px for text, and the text sits above the bottom 367 px.
  assert.ok(1080 - marginL - marginR === 800 && 1920 - marginV === 1553);
});

test('a pack without a safe area keeps the old margins', () => {
  const ass = toAss([], pack('cinematic-founder.json').captions, { width: 1920, height: 1080 });
  assert.match(ass, /,2,96,96,108,1\n/);
});

test('a real burn-in of the longest cue stays inside the safe area on a 1080x1920 frame', { timeout: 60_000 }, async () => {
  const p = pack('ugc-vertical.json');
  const dir = tmp();
  const text = 'Wonderful Everything Magnificent Unbelievable Extraordinary Revolutionary';
  writeFileSync(join(dir, 'c.ass'), toAss([{ start: 0, end: 1, text, emphasis: ['Unbelievable'] }], p.captions, { width: 1080, height: 1920 }));
  const { stderr } = await run('ffmpeg', ['-nostats', '-v', 'info', '-f', 'lavfi', '-i', 'color=c=black:s=1080x1920:d=1', '-vf', 'subtitles=c.ass,format=gray,bbox=min_val=60', '-frames:v', '1', '-f', 'null', '-'], { cwd: dir });
  const m = /x1:(\d+) x2:(\d+) y1:(\d+) y2:(\d+)/.exec(stderr);
  assert.ok(m, 'no text was drawn');
  const [x1, x2, y1, y2] = m!.slice(1).map(Number);
  assert.ok(x1 >= 140 && x2 <= 1080 - 140, `text spans x ${x1}-${x2}, outside 140-940`);
  assert.ok(y1 >= 131 && y2 <= 1920 - 367, `text spans y ${y1}-${y2}, outside 131-1553`);
});
