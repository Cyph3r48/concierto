import { buildStudio } from './studio.js';
// The stage: floor, the score (the filmstrip), the well (source clips) and the stage front (preview).
// It reads the model and draws the environment only; bots and their lights live in scene.js.
import * as THREE from 'three';
import { stripFrac } from './model.js';
import { STRIP, WELL, PANEL, LAYOUT } from './world.js';

export { STRIP, WELL, PANEL };

const SLICES = 600;
const FLIGHT = 0.18;                   // share of the final render one clip's flight lasts
const GOLD = new THREE.Color(1.0, 0.82, 0.5);
const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const LIGHTS = 7;

const floorFrag = /* glsl */`
  uniform vec3 uPos[${LIGHTS}]; uniform vec3 uCol[${LIGHTS}];
  varying vec3 vW;
  void main() {
    vec2 q = vW.xz * 1.25;
    vec2 g = abs(fract(q - 0.5) - 0.5) / fwidth(q);
    float line = 1.0 - min(min(g.x, g.y), 1.0);
    vec3 light = vec3(0.0);
    for (int i = 0; i < ${LIGHTS}; i++) { vec3 d = vW - uPos[i]; light += uCol[i] * exp(-dot(d.xz, d.xz) / (0.5 + uPos[i].y * 0.9)); }
    float far = exp(-length(vW.xz) * 0.035);
    vec3 col = vec3(0.023, 0.025, 0.061) * far + vec3(0.024, 0.02, 0.05) * line + light * (0.095 + line * 0.4);
    gl_FragColor = vec4(col, 1.0);
  }`;
const floorVert = /* glsl */`varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const panelFrag = /* glsl */`
  uniform sampler2D uTex; uniform float uFinal, uProxy, uRendering, uGain, uDone;
  varying vec2 vUv;
  void main() {
    vec3 img = texture2D(uTex, vec2(vUv.x, 0.5)).rgb * (0.55 + 0.6 * smoothstep(0.0, 1.0, vUv.y));
    float vig = smoothstep(0.85, 0.25, length((vUv - 0.5) * vec2(1.0, 1.4)));
    float fin = step(vUv.x, uFinal), prox = step(vUv.x, uProxy) * 0.16;
    vec3 col = img * 3.2 * vig * max(fin * (0.75 + 0.35 * uDone), prox);
    col += vec3(1.0, 0.85, 0.65) * exp(-abs(vUv.x - uFinal) * 120.0) * uRendering * 0.7;
    col += vec3(0.021, 0.022, 0.05);
    gl_FragColor = vec4(col, 1.0);
  }`;

// Muted "footage" colours, stable per source second, so the strip reads as frames of a video.
function footage(src, out) {
  const scene = Math.floor(src / 9.5);
  const h = (Math.sin(scene * 12.9898) * 43758.5453) % 1;
  const tones = [[0.30, 0.34, 0.42], [0.46, 0.36, 0.30], [0.24, 0.30, 0.34], [0.38, 0.40, 0.44], [0.30, 0.27, 0.36]];
  const t = tones[Math.floor(Math.abs(h) * tones.length)];
  const k = 0.34 + 0.04 * Math.sin(src * 0.8) + 0.05 * Math.sin(src * 0.23);
  return out.setRGB(t[0] * k, t[1] * k, t[2] * k);
}

export class Stage {
  constructor(scene) {
    this.group = new THREE.Group(); scene.add(this.group);
    this.floorU = { uPos: { value: Array.from({ length: LIGHTS }, () => new THREE.Vector3(0, -99, 0)) }, uCol: { value: Array.from({ length: LIGHTS }, () => new THREE.Color(0, 0, 0)) } };
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 50), new THREE.ShaderMaterial({ uniforms: this.floorU, vertexShader: floorVert, fragmentShader: floorFrag }));
    floor.rotation.x = -Math.PI / 2; this.group.add(floor);

    // The director's riser: a low dark podium behind the crew, with a faint lit edge.
    this.riser = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#252342', roughness: 0.75, metalness: 0, envMapIntensity: 0.3 }));
    this.riser.add(new THREE.LineSegments(new THREE.EdgesGeometry(this.riser.geometry), new THREE.LineBasicMaterial({ color: 0xb79bff, transparent: true, opacity: 0.55 })));
    this.group.add(this.riser);
    this.setLayout(LAYOUT);

    // The score: one instanced quad per half-second of source.
    this.slices = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), SLICES);
    this.slices.frustumCulled = false;
    this.sliceColor = Array.from({ length: SLICES }, () => new THREE.Color());
    this.group.add(this.slices);
    this.layoutCache = new Map();
    this.dur = -1;

    // The well: a soft column of source clip thumbnails.
    // The finale: one tile per clip lifts off the strip and flies into the preview as the final render passes it.
    this.flyers = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide }), 64);
    this.flyers.count = 0; this.flyers.frustumCulled = false;
    this.group.add(this.flyers);

    this.thumbs = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.7, 0.7), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), 8);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 8; i++) {
      m.makeRotationY(0.35).setPosition(WELL.x + (i % 2 ? 0.14 : -0.14), WELL.y0 + i * (WELL.y1 - WELL.y0) / 7, WELL.z - 0.2 + (i % 3) * 0.15);
      this.thumbs.setMatrixAt(i, m); this.thumbs.setColorAt(i, new THREE.Color(0.1, 0.1, 0.1));
    }
    this.group.add(this.thumbs);

    // The stage front: an empty frame that fills as renders complete.
    this.texData = new Uint8Array(256 * 4);
    this.tex = new THREE.DataTexture(this.texData, 256, 1); this.tex.needsUpdate = true;
    this.panelU = { uTex: { value: this.tex }, uFinal: { value: 0 }, uProxy: { value: 0 }, uRendering: { value: 0 }, uGain: { value: 0 }, uDone: { value: 0 } };
    const pg = new THREE.PlaneGeometry(PANEL.w, PANEL.h);
    this.panel = new THREE.Mesh(pg, new THREE.ShaderMaterial({ uniforms: this.panelU, vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`, fragmentShader: panelFrag }));
    this.panel.position.set(PANEL.x, PANEL.y, PANEL.z); this.panel.rotation.y = -0.16;
    this.frameMat = new THREE.LineBasicMaterial({ color: 0x000000, blending: THREE.AdditiveBlending, transparent: true, toneMapped: false });
    this.panel.add(new THREE.LineSegments(new THREE.EdgesGeometry(pg), this.frameMat));
    this.group.add(this.panel);
    this.meters = buildStudio(this.group, this.panel);
    this.panel.updateMatrixWorld();
    this.texVersion = null; this.dropVersion = null;
  }

  // Per-slice strip fraction and kept flag under one layout (null = the uncut source).
  cache(L, duration) {
    const key = L ? L.version : 'src';
    let c = this.layoutCache.get(key);
    if (!c) {
      const f = new Float32Array(SLICES), kept = new Uint8Array(SLICES), uc = new Float32Array(SLICES);
      for (let i = 0; i < SLICES; i++) {
        const src = (i + 0.5) * duration / SLICES, r = stripFrac(src, L, duration); f[i] = r.f; kept[i] = r.kept ? 1 : 0;
        const k = L && L.clips.find((x) => src >= x.srcIn && src <= x.srcOut);
        uc[i] = k ? (k.tlIn + (k.srcOut - k.srcIn) / 2) / L.total : r.f;     // the centre of the clip this slice belongs to
      }
      const tiles = L ? L.clips.map((k) => ({ u: (k.tlIn + (k.srcOut - k.srcIn) / 2) / L.total, w: STRIP.W * (k.srcOut - k.srcIn) / L.total, src: (k.srcIn + k.srcOut) / 2 })) : [];
      c = { f, kept, uc, tiles, w: STRIP.W * (duration / SLICES) / (L ? L.total : duration) };
      this.layoutCache.set(key, c);
    }
    return c;
  }

  // The director's podium follows the bot's size (it is the one prop in the crew's own scale).
  setLayout(L) {
    const r = L.riser;
    this.riser.scale.set(r.w, r.h, r.d); this.riser.position.set(r.x, r.h / 2, r.z);
  }

  panelPos(out) { return out.set(PANEL.x, PANEL.y, PANEL.z); }

  // fx: { sparks, now, gain, reduced }. Emits the dropped-footage and the finale's frame stream.
  update(s, fx) {
    const { now, gain } = fx;
    this.meters(gain, fx.reduced || s.doneAt != null || s.stopped ? 0 : now * 2);
    if (this.dur !== s.duration) { this.dur = s.duration; this.layoutCache.clear(); for (let i = 0; i < SLICES; i++) footage((i + 0.5) * s.duration / SLICES, this.sliceColor[i]); }
    const cur = this.cache(s.layout, s.duration), prev = this.cache(s.prevLayout, s.duration);
    const m = s.layout ? Math.min(1, Math.max(0, (now - s.layoutT) / 1.6)) : 1;
    const e = m * m * (3 - 2 * m);
    const final = s.render.kind === 'final' ? s.render.progress : 0;
    const q = final * (1 + FLIGHT);          // each clip's flight takes FLIGHT of the render, and lands as the panel reaches it
    const touch = fx.touch ?? [];
    const mat = new THREE.Matrix4(), col = new THREE.Color(), p = new THREE.Vector3(), a = new THREE.Vector3(), c = new THREE.Vector3(), b = new THREE.Vector3();
    const lift = 0.62 + 0.3 * gain;
    const emitDrop = s.layout && this.dropVersion !== s.layout.version && !fx.reduced;
    if (s.layout) this.dropVersion = s.layout.version;
    for (let i = 0; i < SLICES; i++) {
      const kp = prev.kept[i], kn = cur.kept[i];
      let x = (prev.f[i] + (cur.f[i] - prev.f[i]) * e - 0.5) * STRIP.W;
      let w = (kp ? prev.w : 0) + ((kn ? cur.w : 0) - (kp ? prev.w : 0)) * e;
      let y = STRIP.y, k = lift;
      if (kp && !kn) { y -= 1.2 * e * e; k *= 1 - e; w = prev.w * (1 - 0.5 * e); }
      if (!kp && !kn) k = 0;
      // Finale: the frame lifts off with its clip and leaves a ghost behind.
      if (kn && final > 0) k *= 1 - 0.7 * smooth(fx.reduced ? (final >= cur.uc[i] ? 1 : 0) : (q - cur.uc[i]) / FLIGHT);
      mat.makeScale(k > 0.01 ? Math.max(1e-4, w > 0.06 ? w * 0.94 : w * 1.02) : 0, STRIP.h, 1).setPosition(x, y, 0);
      this.slices.setMatrixAt(i, mat);
      col.copy(this.sliceColor[i]).multiplyScalar(k);
      // A working bot lights the frames under it in its own hue, so it visibly touches the edit.
      if (k > 0.01) for (const tc of touch) { const dx = x - tc.x, f = tc.k * (0.2 + 0.25 * gain) * Math.exp(-dx * dx / 2.4); if (f > 0.002) col.r += tc.color.r * f, col.g += tc.color.g * f, col.b += tc.color.b * f; }
      this.slices.setColorAt(i, col);
      // Removed footage drops away: a few motes fall with it.
      if (emitDrop && kp && !kn && i % 6 === 0) {
        a.set(x, STRIP.y, 0); c.set(x, STRIP.y - 0.3, 0.2); b.set(x + (Math.random() - 0.5) * 0.4, 0.05, 0.3);
        fx.sparks.emit(a, c, b, now, 1.2 + Math.random() * 0.6, 0.22, col.setRGB(0.5, 0.75, 1.0));
      }
    }
    this.slices.instanceMatrix.needsUpdate = true; this.slices.instanceColor.needsUpdate = true;
    this.fly(cur, q, now, fx);

    // The well lights up where the archivist's scan passes.
    const arch = s.bots.archivist, ay = fx.scanY;
    for (let i = 0; i < 8; i++) {
      const ty = WELL.y0 + i * (WELL.y1 - WELL.y0) / 7;
      const scan = arch.state === 'working' ? Math.exp(-((ty - ay) ** 2) / 0.12) : 0;
      this.thumbs.setColorAt(i, footage(i * 37, col).multiplyScalar(0.7 + 0.3 * gain + 1.8 * scan));
    }
    this.thumbs.instanceColor.needsUpdate = true;

    // The panel shows the cut, in timeline order, revealed by the final render.
    const v = s.layout ? s.layout.version : 'src';
    if (this.texVersion !== v) {
      this.texVersion = v;
      for (let j = 0; j < 256; j++) {
        const f = (j + 0.5) / 256;
        let best = 0, bd = 9;
        for (let i = 0; i < SLICES; i++) if (cur.kept[i] && Math.abs(cur.f[i] - f) < bd) { bd = Math.abs(cur.f[i] - f); best = i; }
        const sc = this.sliceColor[best];
        this.texData.set([sc.r * 255, sc.g * 255, sc.b * 255, 255], j * 4);
      }
      this.tex.needsUpdate = true;
    }
    const r = s.render;
    // The panel fills as clips land (not as the render number rises), so the fill has a visible cause.
    this.panelU.uFinal.value = r.kind !== 'final' ? 0 : fx.reduced ? r.progress : Math.min(1, Math.max(0, r.progress * (1 + FLIGHT) - FLIGHT));
    this.panelU.uProxy.value = r.kind === 'proxy' ? r.progress : s.finalT != null ? 1 : 0;
    this.panelU.uRendering.value = r.kind === 'final' && r.progress < 1 ? 1 : 0;
    this.panelU.uDone.value = s.doneAt != null ? 1 : 0;
    this.frameMat.color.setRGB(1, 0.9, 0.75).multiplyScalar(0.25 + 0.5 * gain + (r.kind && r.progress < 1 ? 0.4 : 0));
  }

  // Clip tiles in flight: a short hop from the strip to the clip's place in the preview. Light on purpose:
  // no trails, one additive quad per clip, shrinking and warming to gold as it lands.
  fly(cur, q, now, fx) {
    let n = 0;
    const m = new THREE.Matrix4(), col = new THREE.Color(), p = new THREE.Vector3(), sc = new THREE.Vector3(), qt = new THREE.Quaternion();
    if (!fx.reduced && q > 0) for (const c of cur.tiles) {
      const fl = (q - c.u) / FLIGHT;
      if (fl <= 0 || fl >= 1 || n >= 64) continue;
      const e = smooth(fl);
      this.panel.localToWorld(p.set((c.u - 0.5) * PANEL.w * 0.8, 0, 0.03));
      const x = (c.u - 0.5) * STRIP.W, sx = x + (p.x - x) * e, sy = STRIP.y + (p.y - STRIP.y) * e + 0.7 * 4 * e * (1 - e), sz = 0.05 + (p.z - 0.05) * e;
      const shrink = 1 - 0.7 * e;
      footage(c.src, col).multiplyScalar(1.4).lerp(GOLD, 0.3 * e).multiplyScalar(1 - 0.5 * e);
      this.flyers.setMatrixAt(n, m.compose(p.set(sx, sy, sz), qt.identity(), sc.set(Math.max(0.12, c.w * 0.94) * shrink, STRIP.h * shrink, 1)));
      this.flyers.setColorAt(n, col);
      n++;
    }
    this.flyers.count = n;
    this.flyers.instanceMatrix.needsUpdate = true;
    if (this.flyers.instanceColor) this.flyers.instanceColor.needsUpdate = true;
  }

  // Up to 7 light pools on the floor: the bots and the panel.
  setLights(list) {
    for (let i = 0; i < LIGHTS; i++) {
      const l = list[i];
      if (l) { this.floorU.uPos.value[i].copy(l.pos); this.floorU.uCol.value[i].copy(l.color); }
      else this.floorU.uCol.value[i].setRGB(0, 0, 0);
    }
  }
}
