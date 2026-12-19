// Geometry for the crew. A body is a surface of revolution (or a rounded box) described by a handful of
// numbers, plus `front(x, y)`, which says where the body's front surface is so the face can sit on it.
//
//   lathe body:  r(y) = R * sin(theta)^k * W(s)     s = y / H = (1 - cos theta) / 2
//   theta runs pole to pole, so both ends are always round. k < 1 fills the shape out (bean, dumpling),
//   W is a width curve through [s, w] keys (pear: wide low, narrow high). sx, sz stretch the cross-section.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Smooth curve through keys [[x, y], ...] (Catmull-Rom on y, clamped at both ends).
function curve1D(keys) {
  if (!keys?.length) return () => 1;
  return (x) => {
    const n = keys.length;
    if (x <= keys[0][0]) return keys[0][1];
    if (x >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0; while (x > keys[i + 1][0]) i++;
    const [x0, y0] = keys[i], [x1, y1] = keys[i + 1];
    const t = (x - x0) / (x1 - x0);
    const ym = keys[Math.max(i - 1, 0)][1], yp = keys[Math.min(i + 2, n - 1)][1];
    const m0 = (y1 - ym) / 2, m1 = (yp - y0) / 2;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * m1;
  };
}

// -> { geometry, H, halfWidth(y), front(x, y) -> { z, n: [x, y, z] } }
export function bodyShape(b, seg = 56, rings = 44) {
  if (b.box) {
    const [w, h, d] = b.box;
    const g = new RoundedBoxGeometry(w, h, d, 6, b.radius ?? 0.2);
    g.translate(0, h / 2, 0);
    return { geometry: g, H: h, halfWidth: () => w / 2, halfDepth: () => d / 2, front: () => ({ z: d / 2, n: [0, 0, 1] }) };
  }
  const { H, R, k = 1, sx = 1, sz = 1 } = b;
  const W = curve1D(b.w);
  const rAt = (y) => {
    const s = Math.min(1, Math.max(0, y / H));
    return R * Math.pow(Math.sin(Math.acos(1 - 2 * s)), k) * W(s);
  };
  const pts = [];
  for (let i = 0; i <= rings; i++) {
    const th = Math.PI * i / rings, s = (1 - Math.cos(th)) / 2;
    pts.push(new THREE.Vector2(i === 0 || i === rings ? 0 : R * Math.pow(Math.sin(th), k) * W(s), H * s));
  }
  const g = new THREE.LatheGeometry(pts, seg);
  g.scale(sx, 1, sz);
  const front = (x, y) => {
    const rx = Math.max(1e-3, rAt(y) * sx), rz = rAt(y) * sz;
    const xc = Math.max(-rx * 0.995, Math.min(rx * 0.995, x));
    const z = rz * Math.sqrt(1 - (xc / rx) ** 2);
    const e = 1e-3, rx2 = Math.max(1e-3, rAt(y + e) * sx), rz2 = rAt(y + e) * sz;
    const dFdy = (((xc / rx2) ** 2 + (z / rz2) ** 2) - ((xc / rx) ** 2 + (z / rz) ** 2)) / e;
    const n = new THREE.Vector3(xc / rx ** 2, dFdy / 2, z / rz ** 2).normalize();
    return { z, n: [n.x, n.y, n.z] };
  };
  return { geometry: g, H, halfWidth: (y) => rAt(y) * sx, halfDepth: (y) => rAt(y) * sz, front };
}

// A small teardrop of fur or felt: tufts, tails, ears. Points up +Y from the origin.
export function teardrop(len, r, k = 0.7) {
  return bodyShape({ H: len, R: r, k, w: [[0, 0.8], [0.35, 1], [1, 0.25]] }, 20, 16).geometry;
}

export function tube(points, radius, seg = 24, radial = 8) {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), seg, radius, radial);
}

// A rounded-rectangle slab of the given depth, centred, lying in XY.
export function slab(w, h, r, depth, bevel = depth * 0.3) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6 });
  g.translate(0, 0, -depth / 2);
  return g;
}

// Mitten: a fat palm and one stubby thumb, pointing down -Y, thumb out to +X and a touch forward.
export function mitten(r) {
  const palm = new THREE.SphereGeometry(r, 20, 14); palm.scale(1, 1.12, 0.82);
  const thumb = new THREE.CapsuleGeometry(r * 0.42, r * 0.4, 4, 8);
  thumb.rotateZ(-0.7); thumb.translate(r * 0.85, -r * 0.05, r * 0.15);
  return mergeGeometries([palm, thumb]);
}

// Chunky foot: a flattened ellipsoid, longer than wide, toes toward +Z.
export function foot(w, h, l) {
  const g = new THREE.SphereGeometry(1, 20, 14); g.scale(w, h, l); return g;
}

// A dashed line of stitches round a body at height y: one InstancedMesh of tiny capsules.
export function stitchRing(shape, y, count, mat, { len = 0.05, r = 0.011, lift = 0.006 } = {}) {
  const g = new THREE.CapsuleGeometry(r, len, 3, 6); g.rotateZ(Math.PI / 2);   // long axis along X
  const mesh = new THREE.InstancedMesh(g, mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(1, 1, 1);
  const rx = shape.halfWidth(y) + lift, rz = shape.halfDepth(y) + lift;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    p.set(Math.sin(a) * rx, y, Math.cos(a) * rz);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(Math.sin(a) * rz, Math.cos(a) * rx));
    mesh.setMatrixAt(i, m.compose(p, q, s));
  }
  mesh.frustumCulled = false;
  return mesh;
}

export const rad = THREE.MathUtils.degToRad;
