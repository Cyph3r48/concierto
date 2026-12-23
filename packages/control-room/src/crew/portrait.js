// Match the geometry of CrewArt.Head. One SVG unit is 0.01 in the local rig.
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { cast } from '../identity.ts';

const enamel = color => new T.MeshStandardMaterial({color, roughness: .32, metalness: .09});
const ink = color => new T.MeshBasicMaterial({color, toneMapped: false});
function add(parent, geometry, material, x=0, y=0, z=0) {
  const mesh = new T.Mesh(geometry, material);
  mesh.position.set(x,y,z);
  parent.add(mesh);
  return mesh;
}
function box(parent, material, w,h,d,r, x,y,z) {
  return add(parent, new RoundedBoxGeometry(w,h,d,3,r),material,x,y,z);
}
function oval(parent,material,x,y,z,w,h,d) {
  const part = add(parent,new T.SphereGeometry(1,16,10),material,x,y,z);
  part.scale.set(w,h,d);
  return part;
}
function wire(parent, material, thickness, points) {
  const path = new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)));
  return add(parent,new T.TubeGeometry(path,Math.max(4,points.length*4),thickness,6),material);
}
function group(parent,x,y,z) {
  const g=new T.Group();
  g.position.set(x,y,z);
  parent.add(g);
  return g;
}
function badge(parent, material, points, z) {
  const shape = new T.Shape(points.map(([x,y])=>new T.Vector2(x,y)));
  return add(parent,new T.ExtrudeGeometry(shape,{depth:.024,bevelSize:.006,bevelThickness:.005,bevelSegments:2}),material,0,0,z);
}

export function portraitRig(actor) {
  const [name,light,dark] = cast[actor];
  const shell=enamel(light), shadow=enamel(dark), trim=ink(light), black=enamel('#19182e');
  const root=new T.Group(), body=group(root,0,0,0);
  root.name=name;
  const torso=box(body,shadow,.58,.5,.44,.2,0,.34,0);
  const head=group(body,0,.84,0);
  const housing=box(head,shell,.92,.78,.62,actor==='archivist' ? .31 : .26,0,-.03,0);
  // A stepped gasket around the deep navy optical glass.
  box(head,shadow,.81,.55,.48,.23,0,-.02,.135);
  const glass = enamel('#111328');
  glass.roughness=.2;
  glass.envMapIntensity=.14;
  box(head,glass,.78,.52,.47,.23,0,-.02,.155);
  const eyes=[], hands=[], feet=[];
  for (const side of [-1,1]) {
    oval(head,shell,side*.46,-.02,0,.08,.14,.12);
    const eye=add(head,new T.CapsuleGeometry(.05,.12,5,12),trim,side*.15,-.02,.398);
    eye.scale.z=.25;
    eyes.push(eye);
    oval(head,ink(new T.Color(light).multiplyScalar(.47)),side*.25,-.12,.381,.04,.019,.009);
    feet.push(oval(body,shadow,side*.16,.084,.04,.13,.084,.16));
    hands.push(oval(body,shell,side*.37,.275,.17,.127,.113,.126));
  }
  wire(head,trim,.011,[[-.043,-.103,.397],[0,-.128,.399],[.043,-.103,.397]]);
  wire(head,ink('#7e8ba8'),.009,[[-.298,.092,.354],[-.23,.152,.375],[-.132,.179,.39]]);
  const anchors={};
  if (actor==='storyEditor') {
    wire(head,shadow,.017,[[0,.3,0],[0,.6,0]]);
    badge(head,trim,[[0,.6],[.27,.52],[0,.44]],0);
  } else if (actor==='cutter') {
    for (const side of [-1,1]) {
      add(head,new T.TorusGeometry(.08,.025,8,24),trim,side*.1,.47,.02);
      wire(head,trim,.022,[[side*.05,.41,.02],[-side*.06,.29,.02]]);
    }
  } else if (actor==='captioner') {
    badge(head,shell,[[-.16,.27],[-.09,.43],[.04,.54],[.23,.59],[.16,.46],[.23,.47],[.1,.34]],.025);
    wire(head,shadow,.011,[[-.1,.32,.06],[.02,.43,.06],[.14,.51,.06]]);
  } else {
    wire(head,trim,.018,[[0,.32,0],[.09,.51,0]]);
    oval(head,shell,.09,.51,0,.07,.07,.07);
  }
  if (actor==='director') {
    wire(head,black,.034,[[-.49,-.02,0],[-.455,.25,0],[-.3,.39,0],[0,.425,0],[.3,.39,0],[.455,.25,0],[.49,-.02,0]]);
    for (const side of [-1,1]) {
      box(head,black,.14,.37,.22,.065,side*.49,-.04,0);
      box(head,trim,.059,.29,.035,.016,side*.49,-.04,.112);
      badge(body,black,[[0,.34],[side*.165,.42],[side*.165,.26]],.231);
    }
    wire(head,black,.025,[[.49,-.08,.07],[.46,-.24,.25],[.35,-.29,.36],[.2,-.29,.39]]);
    oval(head,trim,.2,-.29,.39,.052,.025,.026);
    const baton=group(hands[1],0,0,0);
    baton.scale.set(1/.127,1/.113,1/.126);
    wire(baton,trim,.016,[[0,0,0],[.36,.83,.14]]);
    anchors.tip=oval(baton,trim,.36,.83,.14,.042,.042,.042);
  }
  if (actor==='critic') anchors.lens=add(head,new T.TorusGeometry(.17,.016,8,32),trim,.15,-.02,.423);
  if (actor==='archivist') {
    const wheel=group(head,-.21,.37,.18);
    add(wheel,new T.CylinderGeometry(.17,.17,.065,32),shadow).rotation.x=Math.PI/2;
    add(wheel,new T.CircleGeometry(.15,32),trim,0,0,.034);
    for(let i=0;i<4;i++) add(wheel,new T.CircleGeometry(.041,12),black,.09*Math.sin(i*Math.PI/2),.09*Math.cos(i*Math.PI/2),.036);
    anchors.reel=wheel;
  }
  return {root,body,torso,head,housing,hands,feet,eyes,anchors,seed:Object.keys(cast).indexOf(actor)};
}

export function posePortrait(bot,{state,time,cycle,action,lookAt,vx,vz,still,dim}) {
  const {root,head,hands,feet,eyes,anchors,seed}=bot.rig;
  const t=still?0:time;
  const work=state==='working'&&!still;
  const stride=still?0:Math.min(1,Math.hypot(vx,vz)/3);
  const swing=stride*Math.sin(t*10);
  const cue=action&&!still?Math.sin(action.p*Math.PI):0;
  const target=lookAt?Math.atan2(lookAt.x-root.position.x,lookAt.z-root.position.z):0;
  const turn=T.MathUtils.clamp(target,-.65,.65);
  head.rotation.set(-.23+(action?.id==='bow' ? .45*cue : 0),turn*.55,state==='thinking'?-.09:0);
  head.position.y=.84+(still?0:.009*Math.sin(t*2+seed));
  const blink=still?1:Math.min(1,.11+Math.abs(((t+seed*.76)%4.3)-2.15)*10);
  for(let i=0;i<2;i++){
    const sign=i?1:-1;
    eyes[i].scale.y=blink*(state==='blocked' ? .62 : 1);
    eyes[i].position.x=sign*.15+turn*.046;
    feet[i].position.z=.04+sign*.1*swing;
    feet[i].position.y=.084+Math.max(0,sign*.08*swing);
    const lift=work ? .038*Math.sin(cycle*4+i*2):0;
    hands[i].position.set(sign*.37,.275+lift+cue*.15,.17+lift-sign*.09*swing);
  }
  if(anchors.tip) hands[1].rotation.z=-.49*cue*Math.sign(turn);
  if(anchors.reel && work) anchors.reel.rotation.z=-cycle;
  eyes[0].material.color.copy(bot.hue).multiplyScalar(.8+.2*dim);
}
