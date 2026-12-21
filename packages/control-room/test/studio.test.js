import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Scene } from 'three';
import { Stage } from '../src/stage.js';
import { createState, reduce } from '../src/model.js';

test('the studio reuses its stage and meters through a whole recorded job', () => {
  const stage = new Stage(new Scene());
  const count = stage.group.children.length;
  const state = createState();
  const events = readFileSync(new URL('./job.ndjson', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
  for (const event of events) {
    reduce(state, event);
    stage.update(state, { now: state.now, gain: state.intensity, reduced: true });
    assert.equal(stage.group.children.length, count);
  }
  assert.ok(stage.panelU.uDone.value);
  assert.equal(stage.panel.children.some(child => child.isMesh), true);
});
