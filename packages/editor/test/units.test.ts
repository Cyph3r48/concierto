import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { placeEndToEnd, secToUs, trimToUs, usToSec } from '../src/units.ts';

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

test('whole microseconds survive the trip to seconds and back, exactly', () => {
  for (const us of [0, 1, 999_999, 1_000_000, 166_667, 3_433_333, 83_000, 86_400_000_000]) assert.equal(secToUs(usToSec(us)), us);
  const r = rng(1);
  for (let i = 0; i < 20_000; i++) { const us = Math.floor(r() * 3_600_000_000); assert.equal(secToUs(usToSec(us)), us, `${us}`); }
  assert.equal(usToSec(1_500_000), 1.5);
  assert.equal(secToUs(0.0000004), 0, 'under half a microsecond rounds down');
  assert.equal(secToUs(0.0000005), 1);
});

test('values that are not microseconds or not seconds are refused at the boundary', () => {
  for (const bad of [1.5, -1, NaN, Infinity, 86_400_000_001]) assert.throws(() => usToSec(bad), /microseconds/);
  for (const bad of [NaN, Infinity, -0.001, 86_401]) assert.throws(() => secToUs(bad), /time/);
});

test('trims placed end to end never overlap or leave a gap, and the whole stays within a microsecond per clip', () => {
  const r = rng(2);
  for (let round = 0; round < 200; round++) {
    const clips = Array.from({ length: 1 + Math.floor(r() * 60) }, () => { const a = r() * 100; return { a, b: a + 0.05 + r() * 6 }; });
    const placed = placeEndToEnd(clips.map((c) => trimToUs(c.a, c.b, 200_000_000)));
    placed.slice(1).forEach((p, i) => assert.equal(p.at, placed[i].at + (placed[i].srcOut - placed[i].srcIn)));
    const end = placed.at(-1)!.at + (placed.at(-1)!.srcOut - placed.at(-1)!.srcIn);
    assert.ok(Math.abs(end - clips.reduce((n, c) => n + (c.b - c.a), 0) * 1e6) <= clips.length + 1e-3);
  }
});

test('a trim never runs past its asset once rounded', () => {
  assert.deepEqual(trimToUs(0.1666667, 3.6, 4_000_000), { srcIn: 166_667, srcOut: 3_600_000 });
  assert.deepEqual(trimToUs(1, 4.0000004, 4_000_000), { srcIn: 1_000_000, srcOut: 4_000_000 });
  assert.throws(() => trimToUs(3.9999999, 4, 4_000_000), /empty once rounded/);
});

test('only the boundary files know about microseconds or the bundle package', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const boundary = new Set(['units.ts', 'import.ts', 'export.ts']);
  for (const name of readdirSync(src).filter((n) => n.endsWith('.ts') && !boundary.has(n))) {
    const text = readFileSync(src + name, 'utf8');
    assert.ok(!/bundle\/src|@concierto\/bundle|\bMicros\b/.test(text), `${name} must not touch the bundle package or microseconds; use units.ts`);
  }
});
