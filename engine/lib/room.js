// A room for a film: what a 3D interior needs on top of layer() (gl.js). Own code of motion-film; the heavy parts are shared
// modules copied byte for byte from cinematic-deck (engine/shared.json): surfaces, scene-light, floor-reflection, figure, wardrobe.
//   import { layer, THREE } from './lib/gl.js';
//   import { room, make, mergeStatic, figure, LOOKS } from './lib/room.js';
//   const L = await layer(root, { bg: '#e9dcc6' });           // opaque: the passes below write alpha 1
//   L.scene.add(...); mergeStatic(set);                        // grain of wood follows each board, few draw calls
//   room(L, { floor: 0.5, ao: 0.85 });                         // after layer(), once
// Everything is a function of the frame: no clock, no unseeded noise, no history.
import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { createFloorReflection } from './floor-reflection.js';

export { make, surface, materials } from './surfaces.js';
export { mergeStatic, grain, envFrom, lightVolume, mirrorFloor, surf } from './scene-light.js';
import { figure as sculpted } from './figure.js';
export { SKINS } from './figure.js';
export * from './wardrobe.js';
/** figure() with a pose that has no memory: reach() inside reads the breath (torso.scale) of the frame drawn before it, so a
 *  reaching arm depended on render order. The second call sees the breath of its own frame. Drop it once the original is fixed. */
export const figure = (look) => { const who = sculpted(look), once = who.pose; who.pose = (a) => { once(a); if (a?.reach) once(a); }; return who; };

// GTAOPass fills its noise from Math.random: every browser gets its own, and a parallel render joins chunks from four
// browsers. seeded: false keeps the stock behaviour (only to demonstrate the defect).
class SeededGTAO extends GTAOPass {
  _generateNoise(size = 64) {
    if (SeededGTAO.stock) return super._generateNoise(size);
    const s = new SimplexNoise({ random: C.mulberry32(20261225) }), d = new Uint8Array(size * size * 4);
    for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) [[i, j], [i + size, j], [i, j + size], [i + size, j + size]].forEach(([x, y], k) => { d[(i * size + j) * 4 + k] = (s.noise(x, y) * 0.5 + 0.5) * 255; });
    const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat, THREE.UnsignedByteType); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.needsUpdate = true; return t;
  }
}

// Shading in corners and under objects. The joining formula is that of show-look.js in cinematic-deck: smoothed along the depth
// map, fades with distance, a light or coloured surface is shaded with its own colour instead of grey.
class CornerPass extends Pass {
  constructor(camera, { ao, radius, fade, samples }) {
    super('CornerPass'); this.needsDepthTexture = true; this.cam = camera; this.o = { radius, samples };
    this.fullscreenMaterial = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
      uniforms: { tSrc: { value: null }, tAO: { value: null }, tDepth: { value: null }, uNear: { value: 0.1 }, uFar: { value: 100 }, uK: { value: ao }, uFade: { value: new THREE.Vector2(...fade) }, uRes: { value: new THREE.Vector2(1, 1) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 1., 1.); }',
      fragmentShader: /* glsl */`varying vec2 vUv; uniform sampler2D tSrc, tAO; uniform highp sampler2D tDepth; uniform float uNear, uFar, uK; uniform vec2 uFade, uRes;
        float vz(vec2 p){ return uNear * uFar / (uFar - texture2D(tDepth, p).x * (uFar - uNear)); }
        void main(){ vec4 src = texture2D(tSrc, vUv); vec3 c = src.rgb; float z = vz(vUv), k = uK * (1. - smoothstep(uFade.x, uFade.y, z));
          if (k > .002) { float a = 0., w = 0.; vec2 o = 1.4 / uRes;
            for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 q = vUv + vec2(x, y) * o; float g = exp(-abs(vz(q) - z) / (z * .006 + .01)) + 1e-4; a += texture2D(tAO, q).r * g; w += g; }
            a = mix(1., a / w, k); vec3 own = clamp(c, 0., 1.) * .62; c *= a / (1. - own * (1. - a)); }
          gl_FragColor = vec4(c, src.a); }` });
  }
  setDepthTexture(t) { this.depth = t; this.fullscreenMaterial.uniforms.tDepth.value = t; if (this.g && t) this.g.setGBuffer(t); }
  setSize(w, h) {
    this.fullscreenMaterial.uniforms.uRes.value.set(w, h);
    if (this.g) { this.g.setSize(w, h); return; }
    const g = this.g = new SeededGTAO(new THREE.Scene(), this.cam, w, h); g.output = GTAOPass.OUTPUT.Off;
    g.updateGtaoMaterial({ radius: this.o.radius, distanceExponent: 1.4, thickness: 1.2, scale: 1, samples: this.o.samples, distanceFallOff: 1 });
    g.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 16 });
    if (this.depth) g.setGBuffer(this.depth);
  }
  render(renderer, input, output) {
    const u = this.fullscreenMaterial.uniforms, au = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
    this.g.camera = this.cam; this.g.render(renderer, null, input); renderer.shadowMap.autoUpdate = au;
    u.tSrc.value = input.texture; u.tAO.value = this.g.pdRenderTarget.texture; u.uNear.value = this.cam.near; u.uFar.value = this.cam.far;
    renderer.setRenderTarget(output); renderer.render(this.scene, this.camera);
  }
}
class FloorPass extends Pass {
  constructor(camera, o) { super('FloorPass'); this.needsDepthTexture = true; this.cam = camera; this.o = o; }
  initialize(renderer) { this.r = createFloorReflection(renderer); }
  setDepthTexture(t) { this.depth = t; }
  render(renderer, input, output) { this.r.render({ color: input.texture, depth: this.depth, camera: this.cam, target: output, ...this.o }); }
}

/** floor 0..1 reflection of a horizontal floor at floorY (0 = off; keep 0 outdoors) · ao 0..1 shading in corners (0 = off).
 *  Returns { floor, corner }: floor.o.strength and corner.fullscreenMaterial.uniforms.uK can be set inside L.frame. */
export function room(L, { floor = 0.5, floorY = 0, reach = 4.2, ao = 0.85, aoRadius = 0.5, aoFade = [30, 55], samples = 24, seeded = true } = {}) {
  if (L.scene.background == null && L.renderer.getClearAlpha() < 1) throw new Error('room(): the layer needs an opaque bg');
  SeededGTAO.stock = !seeded; const out = {}; let at = 1;                                  // right after the RenderPass, before depth of field, bloom and tone
  if (floor > 0) L.composer.addPass(out.floor = new FloorPass(L.camera, { strength: floor, floorY, reach }), at++);
  if (ao > 0) L.composer.addPass(out.corner = new CornerPass(L.camera, { ao, radius: aoRadius, fade: aoFade, samples }), at++);
  return out;
}

/** Metres walked t seconds after the first step: soft start and stop. The step phase for figure.pose is metres / 0.6 * Math.PI, or the feet slide. */
export const walked = (t, metres, seconds) => { t = Math.min(1, Math.max(0, t / seconds)); return metres * (t < 0.12 ? t * t / 0.24 : t > 0.88 ? 0.88 - (1 - t) ** 2 / 0.24 : t - 0.06) / 0.88; };
/** Seconds at which each foot takes the weight on walked(metres, seconds): the knee is straight at phase PI - 0.6 of every step. */
export const footfalls = (metres, seconds) => { const l = []; for (let m = 0.6 * (1 - 0.6 / Math.PI); m < metres; m += 0.6) l.push(m); return crossings((t) => walked(t, metres, seconds), l, seconds); };
/** Seconds at which a motion f(t) passes each level: the second of a step or a landing, for timeline.json "sfx". */
export const crossings = (f, levels, dur, n = 2000) => levels.flatMap((l) => { for (let i = 1, a = f(0) - l; i <= n; i++) { const t = i / n * dur, b = f(t) - l; if (a * b < 0 || (b === 0 && a !== 0)) return [t - dur / n * Math.abs(b) / (Math.abs(a) + Math.abs(b))]; a = b; } return []; });
