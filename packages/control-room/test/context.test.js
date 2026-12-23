import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchContext } from '../src/context.js';

test('loss pauses drawing and resizing until one rebuild on a visible frame', () => {
  const canvas = Object.assign(new EventTarget(), { clientWidth: 800, clientHeight: 450 });
  const calls = [];
  const context = watchContext(canvas, {
    resize: () => calls.push('resize'),
    restore: () => calls.push('restore'),
  });
  context.resize();
  assert.equal(context.ready(), true);
  for (let i = 0; i < 2; i++) {
    const loss = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(loss);
    assert.ok(loss.defaultPrevented);
    context.resize();
    assert.equal(context.ready(), false);
    canvas.clientWidth = 0;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    assert.equal(context.ready(), false);
    canvas.clientWidth = 500;
    context.resize();
    assert.equal(context.ready(), true);
    assert.equal(context.ready(), true);
  }
  assert.deepEqual(calls, ['resize', 'restore', 'restore']);
  context.dispose();
  assert.ok(canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
});

test('a room mounted hidden sizes its first visible frame before drawing', () => {
  const canvas = Object.assign(new EventTarget(), { clientWidth: 0, clientHeight: 450 });
  let sizes = 0;
  const context = watchContext(canvas, { resize: () => sizes++ });
  context.resize();
  assert.equal(context.ready(), false);
  canvas.clientWidth = 800;
  assert.equal(context.ready(), true);
  assert.equal(sizes, 1);
  context.dispose();
});
