import { HANDOFF } from './choreo.js';
// The editing desks stay put while the crew moves to the relevant time range.
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { PANEL, STRIP } from './world.js';
import { cast } from './identity.ts';

export function buildStudio(group, panel) {
  const metal = new T.MeshStandardMaterial({ color:'#091527', roughness:.4, metalness:.55 });
  const edge = new T.MeshBasicMaterial({color:'#177ee0',toneMapped:false});
  function slab(parent, material, w,h,d,x,y,z) {
    const object = new T.Mesh(new RoundedBoxGeometry(w,h,d,2,.14),material);
    object.position.set(x,y,z);
    parent.add(object);
    return object;
  }
  slab(panel,metal,PANEL.w+.38,PANEL.h+.34,.34,0,0,-.19);
  slab(group,metal,STRIP.W+.6,STRIP.h+.6,.38,0,STRIP.y,-.21);
  slab(group,edge,STRIP.W,.028,.04,0,STRIP.y-STRIP.h/2-.25,.01);

  // Long and short ticks on the same time axis as the cut.
  const ticks = new T.InstancedMesh(new T.BoxGeometry(.018,1,.01),edge,101);
  const m = new T.Matrix4();
  for(let i=0;i<=100;i++){
    const h = i%10===0 ? .18 : i%5===0 ? .11 : .06;
    ticks.setMatrixAt(i,m.makeScale(1,h,1).setPosition((i/100-.5)*STRIP.W,STRIP.y+STRIP.h/2+.05+h/2,.03));
  }
  group.add(ticks);
  const desks = Object.keys(cast).map(actor=>{
    const dock = new T.Group();
    group.add(dock);
    const line = new T.MeshBasicMaterial({color:cast[actor][1],toneMapped:false,transparent:true});
    slab(dock,metal,3.42,.16,1.96,0,-.04,0);
    slab(dock,line,2.95,.045,.05,0,.015,.984);
    return {actor,dock,line};
  });
  return {
    place(layout){
      for(const {actor,dock} of desks) {
        const [x,y,z]=layout.slots[actor].park;
        dock.position.set(x,y,z);
      }
    },
    update(s){
      const last=s.handoffs.at(-1);
      for(const {actor,line} of desks){
        const active=s.endAt==null && (s.bots[actor].state!=='idle'||(last?.to===actor && s.now-last.t<HANDOFF.depart));
        line.opacity=active?1:.38;
      }
    },
  };
}
