import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { cast } from '../src/identity.ts';
import { buildCastBot, fitCast, poseCastBot, anchorOf } from '../src/cast.js';
import { createState, reduce, tick, ACTORS } from '../src/model.js';
import { choreograph } from '../src/choreo.js';
import { layoutFor } from '../src/world.js';
import { stationStatus } from '../src/stations.js';

test('room characters use the homepage palette and park in portrait order', () => {
  const slots = layoutFor(1.75).slots;
  const bots = ACTORS.map(buildCastBot);
  fitCast(bots,90,720);
  assert.deepEqual(bots.map(b=>b.actor).sort((a,b)=>slots[a].park[0]-slots[b].park[0]),Object.keys(cast));
  for (const bot of bots) {
    const [name,hue]=cast[bot.actor];
    assert.equal(bot.root.name,name);
    assert.equal('#'+bot.rig.housing.material.color.getHexString(),hue);
    assert.equal(bot.rig.eyes.length,2);
    bot.root.position.set(...slots[bot.actor].park);
    poseCastBot(bot,{state:'working',cycle:1,time:1,dim:1,vx:1,vz:1,action:{id:'catch',p:.5}});
    bot.root.updateMatrixWorld(true);
    bot.root.traverse(o=>assert.ok(o.matrixWorld.elements.every(Number.isFinite)));
    for(const key of ['lens','tip']) if (bot.rig.anchors[key]) {
      assert.ok(anchorOf(bot,key,new Vector3()).y > 0);
    }
  }
});

test('open notes bring the critic to the assigned agent without inventing extra editor activity', () => {
  const state=createState();
  const emit = event => reduce(state,{t:'2026-12-22T00:00:00Z',...event});
  emit({kind:'job.start',duration:8,plan:[]});
  emit({kind:'ticket',ticket:{id:'a',agent:'cutter',status:'open',tl:[1,3]}});
  emit({kind:'handoff',from:'director',to:'cutter',task:'Trim'});
  assert.equal(stationStatus(state)[2].status,'receiving');
  emit({kind:'agent.state',agent:'cutter',state:'working'});
  tick(state,2);
  const frame = choreograph(state);
  assert.equal(frame.bots.critic.visiting,'cutter');
  assert.equal(frame.bots.critic.mode,'idle');
  assert.equal(stationStatus(state)[2].status,'working');
  emit({kind:'ticket',ticket:{id:'a',agent:'cutter',status:'fixed',tl:[1,3]}});
  assert.equal(choreograph(state).bots.critic.visiting,undefined);
  emit({kind:'job.done',score:87});
  assert.equal(stationStatus(state)[4].detail,'87/100');
  assert.ok(stationStatus(state).every(d=>d.status==='idle'));
});

test('the reduced-motion camera keeps both edges of the final lineup inside a phone viewport', async () => {
  const { PerspectiveCamera, Box3 } = await import('three');
  const { CAM, camZ, studioZoom, studioBotPx, layoutK } = await import('../src/world.js');
  const width=350, height=260, px=studioBotPx(height);
  const k=layoutK(px,height), layout=layoutFor(k), z=camZ(k);
  const camera=new PerspectiveCamera(CAM.fov,width/height,.1,200);
  camera.zoom=studioZoom(width,height,true);
  camera.position.set(0,CAM.y+CAM.dist*Math.sin(CAM.el),z+CAM.dist*Math.cos(CAM.el));
  camera.lookAt(0,CAM.y,z);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const bots=ACTORS.map(buildCastBot);
  fitCast(bots,px,height);
  for(const bot of bots) {
    bot.root.position.set(...layout.slots[bot.actor].coda);
    poseCastBot(bot,{still:true,dim:1});
    const bounds=new Box3().setFromObject(bot.rig.housing,true);
    for(const x of [bounds.min.x,bounds.max.x]) {
      const edge=new Vector3(x,bounds.max.y,bounds.max.z).project(camera);
      assert.ok(Math.abs(edge.x)<1,bot.actor);
    }
  }
});
