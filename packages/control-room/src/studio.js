// The wall behind the edit timeline. Static details share geometry and draw calls.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { PANEL, STRIP } from './world.js';

export function buildStudio(group, panel) {
  const graphite = new THREE.MeshStandardMaterial({ color: '#323653', roughness: .58 });
  const trim = new THREE.MeshBasicMaterial({ color: '#9984fb', toneMapped: false });
  function cabinet(parent, mat, w, h, d, x, y, z) {
    const box = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, .28), mat);
    box.position.set(x,y,z);
    parent.add(box);
  }
  cabinet(panel, trim, PANEL.w+.52, PANEL.h+.52, .32, 0,0,-.39);
  cabinet(panel, graphite, PANEL.w+.45, PANEL.h+.45, .4, 0,0,-.22);
  cabinet(group, graphite, STRIP.W+.7, STRIP.h+.72, .52, 0,STRIP.y,-.34);
  cabinet(group, trim, STRIP.W+.32, .055, .11, 0,STRIP.y-1.12,-.06);

  // Acoustic fins, studio monitors and inset violet lighting.
  const fins = new THREE.InstancedMesh(new THREE.BoxGeometry(.39,14,.6), graphite, 72);
  const matrix = new THREE.Matrix4();
  for (let i=0; i<fins.count; i++) fins.setMatrixAt(i, matrix.makeTranslation((i-35.5)*.54,6,-6));
  group.add(fins);
  const cone = new THREE.MeshStandardMaterial({ color: '#101124', roughness: .38 });
  for (const side of [-1,1]) {
    const x = PANEL.x + side*6.1;
    cabinet(group, graphite, 2.25, 4.4, 1.25, x,7.6,-1.55);
    for (const [y,r] of [[6.92,.8],[8.72,.41]]) {
      const driver = new THREE.Mesh(new THREE.SphereGeometry(r,24,12),cone);
      driver.scale.z=.29;
      driver.position.set(x,y,-.93);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r,.035,6,32),trim);
      ring.position.copy(driver.position);
      group.add(driver,ring);
    }
    cabinet(group, trim, .085, 10, .1, side*12.8,5,-5.5);
    cabinet(group, trim, .085, 8, .1, side*13.2,4,-5.5);
  }
  // The two banks reflect edit intensity, not measured audio levels.
  const bars = new THREE.InstancedMesh(new THREE.BoxGeometry(.14,1,.08), new THREE.MeshBasicMaterial(), 40);
  bars.frustumCulled = false;
  for (let i=0; i<bars.count; i++) bars.setColorAt(i, new THREE.Color(i%20<14?'#7c72d4':'#5cbbcb'));
  group.add(bars);
  return (gain, time) => {
    for (let i=0; i<bars.count; i++) {
      const j = i%20;
      const h = .1+(.4+gain*1.6)*Math.abs(Math.sin(j*.52+time)*Math.cos(j*2.3+time*.67));
      matrix.makeScale(1,h,1).setPosition((i<20?-1:1)*(6.6+j*.25),4.1,-4.8);
      bars.setMatrixAt(i,matrix);
    }
    bars.instanceMatrix.needsUpdate = true;
  };
}
