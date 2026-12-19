// Surfaces for the crew: shell-texture fur, felt, clay and vinyl.
// Every surface is a stock three.js MeshPhysicalMaterial plus a small shader patch that adds
//   - a soft rim light (a Fresnel term added to the emissive, so each bot keeps its own edge glow),
//   - fine grain for felt and clay,
//   - strands for fur.
// Fur is drawn as SHELLS stacked copies of the same geometry, each pushed out a little further along
// its normal. One InstancedMesh with identical instance matrices does it in a single draw call, and
// gl_InstanceID says which shell a vertex belongs to. Shell 0 is the solid skin; the rest are
// alpha-tested strands.
import * as THREE from 'three';

const GLSL_COMMON = /* glsl */`
  float hash31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float vnoise(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y), f.z);
  }`;

function patch(mat, { fur = false, grain = 0 }) {
  const u = mat.userData.u = {
    uRim: { value: new THREE.Color(0, 0, 0) },       // rim colour already multiplied by its strength
    uRimPow: { value: 2.4 },
    uGrain: { value: grain },
    uTime: { value: 0 },
    uWind: { value: 0 },                              // 0..1 ruffle
    uFurLen: { value: 0.1 }, uFurDensity: { value: 36 }, uShells: { value: 1 },
    uRoot: { value: new THREE.Color() }, uTip: { value: new THREE.Color() },
    uGravity: { value: new THREE.Vector3(0, -0.1, 0) },
    uFace: { value: new THREE.Vector4(0, 0, 0, 0) },   // centre y, half width, half height of the shaved face patch (0 = none)
  };
  mat.customProgramCacheKey = () => `crew-${fur ? 'fur' : 'plain'}-${grain ? 'g' : ''}`;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vObj; varying float vLayer;
        uniform float uTime, uWind, uFurLen, uShells; uniform vec3 uGravity;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vObj = position; vLayer = 0.0;
        ${fur ? `
        float layer = float(gl_InstanceID) / max(uShells - 1.0, 1.0);
        vLayer = layer;
        vec3 ruffle = vec3(sin(position.y * 9.0 + uTime * 2.1 + position.z * 4.0), 0.0, cos(position.y * 8.0 + uTime * 1.7 + position.x * 4.0)) * (0.12 + 0.5 * uWind);
        transformed += (normal + uGravity + ruffle) * uFurLen * layer * (0.55 + 0.45 * layer);` : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${GLSL_COMMON}
        varying vec3 vObj; varying float vLayer;
        uniform vec3 uRim, uRoot, uTip; uniform float uRimPow, uGrain, uFurDensity; uniform vec4 uFace;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${fur ? `
        float strand = 1.0, h = 0.5;
        if (vLayer > 0.0) {
          vec3 q = mat3(0.6, 0.8, 0.0, -0.64, 0.48, 0.6, 0.48, -0.36, 0.8) * vObj * uFurDensity;
          vec3 cell = floor(q);
          h = hash31(cell);
          float reach = 0.82 + 0.18 * h;
          if (uFace.y > 0.0 && vObj.z > 0.0) {
            vec2 fq = abs((vObj.xy - vec2(0.0, uFace.x)) / uFace.yz);
            float fd = pow(pow(fq.x, 4.0) + pow(fq.y, 4.0), 0.25) - 1.0;
            reach *= smoothstep(0.02, 0.4, fd);
          }
          if (vLayer > reach) discard;
          vec3 jit = vec3(hash31(cell + 17.1), hash31(cell + 41.7), hash31(cell + 73.3)) - 0.5;
          float r = length(fract(q) - 0.5 - jit * 0.45) / 0.58;
          float width = 1.0 - 0.4 * vLayer / reach;
          strand = 1.0 - smoothstep(width * 0.6, width, r);
          if (strand < 0.05) discard;
          diffuseColor.a = strand;
        }
        float k = pow(vLayer, 0.75);
        vec3 fcol = mix(uRoot, uTip, k);
        fcol *= (0.9 + 0.2 * h) * (0.94 + 0.12 * vnoise(vObj * 5.0));
        diffuseColor.rgb *= fcol;` : ''}
        ${grain > 0 ? 'diffuseColor.rgb *= 1.0 - uGrain + 2.0 * uGrain * vnoise(vObj * 110.0);' : ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float rimF = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
          totalEmissiveRadiance += uRim * pow(rimF, uRimPow) ${fur ? '* (0.25 + 0.75 * vLayer)' : ''};
        }`);
  };
}

const col = (c) => new THREE.Color(c);

// kind: 'fur' | 'felt' | 'clay' | 'vinyl'. o: { color, tip, root, sheen, rim, ... }.
export function surface(kind, o = {}) {
  const base = col(o.color ?? '#cccccc');
  let m;
  if (kind === 'fur') {
    m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0,
      sheen: 0.55, sheenRoughness: 0.5, sheenColor: col(o.tip ?? base).lerp(col('#ffffff'), 0.2),
      alphaTest: 0.5, alphaToCoverage: true, envMapIntensity: 0.6 });
    patch(m, { fur: true });
    const u = m.userData.u;
    u.uRoot.value.copy(col(o.root ?? base).lerp(base, 0.45).multiplyScalar(0.82)); u.uTip.value.copy(col(o.tip ?? base).lerp(base, 0.4));
    u.uFurLen.value = o.len ?? 0.1; u.uFurDensity.value = o.density ?? 36;
    u.uRimPow.value = 2.0;
  } else if (kind === 'felt') {
    m = new THREE.MeshPhysicalMaterial({ color: base, roughness: 1, metalness: 0,
      sheen: 1, sheenRoughness: 0.6, sheenColor: base.clone().lerp(col('#ffffff'), 0.4), envMapIntensity: 0.5 });
    patch(m, { grain: o.grain ?? 0.07 });
  } else if (kind === 'clay') {
    m = new THREE.MeshPhysicalMaterial({ color: base, roughness: 0.62, metalness: 0,
      clearcoat: 0.18, clearcoatRoughness: 0.55, sheen: 0.4, sheenRoughness: 0.7, sheenColor: base.clone().lerp(col('#ffffff'), 0.5), envMapIntensity: 0.7 });
    patch(m, { grain: o.grain ?? 0.05 });
  } else {  // vinyl
    m = new THREE.MeshPhysicalMaterial({ color: base, roughness: 0.2, metalness: 0,
      clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.1, ior: 1.5, specularIntensity: 1 });
    patch(m, {});
  }
  if (o.vertexColors) m.vertexColors = true;
  m.userData.kind = kind;
  return m;
}

// A fur surface as drawn geometry: SHELLS copies in one draw call.
export function furMesh(geometry, material, shells) {
  material.userData.u.uShells.value = shells;
  const mesh = new THREE.InstancedMesh(geometry, material, shells);
  const I = new THREE.Matrix4();
  for (let i = 0; i < shells; i++) mesh.setMatrixAt(i, I);
  mesh.frustumCulled = false;
  return mesh;
}
