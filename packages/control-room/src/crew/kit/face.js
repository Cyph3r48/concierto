// "The viewfinder": the one face every crew member shares. A dark glossy rounded-rectangle visor bent
// onto the body, faint corner brackets, a tally light, and two glowing eye-dots drawn in a shader so
// they can blink, look, narrow, tilt into a worried look, or arch into a smile.
import * as THREE from 'three';

const EYE_VERT = /* glsl */`varying vec2 vP; uniform float uQuad;
  void main() { vP = (uv * 2.0 - 1.0) * uQuad; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
// p is in eye radii: the eye is a unit circle. open = vertical squash, tilt > 0 worried, tilt < 0 determined,
// lid = flat lid cut from the top, arch = smile crescent. d is a signed distance (negative inside).
const EYE_FRAG = /* glsl */`varying vec2 vP;
  uniform vec3 uColor; uniform float uOpen, uTilt, uLid, uArch, uSide, uGlow, uCatch;
  void main() {
    vec2 p = vP;
    // A taller capsule leaves the brow and blink silhouette legible at a distance.
    float open = max(uOpen, 0.06);
    p.y = sign(p.y) * max(abs(p.y) - 0.32 * open * (1.0 - uArch), 0.0);
    float d = (length(vec2(p.x, p.y / open)) - 1.0) * min(1.0, open + 0.35);
    float lidY = 1.0 - 2.0 * uLid;
    float lineY = lidY - uTilt * p.x * uSide;
    d = max(d, (p.y - lineY) * 0.8);
    if (uArch > 0.01) d = max(d, 1.0 - length(p - vec2(0.0, -uArch * 0.95)));
    float core = 1.0 - smoothstep(-0.03, 0.05, d);
    float halo = exp(-max(d, 0.0) * 2.4) * (1.0 - core);
    float cat = (1.0 - smoothstep(0.1, 0.2, length(p - vec2(-0.29, 0.36)))) * uCatch * core * step(0.35, uOpen);
    vec3 c = uColor * (core * 1.0 + halo * uGlow * 0.32) + vec3(1.0, 0.97, 0.9) * cat * 0.55;
    gl_FragColor = vec4(c, 1.0);
  }`;

const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4(), UP = new THREE.Vector3(0, 1, 0);
function orient(obj, n) {
  _z.set(...n).normalize(); _x.crossVectors(UP, _z).normalize(); _y.crossVectors(_z, _x);
  obj.quaternion.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}

// A squircle ring-mesh bent onto the body surface; scale s shrinks it, off lifts it off the skin.
function bentPlate(front, cy, w, h, off, { exp = 4.6, rings = 7, seg = 56 } = {}) {
  const pos = [], nor = [], uv = [], idx = [];
  const put = (x, y) => {
    const f = front(x, cy + y);
    pos.push(x + f.n[0] * off, cy + y + f.n[1] * off, f.z + f.n[2] * off); nor.push(...f.n);
    uv.push(x / w + 0.5, y / h + 0.5);
  };
  put(0, 0);
  for (let k = 1; k <= rings; k++) {
    const s = k / rings;
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
      put(Math.sign(c) * Math.abs(c) ** (2 / exp) * w / 2 * s, Math.sign(sn) * Math.abs(sn) ** (2 / exp) * h / 2 * s);
    }
  }
  for (let i = 0; i < seg; i++) idx.push(0, 1 + i, 1 + (i + 1) % seg);
  for (let k = 1; k < rings; k++) for (let i = 0; i < seg; i++) {
    const a = 1 + (k - 1) * seg + i, b = 1 + (k - 1) * seg + (i + 1) % seg, c = a + seg, d = b + seg;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function visorTextures(hue, aspect) {
  const W = 512, H = Math.round(512 / aspect);
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const a = mk(), ca = a.getContext('2d');     // glass: deep gradient with a soft diagonal sheen
  const g = ca.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#303054'); g.addColorStop(1, '#05070f');
  ca.fillStyle = g; ca.fillRect(0, 0, W, H);
  const sh = ca.createLinearGradient(0, 0, W, H * 0.9);
  sh.addColorStop(0.18, 'rgba(255,255,255,0)'); sh.addColorStop(0.3, 'rgba(255,255,255,0.10)'); sh.addColorStop(0.44, 'rgba(255,255,255,0)');
  ca.fillStyle = sh; ca.fillRect(0, 0, W, H);
  const b = mk(), cb = b.getContext('2d');     // brackets: the viewfinder corners, as an emissive map
  cb.fillStyle = '#000'; cb.fillRect(0, 0, W, H);
  cb.strokeStyle = hue; cb.lineWidth = 7; cb.lineCap = 'round'; cb.globalAlpha = 0.9;
  const m = 38, L = 54;
  for (const [x, y, sx, sy] of [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]]) {
    cb.beginPath(); cb.moveTo(x, y + sy * L); cb.lineTo(x, y); cb.lineTo(x + sx * L, y); cb.stroke();
  }
  const tex = (c, srgb) => { const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };
  return { map: tex(a, true), emissiveMap: tex(b, true) };
}

// f: { y, w, h, eyeDx, eyeR, eyeY, bezel } on a body shape. Returns the face group and its controls.
export function buildFace(f, shape, hue, bezelMat) {
  const group = new THREE.Group();
  const tex = visorTextures(hue, f.w / f.h);
  const visor = new THREE.Mesh(bentPlate(shape.front, f.y, f.w, f.h, 0.022),
    new THREE.MeshPhysicalMaterial({ color: 0xffffff, map: tex.map, roughness: 0.4, metalness: 0, clearcoat: 0.65, clearcoatRoughness: 0.35, specularIntensity: 0.5,
      emissive: new THREE.Color(hue), emissiveMap: tex.emissiveMap, emissiveIntensity: 0.55, envMapIntensity: 0.45 }));
  const bezel = new THREE.Mesh(bentPlate(shape.front, f.y, f.w * 1.1, f.h * 1.16, 0.012), bezelMat);
  group.add(bezel, visor);

  const eyeGeo = new THREE.PlaneGeometry(1, 1);
  const quad = 2.3;                                    // quad half-size in eye radii (room for the glow)
  const eyes = [-1, 1].map((side) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(hue) }, uOpen: { value: 1 }, uTilt: { value: 0 }, uLid: { value: 0 }, uArch: { value: 0 },
        uSide: { value: side }, uGlow: { value: 1 }, uCatch: { value: 1 }, uQuad: { value: quad } },
      vertexShader: EYE_VERT, fragmentShader: EYE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    const m = new THREE.Mesh(eyeGeo, mat); m.scale.setScalar(f.eyeR * quad * 2); m.renderOrder = 5; group.add(m);
    return m;
  });

  const tally = new THREE.Mesh(new THREE.CircleGeometry(f.eyeR * 0.3, 14), new THREE.MeshBasicMaterial({ color: hue, toneMapped: false }));
  group.add(tally);

  const place = (obj, x, y, off) => {
    const q = shape.front(x, y);
    obj.position.set(x + q.n[0] * off, y + q.n[1] * off, q.z + q.n[2] * off); orient(obj, q.n);
  };

  // look: { x, y } in -1..1 (eye shift inside the visor); e: { open, tilt, lid, arch, size, glow, color }
  function update(look, e) {
    const dx = f.eyeDx * e.size, ex = f.w * 0.16, ey = f.h * 0.24;
    eyes.forEach((eye, i) => {
      const side = i === 0 ? -1 : 1, u = eye.material.uniforms;
      u.uOpen.value = e.open; u.uTilt.value = e.tilt; u.uLid.value = e.lid; u.uArch.value = e.arch; u.uGlow.value = e.glow;
      u.uColor.value.copy(e.color);
      eye.scale.setScalar(f.eyeR * e.size * quad * 2);
      place(eye, side * dx + look.x * ex, f.y + f.eyeY + look.y * ey, 0.03);
    });
    place(tally, f.w * 0.5 - f.eyeR * 0.9, f.y + f.h * 0.5 - f.eyeR * 0.75, 0.03);
    tally.material.color.copy(e.tally);
  }
  return { group, update, eyes, tally, visor };
}
