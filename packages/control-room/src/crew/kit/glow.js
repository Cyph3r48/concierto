// Light helpers shared by the crew: a soft-edged Ribbon for trails and threads, and radial-falloff
// decals for contact shadows and floor light pools. Everything is additive or soft-alpha, so
// dimming a colour to black is how a light fades.
import * as THREE from 'three';

const RIBBON_VERT = /* glsl */`
  attribute float aAlpha; attribute float aSide; varying float vAlpha; varying float vSide;
  void main() { vAlpha = aAlpha; vSide = aSide; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const RIBBON_FRAG = /* glsl */`
  uniform vec3 uColor; varying float vAlpha; varying float vSide;
  void main() { gl_FragColor = vec4(uColor, vAlpha * exp(-vSide * vSide * 2.4)); }`;

const _t = new THREE.Vector3(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);

// A strip of light through a list of points. flat: lies on the floor (a footpath); otherwise it faces the camera.
export class Ribbon {
  constructor(max, color, { flat = false } = {}) {
    this.max = max; this.flat = flat;
    this.pos = new Float32Array(max * 6); this.alpha = new Float32Array(max * 2);
    const side = new Float32Array(max * 2), idx = [];
    for (let i = 0; i < max; i++) { side[2 * i] = -1; side[2 * i + 1] = 1; }
    for (let i = 0; i < max - 1; i++) { const a = 2 * i; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const g = new THREE.BufferGeometry();
    g.setIndex(idx);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setDrawRange(0, 0);
    this.color = new THREE.Color(color);
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { uColor: { value: this.color } },
      vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4;
  }

  // pts in the ribbon's parent space; camPos in the same space. width(i, u), alpha(i, u): u = i / (n - 1), 0 at the head.
  update(pts, n, camPos, width, alpha) {
    n = Math.min(n, this.max);
    const g = this.mesh.geometry;
    if (n < 2) { g.setDrawRange(0, 0); return; }
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      _t.subVectors(pts[Math.min(i + 1, n - 1)], pts[Math.max(i - 1, 0)]);
      if (this.flat) _s.crossVectors(_t, UP); else _s.crossVectors(_t, _v.subVectors(camPos, pts[i]));
      _s.normalize().multiplyScalar(width(i, u) / 2);
      const p = pts[i], o = i * 6;
      this.pos[o] = p.x - _s.x; this.pos[o + 1] = p.y - _s.y; this.pos[o + 2] = p.z - _s.z;
      this.pos[o + 3] = p.x + _s.x; this.pos[o + 4] = p.y + _s.y; this.pos[o + 5] = p.z + _s.z;
      this.alpha[2 * i] = this.alpha[2 * i + 1] = alpha(i, u);
    }
    g.attributes.position.needsUpdate = true; g.attributes.aAlpha.needsUpdate = true;
    g.setDrawRange(0, (n - 1) * 6);
  }
  hide() { this.mesh.geometry.setDrawRange(0, 0); }
}

let _soft;   // 64x64 white radial falloff, alpha from 1 at the centre to 0 at the edge
export function softTexture() {
  if (_soft) return _soft;
  const N = 64, d = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const r = Math.hypot((x + 0.5) / N * 2 - 1, (y + 0.5) / N * 2 - 1), a = Math.max(0, 1 - r), k = a * a * (3 - 2 * a);
    d.set([255, 255, 255, Math.round(k * 255)], (y * N + x) * 4);
  }
  _soft = new THREE.DataTexture(d, N, N); _soft.needsUpdate = true; _soft.colorSpace = THREE.SRGBColorSpace;
  _soft.magFilter = _soft.minFilter = THREE.LinearFilter;
  return _soft;
}

// A flat soft disc on the floor. kind 'shadow' darkens, 'pool' adds light in a colour.
export function floorDecal(kind, size, color = '#ffffff') {
  const mat = new THREE.MeshBasicMaterial({ map: softTexture(), transparent: true, depthWrite: false, toneMapped: false,
    color: kind === 'shadow' ? 0x000000 : color, blending: kind === 'pool' ? THREE.AdditiveBlending : THREE.NormalBlending, opacity: 1 });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  m.rotation.x = -Math.PI / 2; m.position.y = kind === 'shadow' ? 0.004 : 0.002; m.renderOrder = kind === 'shadow' ? 1 : 0;
  return m;
}
