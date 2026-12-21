import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamProblems } from '../src/stream-check.ts';
import type { SceneEvent } from '../src/types.ts';

const e = (body: object) => ({ t: '2026-01-01T00:00:00.000Z', msg: 'm', ...body }) as SceneEvent;
const good = (): SceneEvent[] => [
  e({ kind: 'job.start', plan: [], duration: 10 }),
  e({ kind: 'handoff', from: 'director', to: 'cutter', task: 't' }),
  e({ kind: 'agent.state', agent: 'cutter', state: 'working' }),
  e({ kind: 'edl', version: 1, clips: [{ id: 'c1', srcIn: 0, srcOut: 4 }] }),
  e({ kind: 'mark', agent: 'cutter', mark: 'caption', span: { time: 'tl', range: [1, 2] } }),
  e({ kind: 'render', render: 'proxy', progress: 0 }), e({ kind: 'render', render: 'proxy', progress: 1 }),
  e({ kind: 'job.done', score: 80 }),
];

test('a good stream has no problems, and each broken rule is named', () => {
  assert.deepEqual(streamProblems(good()), []);
  const bad = (edit: (x: SceneEvent[]) => SceneEvent[]) => streamProblems(edit(good())).join('; ');
  assert.match(bad((x) => x.slice(1)), /starts with handoff/);
  assert.match(bad((x) => x.slice(0, -1)), /ends with render/);
  assert.match(bad((x) => x.filter((v) => v.kind !== 'handoff')), /cutter works without a handoff/);
  assert.match(bad((x) => [...x.slice(0, 4), e({ kind: 'mark', agent: 'cutter', mark: 'cut', span: { time: 'tl', range: [3, 9] } }), ...x.slice(4)]), /outside the latest cut/);
  assert.match(bad((x) => x.map((v) => (v.kind === 'render' && v.progress === 1 ? { ...v, progress: 0.4 } : v))), /never reached 1/);
  assert.match(bad((x) => [...x.slice(0, 1), { ...x[1], msg: '' } as SceneEvent, ...x.slice(2)]), /no message/);
  assert.match(bad((x) => [...x.slice(0, 1), { ...x[1], kind: 'nonsense' } as unknown as SceneEvent, ...x.slice(2)]), /unknown kind/);
});

test('a stream may end with job.stopped instead of job.done, once, and a render cut off by it is not a problem', () => {
  const stopped = e({ kind: 'job.stopped', outcome: 'failed', reason: 'ffmpeg died' });
  const cut = [...good().slice(0, -3), e({ kind: 'render', render: 'proxy', progress: 0 }), stopped];
  assert.deepEqual(streamProblems(cut), []);
  assert.match(streamProblems([...good(), stopped]).join('; '), /end exactly once/);
  assert.match(streamProblems([...cut, e({ kind: 'job.done', score: 1 })]).join('; '), /end exactly once/);
});
