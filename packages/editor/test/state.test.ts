import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPatch, newState, nextTickets } from '../src/state.ts';
import type { EDL, StylePack } from '../src/types.ts';

const edl = (version: number): EDL => ({ version, clips: [], author: 'cutter', reason: '' });
const pack = {} as StylePack;

test('EDL history is append-only', () => {
  const s = newState('/tmp/x', [{ id: 'a1', path: 'v.mp4', duration: 1, hasAudio: true }], 'b', pack);
  applyPatch(s, { edls: [edl(1)] });
  applyPatch(s, { edls: [...s.edls, edl(2)] });
  assert.equal(s.edls.length, 2);
  assert.throws(() => applyPatch(s, { edls: [edl(1)] }), /append-only/);
  assert.throws(() => applyPatch(s, { edls: [{ ...edl(1), reason: 'x' }, edl(2)] }), /append-only/);
});

test('tickets: unraised -> fixed, raised at max rounds -> escalated, new -> open', () => {
  const raised = (rubricRef: string) => ({ rubricRef, agent: 'cutter' as const, tl: [0, 1] as [number, number], note: 'n' });
  let ts = nextTickets([], [raised('a'), raised('b')]);
  assert.deepEqual(ts.map((t) => [t.rubricRef, t.round, t.status]), [['a', 0, 'open'], ['b', 0, 'open']]);
  ts = nextTickets(ts.map((t) => ({ ...t, round: 3 })), [raised('b'), raised('c')]);
  assert.deepEqual(ts.map((t) => [t.rubricRef, t.status]), [['a', 'fixed'], ['b', 'escalated'], ['c', 'open']]);
  ts = nextTickets(ts, [raised('b')]);
  assert.deepEqual(ts.map((t) => [t.rubricRef, t.status]), [['a', 'fixed'], ['b', 'escalated'], ['c', 'fixed']], 'escalated line is not reopened');
});
