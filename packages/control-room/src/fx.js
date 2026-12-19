// Three small drawing primitives, shared by every light in the scene:
//   Ribbon  - a camera-facing strip of light through a list of points (threads, arcs), or flat on the floor (footpaths)
//   Sparks  - one pooled Points draw call; each spark flies a quadratic bezier from a to b
//   BarSet  - one InstancedMesh of additive quads (marks, ticket bands, progress bars)
// All are additive, so dimming a colour to black is how something fades out.
import * as THREE from 'three';

const ribbonVert = /* glsl */`
  attribute float aAlpha; attribute float aSide;
  varying float vAlpha; varying float vSide;
  void main() { vAlpha = aAlpha; vSide = aSide; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ribbonFrag = /* glsl */`
  uniform vec3 uColor; varying float vAlpha; varying float vSide;
  void main() { float a = vAlpha * exp(-vSide * vSide * 2.2); gl_FragColor = vec4(uColor, a); }`;

const _t = new THREE.Vector3(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);

export class Ribbon {
  constructor(max, color, { flat = false } = {}) {
    this.max = max; this.flat = flat;
    this.pos = new Float32Array(max * 6);
    this.alpha = new Float32Array(max * 2);
    const side = new Float32Array(max * 2);
    const idx = [];
    for (let i = 0; i < max; i++) { side[2 * i] = -1; side[2 * i + 1] = 1; }
    for (let i = 0; i < max - 1; i++) { const a = 2 * i; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const g = new THREE.BufferGeometry();
    g.setIndex(idx);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setDrawRange(0, 0);
    this.color = new THREE.Color(color);
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { uColor: { value: this.color } }, vertexShader: ribbonVert, fragmentShader: ribbonFrag,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    }));
    this.mesh.frustumCulled = false;
  }

  // pts: Vector3[]; width(i, u) and alpha(i, u) with u = i / (n - 1), 0 at the head of the list.
  update(pts, n, camPos, width, alpha) {
    n = Math.min(n, this.max);
    const g = this.mesh.geometry;
    if (n < 2) { g.setDrawRange(0, 0); return; }
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      _t.subVectors(pts[Math.min(i + 1, n - 1)], pts[Math.max(i - 1, 0)]);
      _s.crossVectors(_t, this.flat ? UP : _v.subVectors(camPos, pts[i])).normalize().multiplyScalar(width(i, u) / 2);
      const p = pts[i], o = i * 6;
      this.pos[o] = p.x - _s.x; this.pos[o + 1] = p.y - _s.y; this.pos[o + 2] = p.z - _s.z;
      this.pos[o + 3] = p.x + _s.x; this.pos[o + 4] = p.y + _s.y; this.pos[o + 5] = p.z + _s.z;
      this.alpha[2 * i] = this.alpha[2 * i + 1] = alpha(i, u);
    }
    g.attributes.position.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
    g.setDrawRange(0, (n - 1) * 6);
  }
}

const sparkVert = /* glsl */`
  attribute float aAlpha; attribute float aSize; attribute vec3 aColor;
  varying float vAlpha; varying vec3 vColor; uniform float uScale;
  void main() {
    vAlpha = aAlpha; vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const sparkFrag = /* glsl */`
  varying float vAlpha; varying vec3 vColor;
  void main() { vec2 d = gl_PointCoord - 0.5; float a = vAlpha * exp(-dot(d, d) * 22.0); gl_FragColor = vec4(vColor, a); }`;

export class Sparks {
  constructor(max) {
    this.max = max; this.next = 0;
    this.k = new Float32Array(max * 9);              // a, c, b control points
    this.t0 = new Float32Array(max).fill(-1e9);
    this.life = new Float32Array(max).fill(1);
    this.pos = new Float32Array(max * 3);
    this.alpha = new Float32Array(max);
    this.size = new Float32Array(max);
    this.col = new Float32Array(max * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.uniforms = { uScale: { value: 300 } };
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: sparkVert, fragmentShader: sparkFrag,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.points.frustumCulled = false;
  }

  emit(a, c, b, now, life, size, color) {
    const i = this.next; this.next = (i + 1) % this.max;
    const k = this.k, o = i * 9;
    k[o] = a.x; k[o + 1] = a.y; k[o + 2] = a.z; k[o + 3] = c.x; k[o + 4] = c.y; k[o + 5] = c.z; k[o + 6] = b.x; k[o + 7] = b.y; k[o + 8] = b.z;
    this.t0[i] = now; this.life[i] = life; this.size[i] = size;
    this.col[i * 3] = color.r; this.col[i * 3 + 1] = color.g; this.col[i * 3 + 2] = color.b;
  }

  update(now, gain) {
    const k = this.k;
    for (let i = 0; i < this.max; i++) {
      const u = (now - this.t0[i]) / this.life[i];
      if (u < 0 || u > 1) { this.alpha[i] = 0; continue; }
      const e = 1 - (1 - u) * (1 - u), w0 = (1 - e) * (1 - e), w1 = 2 * e * (1 - e), w2 = e * e, o = i * 9;
      this.pos[i * 3] = w0 * k[o] + w1 * k[o + 3] + w2 * k[o + 6];
      this.pos[i * 3 + 1] = w0 * k[o + 1] + w1 * k[o + 4] + w2 * k[o + 7];
      this.pos[i * 3 + 2] = w0 * k[o + 2] + w1 * k[o + 5] + w2 * k[o + 8];
      this.alpha[i] = Math.sin(Math.PI * Math.min(1, u * 1.6 + 0.05)) ** 0.6 * (1 - u) * gain;
    }
    const a = this.points.geometry.attributes;
    a.position.needsUpdate = a.aAlpha.needsUpdate = a.aSize.needsUpdate = a.aColor.needsUpdate = true;
  }
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _sc = new THREE.Vector3(), _c = new THREE.Color();

export class BarSet {
  constructor(max) {
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide }), max);
    for (let i = 0; i < max; i++) this.mesh.setColorAt(i, _c.setRGB(0, 0, 0));
    this.mesh.count = 0; this.mesh.frustumCulled = false; this.max = max; this.n = 0;
  }
  begin() { this.n = 0; }
  bar(x0, x1, y0, y1, z, color, k) {
    if (this.n >= this.max || k <= 0.002) return;
    _p.set((x0 + x1) / 2, (y0 + y1) / 2, z); _sc.set(Math.max(1e-3, Math.abs(x1 - x0)), Math.max(1e-3, Math.abs(y1 - y0)), 1);
    this.mesh.setMatrixAt(this.n, _m.compose(_p, _q, _sc));
    this.mesh.setColorAt(this.n, _c.copy(color).multiplyScalar(k));
    this.n++;
  }
  end() {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
