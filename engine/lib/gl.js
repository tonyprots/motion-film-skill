// WebGL layer for motion-film: three.js + pmndrs/postprocessing, driven only by seek(t).
// Load it from a module next to film.js (film/gl.js), never from film.js itself:
//
//   <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js",
//     "three/addons/":"/node_modules/three/examples/jsm/","postprocessing":"/node_modules/postprocessing/build/index.js"}}</script>
//   <script type="module" src="gl.js"></script>                 (after film.js; timeline.json "webgl": true)
//
//   // film/gl.js
//   import { layer, THREE } from './lib/gl.js';
//   const L = await layer(document.querySelector('[data-scene="hero"]'), { bloom: 0.5, dof: {} });   // dof: autofocus on the origin
//   const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(1, 0.3, 256, 48), L.physical({ color: '#2d5bff' }));
//   L.scene.add(knot);
//   L.frame((t, b) => { knot.rotation.y = C.sp(t, 'hero') * Math.PI; L.camera.position.z = 6 - C.seg(t, 'hero', 'hero_end') });
//   C.glDone();                                                   // frame 0 waits for this
//
// Contract (lab 2026-10-06, M1): the same t gives the same pixels in any order, after any other frame, and across
// parallel workers, on ANGLE Metal and on SwiftShader. What keeps it so:
// - every frame is rendered whole from t: composer.render(0), effect time = t, no clock, no accumulation buffers;
// - preserveDrawingBuffer so the screenshot reads this frame; no TAA, no temporal effects, no Math.random without a seed;
// - render with --gpu (timeline "webgl": true does it): ~95 ms a frame on Metal vs ~1.4 s on SwiftShader.
//   Metal and SwiftShader pixels differ, so one backend for the whole film.
// Grain is not here: use timeline "finish".grain (absolute-frame grain after motion blur).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer, RenderPass, EffectPass, Effect, BlendFunction, KawaseBlurPass, KernelSize, BloomEffect, VignetteEffect, ToneMappingEffect, ToneMappingMode, DepthOfFieldEffect } from 'postprocessing';

export { THREE };
export { world, sea, pass, GLSL } from './world.js';     // sky, sun, haze, clouds, sea, procedural passes (lib/world.js)
export { materialCut, card, MATERIAL_TIMING } from './material.js';   // a frame that tears, folds or slams; printed cards (lib/material.js)
export { tree, starfield } from './setpieces.js';   // a growing tree, a universe to fly through (lib/setpieces.js)

/**
 * A full-frame WebGL layer inside `parent` (a scene root or any element). Options:
 *   fov 35 · bg null (transparent: the DOM shows through) or a colour · env 'room' | 'assets/3d/x.hdr' · envIntensity 1
 *   tone 'neutral' (lit 3D: soft highlights) | 'none' (flat 2D and exact brand colours: neutral maps white to 240/255 and
 *     dulls the accent) | 'agx' | 'aces'
 *   bloom 0 (additive, threshold 0.85: light on a DARK ground; on a light ground it washes the frame out — use glow)
 *   glow 0 | { strength 0.8, size 'large', color } — a soft halo of the layer's own content laid UNDER it, for a light ground:
 *     the DOM seen through a transparent layer (bg null) or the layer's own bg colour; it never brightens the ground.
 *     A number = strength. color (e.g. the accent) tints the halo by coverage instead of blurring the
 *     content's own colours — dark ink blurred over a light ground reads as grey haze. Draw the ground with bg, not with a full-frame mesh: the halo goes between the two.
 *   vignette 0 (darkness 0.2–0.4)
 *   dof null | { focus, target, range 1, bokeh 2.5 } — world units, like the scene: focus = distance from the camera;
 *     target = a THREE.Vector3 to keep sharp as the camera moves; neither → autofocus on the origin. Per frame:
 *     L.dof.target.set(…) or L.dof.cocMaterial.focusDistance = d (a focus pull).
 *   msaa 4 · z (CSS z-index inside parent; 0 = under the scene's DOM children, raise it to draw over them)
 * Returns { scene, camera, renderer, composer, dof, frame(fn), late(fn), physical(props), gltf(url), texture(url), render(t, b) }.
 */
export async function layer(parent, o = {}) {
  const W = C.W, H = C.H;
  const groundFx = o.glow && o.bg != null;   // glow over an opaque bg: render transparent, lay the bg in after the halo
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: o.bg == null || groundFx, preserveDrawingBuffer: true, powerPreference: 'high-performance', stencil: false, depth: false });
  renderer.setPixelRatio(1); renderer.setSize(W, H, false);
  Object.assign(renderer.domElement.style, { position: 'absolute', left: 0, top: 0, width: W + 'px', height: H + 'px', zIndex: o.z ?? 0, pointerEvents: 'none' });
  parent.prepend(renderer.domElement);
  renderer.setClearColor(o.bg == null || groundFx ? 0x000000 : new THREE.Color(o.bg), o.bg == null || groundFx ? 0 : 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(o.fov ?? 35, W / H, 0.1, 200);
  camera.position.set(0, 0, 6);
  const pmrem = new THREE.PMREMGenerator(renderer);
  if (!o.env || o.env === 'room') scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  else { const hdr = await new RGBELoader().loadAsync('../' + o.env); scene.environment = pmrem.fromEquirectangular(hdr).texture; hdr.dispose(); }
  scene.environmentIntensity = o.envIntensity ?? 1;

  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: o.msaa ?? 4, alpha: o.bg == null || groundFx });
  composer.addPass(new RenderPass(scene, camera));
  const fx = [];
  let dof = null;
  if (o.dof) {
    // postprocessing 6.x takes focusDistance / focusRange in WORLD units (a 0..1 depth value would focus 2 cm from the lens)
    dof = new DepthOfFieldEffect(camera, { focusDistance: o.dof.focus ?? camera.position.length(), focusRange: o.dof.range ?? 1, bokehScale: o.dof.bokeh ?? 2.5 });
    if (o.dof.focus == null) dof.target = o.dof.target || new THREE.Vector3(0, 0, 0);
    fx.push(dof);
  }
  if (o.glow) fx.push(new GlowUnder({ ...(typeof o.glow === 'number' ? { strength: o.glow } : o.glow), ground: groundFx ? o.bg : null }));
  if (o.bloom) fx.push(new BloomEffect({ intensity: o.bloom, luminanceThreshold: o.bloomThreshold ?? 0.85, mipmapBlur: true }));
  if (o.vignette) fx.push(new VignetteEffect({ darkness: o.vignette }));
  const tone = o.tone || 'neutral';
  if (tone !== 'none') fx.push(new ToneMappingEffect({ mode: { agx: ToneMappingMode.AGX, aces: ToneMappingMode.ACES_FILMIC, neutral: ToneMappingMode.NEUTRAL }[tone] }));
  const pass = new EffectPass(camera, ...fx);
  composer.addPass(pass);

  const fns = [], lates = [];
  const L = {
    scene, camera, renderer, composer, dof,
    /** per-frame update: fn(t, beat) sets every animated value from t. Return false to skip rendering (layer hidden). */
    frame: (fn) => fns.push(fn),
    /** runs after every frame fn, right before rendering: kits (world, sea) read the camera and parameters set this frame */
    late: (fn) => lates.push(fn),
    physical: (p) => new THREE.MeshPhysicalMaterial({ roughness: 0.25, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.1, ...p }),
    gltf: async (url) => (await new GLTFLoader().loadAsync('../' + url)).scene,
    /** a real screenshot as a texture (device screens, floating UI cards) */
    // a plate (C.plate) does not exist on the very first --plates pass, which renders the film to make it: a loud magenta
    // stand-in then, so the pass can run; any other missing file still fails the film
    texture: async (url) => {
      const tx = await new THREE.TextureLoader().loadAsync('../' + url).catch((e) => {
        if (!/assets\/plates\//.test(url)) throw e;
        console.error(`texture: plate ${url} is missing — add it to timeline.json "plates" and render with --plates`);
        const m = new THREE.DataTexture(new Uint8Array([255, 0, 255, 255]), 1, 1); m.needsUpdate = true; return m;
      });
      tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 8; return tx;
    },
    render(t, b) {
      if (fns.map((fn) => fn(t, b)).includes(false)) return;
      for (const fn of lates) fn(t, b);
      if (pass.fullscreenMaterial && 'time' in pass.fullscreenMaterial) pass.fullscreenMaterial.time = t;   // f(t), never accumulated
      composer.render(0);
    },
  };
  C.hooks.after.push((t, b) => L.render(t, b));
  return L;
}

// Halo for a light ground: a blur of the layer itself, composited UNDER it in premultiplied space
// (out = in + (1 − in.a) · blur), so the halo only fills transparent pixels and the DOM ground stays its own colour.
// With ground (the layer's bg colour) the result is then laid over that colour and comes out opaque.
class GlowUnder extends Effect {
  constructor({ strength = 0.8, size = 'large', ground = null, color = null } = {}) {
    const G = ground == null ? null : new THREE.Color(ground);   // linear, like the buffer
    const T = color == null ? null : new THREE.Color(color);
    super('GlowUnder', `uniform sampler2D glowMap; uniform float strength; uniform vec3 ground, tint; uniform float hasGround, hasTint;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec4 g = min(texture2D(glowMap, uv) * strength, vec4(1.0));
        if (hasTint > 0.5) g = vec4(tint * g.a, g.a);
        vec4 c = inputColor + (1.0 - inputColor.a) * g;
        outputColor = hasGround > 0.5 ? vec4(c.rgb + (1.0 - c.a) * ground, 1.0) : c; }`,
    { blendFunction: BlendFunction.SRC, uniforms: new Map([['glowMap', new THREE.Uniform(null)], ['strength', new THREE.Uniform(strength)],
      ['ground', new THREE.Uniform(G || new THREE.Color(0))], ['hasGround', new THREE.Uniform(G ? 1 : 0)],
      ['tint', new THREE.Uniform(T || new THREE.Color(0))], ['hasTint', new THREE.Uniform(T ? 1 : 0)]]) });
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.blur = new KawaseBlurPass({ kernelSize: KernelSize[String(size).toUpperCase()] ?? KernelSize.LARGE });
    this.uniforms.get('glowMap').value = this.rt.texture;
  }
  update(renderer, inputBuffer) { this.blur.render(renderer, inputBuffer, this.rt); }
  setSize(w, h) { this.rt.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1)); this.blur.setSize(w, h); }
}

/**
 * A living background: a soft mesh gradient from brand colours, slowly warped by seeded noise, f(t) only.
 * colors: 3–5 CSS colours; the first is the ground, the rest are soft lights over it (keep them tonal: one accent +
 * neutrals; blue-to-purple washes read as stock). Options: radius 0.45 (light size, frame heights), seed.
 * More options: speed 0.05 (very slow), scale 1.4, z -1. Grain comes from timeline "finish".grain, not from here.
 */
export function meshBackground(parent, colors, o = {}) {
  const W = C.W, H = C.H;
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, alpha: false, depth: false, stencil: false });
  renderer.setPixelRatio(1); renderer.setSize(W, H, false);
  Object.assign(renderer.domElement.style, { position: 'absolute', left: 0, top: 0, width: W + 'px', height: H + 'px', zIndex: o.z ?? -1, pointerEvents: 'none' });
  parent.prepend(renderer.domElement);
  const cols = colors.map((c) => new THREE.Color(c));
  while (cols.length < 5) cols.push(cols[cols.length % colors.length].clone());
  const rnd = C.mulberry32(o.seed ?? 3);
  const pts = cols.map((_, i) => new THREE.Vector2((i % 2 ? 0.2 : 0.65) + 0.25 * rnd(), (i < 3 ? 0.2 : 0.6) + 0.25 * rnd()));   // spread over the frame
  const mat = new THREE.ShaderMaterial({
    uniforms: { t: { value: 0 }, aspect: { value: W / H }, cols: { value: cols }, pts: { value: pts }, scale: { value: o.scale ?? 1.4 }, radius: { value: o.radius ?? 0.45 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      precision highp float; varying vec2 vUv; uniform float t, aspect, scale, radius; uniform vec3 cols[5]; uniform vec2 pts[5];
      vec2 hash(vec2 p){ p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return -1.0 + 2.0 * fract(sin(p) * 43758.5453); }
      float noise(vec2 p){ vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
        return mix(mix(dot(hash(i), f), dot(hash(i + vec2(1, 0)), f - vec2(1, 0)), u.x), mix(dot(hash(i + vec2(0, 1)), f - vec2(0, 1)), dot(hash(i + vec2(1, 1)), f - vec2(1, 1)), u.x), u.y); }
      void main(){
        vec2 p = vUv; p.x *= aspect;
        vec2 w = p + 0.18 * vec2(noise(p * scale + t), noise(p * scale - t + 7.0));
        vec3 c = cols[0];                                   // the first colour is the ground, the others are soft lights over it
        for (int i = 1; i < 5; i++) { vec2 q = pts[i] + 0.12 * vec2(sin(t * 0.9 + float(i) * 1.7), cos(t * 0.7 + float(i) * 2.3)); q.x *= aspect;
          float d = distance(w, q); c = mix(c, cols[i], 0.8 * exp(-d * d / (radius * radius))); }
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  mat.toneMapped = false;
  const scene = new THREE.Scene(), cam = new THREE.Camera();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const speed = o.speed ?? 0.05;
  C.hooks.after.push((t) => { mat.uniforms.t.value = t * speed * 6.2832; renderer.render(scene, cam); });
  return { renderer, material: mat };
}

/**
 * A still PHOTO with 2.5D depth: pixels shift by their depth as the camera moves (scripts/vision.py depth makes the map).
 * Photos of people, products, places only — on a UI screenshot or text, parallax tears straight edges (vision.py refuses them).
 *   await depthPhoto(parent, 'assets/shots/cup.jpg', 'assets/shots/cup.depth.png', { move: (t) => ({ z: C.seg(t, 'end', 'done') }) })
 * move(t) → {x, y, z}: sideways drift and push-in, each −1..1 (z 1 = the full push). Options: amount 0.02 (the largest shift,
 * as a share of the frame — keep ≤ 0.03), focus 0.5 (the depth that stays put: 1 = nearest), overscan 1.06, box {x, y, w, h}
 * in parent px (default the full frame), z (CSS z-index). Cover-fits the photo into the box. f(t) only.
 */
export async function depthPhoto(parent, src, depthSrc, o = {}) {
  const box = o.box || { x: 0, y: 0, w: C.W, h: C.H };
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, alpha: true, depth: false, stencil: false });
  renderer.setPixelRatio(1); renderer.setSize(box.w, box.h, false);
  Object.assign(renderer.domElement.style, { position: 'absolute', left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px', zIndex: o.z ?? 0, pointerEvents: 'none' });
  parent.prepend(renderer.domElement);
  // The photo gets mipmaps: a 6000 px photo in a 1920 box is minified ~3× and, unfiltered, turns fine detail into moiré that
  // crawls as the parallax moves (measured 2026-12-11: spatial HF 24.2 → 3.4, temporal shimmer 2.90 → 0.19; ENGINE.md "Cutouts and depth for photos"). The depth map
  // stays linear: it is smooth, and a mip there would blur the edges the parallax needs.
  const load = async (u, srgb) => { const t = await new THREE.TextureLoader().loadAsync('../' + u);
    if (srgb) { t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; }
    else { t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; }
    return t; };
  const [img, dep] = await Promise.all([load(src, true), load(depthSrc, false)]);
  const ia = img.image.width / img.image.height, ba = box.w / box.h;
  const cover = ia > ba ? new THREE.Vector2(ba / ia, 1) : new THREE.Vector2(1, ia / ba);   // share of the photo the box shows
  const mat = new THREE.ShaderMaterial({
    uniforms: { img: { value: img }, dep: { value: dep }, cover: { value: cover }, move: { value: new THREE.Vector3() },
      amount: { value: o.amount ?? 0.02 }, focus: { value: o.focus ?? 0.5 }, over: { value: o.overscan ?? 1.06 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      precision highp float; varying vec2 vUv; uniform sampler2D img, dep; uniform vec2 cover; uniform vec3 move; uniform float amount, focus, over;
      vec2 at(vec2 uv, float d){ vec2 c = (uv - 0.5) / over; c /= 1.0 + move.z * amount * 4.0 * (d - focus + 0.5);   // near grows faster on a push
        return 0.5 + c * cover - move.xy * amount * (d - focus); }
      void main(){
        float d = texture2D(dep, 0.5 + (vUv - 0.5) * cover).r; vec2 uv = at(vUv, d);
        for (int i = 0; i < 3; i++) { d = texture2D(dep, uv).r; uv = at(vUv, d); }   // refine: look the depth up where we land
        // mip level from the smooth photo mapping, not from the displaced uv: depth edges would otherwise pick a blurry level
        vec2 base = 0.5 + (vUv - 0.5) / over * cover;
        gl_FragColor = textureGrad(img, clamp(uv, 0.001, 0.999), dFdx(base), dFdy(base));
        #include <colorspace_fragment>
      }`,
  });
  const scene = new THREE.Scene(), cam = new THREE.Camera();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  C.hooks.after.push((t) => { const m = (o.move || (() => ({})))(t) || {}; mat.uniforms.move.value.set(m.x ?? 0, m.y ?? 0, m.z ?? 0); renderer.render(scene, cam); });
  return { renderer, material: mat };
}

/**
 * A real UI screenshot as a plane in 3D: an oblique camera travels over it and depth of field follows the page.
 * For ONE or two shots per film where a big real screen is the subject and the voice names its detail (RULES.md
 * "A screen in 3D"). Not for every screenshot; not for text that must be read whole.
 *
 *   const U = await uiShot(sceneRoot, [{ id: 'page', src: 'assets/shots/app.png', w: 1600 }], {
 *     keys: [['s3', { x: 300, y: 180, d: 900, yaw: -26, pitch: 12 }],     // look at (x, y) of the page from d px away
 *            ['s3b', { x: 300, y: 700 }]],                                 // rail: only the target moves → camera travels
 *     dof: { strength: 40, max: 8 } });
 *
 * planes: [{ id, src, w (px in world; height from the image), x, y, z (top-left of the plane, world px; +z towards the
 *   camera), yaw, pitch (deg, around the plane's own centre), radius 24 (rounded corners, image px), shadow true,
 *   move(t, b) → {x, y, z, yaw, pitch, o} per frame (lift a WHOLE card; never a cut-out piece) }].
 * Coordinates are the first plane's pixels: x right, y down. The camera:
 *   keys [[mark, {x, y, d, yaw, pitch, roll, focus}], …] — target point, distance, angles (deg; yaw < 0 = the left edge is
 *     near); missing fields keep the previous key. Springs keep velocity (C.trkObj), preset 'camera', each key starts
 *     `lead` s (0.4) before its mark like CAM.rig. cam(t, b) → the same object replaces keys for hand-made paths.
 *   persp 1200 — CSS-like perspective: at d = persp a plane at yaw 0 shows 1:1.
 * Depth of field — thin lens, per pixel: blur = min(max, strength · |1 − s / d|), s = focus distance (default d: the
 *   target is sharp), d = this pixel's distance along the camera axis. strength folds f² / (N·(s − f)) into one number:
 *   40 = gentle, 80 = shallow. A focus pull: put `focus` into a key. dof: null → everything sharp.
 * Background is transparent: the scene's DOM ground (light presets) shows through. Needs "webgl": true. f(t) only.
 */
export async function uiShot(parent, planes, o = {}) {
  const box = o.box || { x: 0, y: 0, w: C.W, h: C.H };
  const persp = o.persp ?? 1200, dof = o.dof === null ? null : { strength: 40, max: 8, ...(o.dof || {}) };
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, alpha: true, depth: true, stencil: false });
  renderer.setPixelRatio(1); renderer.setSize(box.w, box.h, false); renderer.setClearColor(0x000000, 0);
  Object.assign(renderer.domElement.style, { position: 'absolute', left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px', zIndex: o.z ?? 0, pointerEvents: 'none' });
  parent.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(2 * Math.atan(box.h / 2 / persp) * 180 / Math.PI, box.w / box.h, 1, 20000);
  const blurU = { strength: { value: dof ? dof.strength : 0 }, maxBlur: { value: dof ? dof.max : 0 }, focus: { value: persp } };

  // one golden-angle disc, shared by every plane: 48 taps cover an 8–12 px blur without visible rings
  const TAPS = 48;
  const disc = Array.from({ length: TAPS }, (_, i) => { const r = Math.sqrt((i + 0.5) / TAPS), a = i * 2.39996323; return new THREE.Vector2(r * Math.cos(a), r * Math.sin(a)); });
  const vert = `varying vec2 vUv; varying float vDepth;
    void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`;
  // uv runs over the padded quad; the image sits in [pad, 1 - pad]. Samples outside the rounded rect are transparent,
  // so a blurred edge fades instead of smearing the border colour.
  const frag = `precision highp float; varying vec2 vUv; varying float vDepth;
    uniform sampler2D img; uniform vec2 pad, size; uniform float radius, strength, maxBlur, focus, opacity; uniform vec2 disc[${TAPS}];
    vec4 tap(vec2 uv, float px, vec2 gx, vec2 gy){ vec2 q = (uv - pad) / (1.0 - 2.0 * pad); vec2 p = (q - 0.5) * size;
      vec2 e = abs(p) - (0.5 * size - radius); float dist = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - radius;
      float a = clamp(0.5 - dist / max(px, 1e-3), 0.0, 1.0);                               // 1-screen-px antialiased edge
      vec4 c = textureGrad(img, clamp(q, 0.0, 1.0), gx, gy); return vec4(c.rgb * a, a); }   // explicit gradients: no implicit derivatives inside the branch
    void main(){
      // derivatives once, in uniform control flow: uv per screen px and image px per screen px
      vec2 dx = dFdx(vUv), dy = dFdy(vUv), S = size / (1.0 - 2.0 * pad);
      float px = 0.7071 * length(vec2(length(dx * S), length(dy * S)));
      vec2 gx = dx / (1.0 - 2.0 * pad), gy = dy / (1.0 - 2.0 * pad);                        // image uv per screen px
      float r = strength > 0.0 ? min(maxBlur, strength * abs(1.0 - focus / vDepth)) : 0.0;   // blur radius, screen px
      vec4 acc = tap(vUv, px, gx, gy);
      if (r > 0.35) { acc = vec4(0.0);
        for (int i = 0; i < ${TAPS}; i++) acc += tap(vUv + (dx * disc[i].x + dy * disc[i].y) * r, px, gx, gy);
        acc /= float(${TAPS}); }
      if (acc.a < 0.002) discard;
      gl_FragColor = vec4(acc.rgb / acc.a, acc.a * opacity);
      #include <colorspace_fragment>
    }`;
  // soft contact shadow under a lifted plane: an analytic blurred rectangle, no texture
  const shadowFrag = `precision highp float; varying vec2 vUv; varying float vDepth; uniform vec2 size; uniform float soft, opacity;
    void main(){ vec2 p = (vUv - 0.5) * (size + 4.0 * soft); vec2 h = 0.5 * size;
      vec2 s = smoothstep(-h - soft, -h + soft, p) * (1.0 - smoothstep(h - soft, h + soft, p));
      gl_FragColor = vec4(0.0, 0.0, 0.0, s.x * s.y * opacity); }`;

  const loader = new THREE.TextureLoader();
  const P = await Promise.all(planes.map(async (pl) => {
    const tx = await loader.loadAsync('../' + pl.src);
    tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 8; tx.generateMipmaps = true; tx.minFilter = THREE.LinearMipmapLinearFilter;
    const iw = tx.image.width, ih = tx.image.height, w = pl.w ?? iw, h = w * ih / iw, k = w / iw;
    const padPx = 64;                                                                     // world px of transparent margin for the blur
    const geo = new THREE.PlaneGeometry(w + 2 * padPx, h + 2 * padPx);
    const mat = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, transparent: true, depthWrite: false,
      uniforms: { img: { value: tx }, pad: { value: new THREE.Vector2(padPx / (w + 2 * padPx), padPx / (h + 2 * padPx)) },
        size: { value: new THREE.Vector2(iw, ih) }, radius: { value: pl.radius ?? 24 }, opacity: { value: 1 }, disc: { value: disc }, ...blurU } });
    const g = new THREE.Group(), mesh = new THREE.Mesh(geo, mat);
    g.add(mesh);
    let sh = null;
    if (pl.shadow !== false) {
      const soft = Math.max(20, 0.04 * w);
      sh = new THREE.Mesh(new THREE.PlaneGeometry(w + 4 * soft, h + 4 * soft), new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: shadowFrag,
        transparent: true, depthWrite: false, uniforms: { size: { value: new THREE.Vector2(w, h) }, soft: { value: soft }, opacity: { value: 0.16 } } }));
      sh.position.set(0, 0.02 * h, -2); g.add(sh);
    }
    scene.add(g);
    return { pl, g, mesh, sh, w, h, k };
  }));
  // camera targets are in the first plane's image px, from its top-left corner
  const k0 = P[0].k, x0 = P[0].pl.x ?? 0, y0 = P[0].pl.y ?? 0;

  const deg = Math.PI / 180;
  const place = (p, m) => {
    const x = m.x ?? p.pl.x ?? 0, y = m.y ?? p.pl.y ?? 0, z = m.z ?? p.pl.z ?? 0;
    p.g.position.set(x + p.w / 2, -(y + p.h / 2), z);                                     // world: y up, plane centre
    p.g.rotation.set((m.pitch ?? p.pl.pitch ?? 0) * deg, (m.yaw ?? p.pl.yaw ?? 0) * deg, 0, 'YXZ');
    const op = m.o ?? 1; p.mesh.material.uniforms.opacity.value = op; if (p.sh) p.sh.material.uniforms.opacity.value = 0.16 * op;
    p.g.visible = op > 0.001;
  };
  const first = (o.keys || [[0, {}]])[0][1];
  const FULL = { x: 0, y: 0, d: persp, yaw: 0, pitch: 0, roll: 0, focus: null, ...first };
  const keys = (o.keys || []).map(([m, v, pr]) => [m, v, pr]);
  // fill missing fields from the previous key so a key may say only what changes
  for (let i = 0; i < keys.length; i++) keys[i][1] = { ...(i ? keys[i - 1][1] : FULL), ...keys[i][1] };
  const camAt = (t, b) => {
    if (o.cam) return { ...FULL, ...o.cam(t, b) };
    const v = C.trkObj(t + (o.lead ?? 0.4), keys.map(([m, v, pr]) => [m, { ...v, focus: v.focus ?? v.d }, pr]), o.preset || 'camera');
    return v;
  };
  const vec = new THREE.Vector3(), q = new THREE.Quaternion(), eul = new THREE.Euler();
  C.hooks.after.push((t, b) => {
    for (const p of P) place(p, (p.pl.move && p.pl.move(t, b)) || {});
    const v = camAt(t, b);
    // the camera sits on a sphere around the target: yaw turns it around the page's vertical, pitch tilts it
    const tx = x0 + v.x * k0, ty = -(y0 + v.y * k0);
    eul.set(-v.pitch * deg, v.yaw * deg, v.roll * deg, 'YXZ'); q.setFromEuler(eul);
    vec.set(0, 0, v.d).applyQuaternion(q);
    camera.position.set(tx + vec.x, ty + vec.y, vec.z); camera.quaternion.copy(q);
    blurU.focus.value = v.focus ?? v.d;
    // explicit back-to-front order: the far plane first, and each shadow right before its own plane. Left to three's
    // transparent sort, an oblique camera can put a shadow "nearer" than its page and darken it.
    const far = P.map((p) => [p, p.g.position.distanceToSquared(camera.position)]).sort((a, c) => c[1] - a[1]);
    far.forEach(([p], i) => { if (p.sh) p.sh.renderOrder = 2 * i; p.mesh.renderOrder = 2 * i + 1; });
    renderer.render(scene, camera);
  });
  return { renderer, scene, camera, planes: P };
}

/**
 * A route on a 3D city map (Uber / Strava style): a procedural block city, the route drawn along the streets, a pin
 * that drops on the destination, and a camera that starts low behind the start, rides behind the route's head and rises
 * to a high plan as the pin lands. Everything is f(t). Call after layer(): routeMap(L, o). Options:
 *   at        mark/beat the route starts drawing (0)          dur     seconds of drawing (3.2)
 *   route     [[i, j], …] street crossings, Manhattan moves (a seeded route from the seed otherwise)
 *   n 22 blocks a side · block 1 · street 0.36 · seed 7 · parks 0.12 (share of blocks) · rise null | mark (buildings grow in)
 *   color '#e8452c' (route, pin) · ground '#dedcd4' (streets) · build '#fbfaf7' · park '#cddbbf' · width 0.16 (route, world)
 *   camera true (false: you drive L.camera) · low 2 (chase height) · back 3.2 (chase distance) · lead 1.5 (look ahead)
 *   tilt 0.42 (plan: horizontal offset per unit of height; 0 = straight down) · env 0.35 (ambient share of the layer's env)
 *   card      a C.reg element (the trip card): it stands beside the pin from the landing on, springs in, and follows it
 * Returns { end (s, the pin lands), head(t) → Vector3, cam(t) → { pos, look }, screen(v, t) → { x, y } frame px }.
 * Keep the layer's bg = ground (the fog fades into it); the sun and its shadows give the depth, the env only fills.
 */
export function routeMap(L, o = {}) {
  const rnd = C.mulberry32(o.seed ?? 7), N = o.n ?? 22, B = o.block ?? 1, SW = o.street ?? 0.36, P = B + SW, half = (N * P) / 2;
  const groundCol = new THREE.Color(o.ground || '#dedcd4');
  const X = (i) => i * P - SW / 2 - half;                       // street centre line between blocks i-1 and i
  const T0 = C.bt(o.at ?? 0), DUR = o.dur ?? 3.2;
  const grp = new THREE.Group(); L.scene.add(grp);
  L.scene.fog = new THREE.Fog(groundCol, 16, 46); L.scene.environmentIntensity = o.env ?? 0.35;
  L.renderer.shadowMap.enabled = true; L.renderer.shadowMap.type = THREE.PCFShadowMap;
  const sun = new THREE.DirectionalLight('#ffffff', 2.4); sun.position.set(-9, 12, 5); sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 50 });
  sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0005; sun.shadow.radius = 3;
  L.scene.add(sun, new THREE.HemisphereLight('#ffffff', groundCol, 0.5));

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(N * P * 3, N * P * 3), new THREE.MeshStandardMaterial({ color: groundCol, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; grp.add(ground);

  // the route: Manhattan moves over street crossings
  let route = o.route;
  if (!route) {
    const c = Math.floor(N / 2); let i = c - 4, j = c + 3; route = [[i, j]];
    const ti = c + 4, tj = c - 3;
    for (let k = 0; (i !== ti || j !== tj) && k < 20; k++) {
      if (k % 2 === 0 && i !== ti) i += Math.sign(ti - i) * Math.min(Math.abs(ti - i), 1 + Math.floor(rnd() * 3));
      else if (j !== tj) j += Math.sign(tj - j) * Math.min(Math.abs(tj - j), 1 + Math.floor(rnd() * 3));
      else i += Math.sign(ti - i) * Math.min(Math.abs(ti - i), 1 + Math.floor(rnd() * 3));
      route.push([i, j]);
    }
  }
  const pts = route.map(([i, j]) => new THREE.Vector3(X(i), 0, X(j)));
  const segL = pts.slice(1).map((p, k) => p.distanceTo(pts[k])), LEN = segL.reduce((a, b) => a + b, 0);
  const at = (s) => {                                            // point at arc length s
    s = Math.max(0, Math.min(LEN, s));
    for (let k = 0; k < segL.length; k++) { if (s <= segL[k] || k === segL.length - 1) return pts[k].clone().lerp(pts[k + 1], segL[k] ? Math.min(1, s / segL[k]) : 0); s -= segL[k]; }
    return pts[0].clone();
  };
  const sOf = (t) => LEN * C.ease.inOut(C.clamp((t - T0) / DUR));
  const head = (t) => at(sOf(t));

  // blocks: 1–4 buildings each, taller toward the middle; a few parks; nothing on the route's own blocks' edges is needed
  const boxes = [], parkMat = new THREE.MeshStandardMaterial({ color: o.park || '#cddbbf', roughness: 1 });
  for (let bi = 0; bi < N; bi++) for (let bj = 0; bj < N; bj++) {
    const x0 = bi * P - half, z0 = bj * P - half;
    if (rnd() < (o.parks ?? 0.12)) {
      const pk = new THREE.Mesh(new THREE.BoxGeometry(B, 0.03, B), parkMat); pk.position.set(x0 + B / 2, 0.015, z0 + B / 2); pk.receiveShadow = true; grp.add(pk);
      continue;
    }
    const d = Math.hypot(x0 + B / 2, z0 + B / 2) / half, split = rnd() < 0.5 ? 1 : 2, splitZ = rnd() < 0.5 ? 1 : 2;
    for (let a = 0; a < split; a++) for (let c = 0; c < splitZ; c++) {
      const w = B / split - 0.06, dpt = B / splitZ - 0.06, h = (0.12 + rnd() * 0.42) * (1 + 1.3 * Math.max(0, 1 - d) ** 2) * (rnd() < 0.06 ? 2.4 : 1);
      boxes.push({ x: x0 + (a + 0.5) * (B / split), z: z0 + (c + 0.5) * (B / splitZ), w, d: dpt, h, k: rnd() });
    }
  }
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  const city = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: o.build || '#fbfaf7', roughness: 0.85 }), boxes.length);
  city.castShadow = city.receiveShadow = true; grp.add(city);
  const m4 = new THREE.Matrix4(), riseT = o.rise == null ? null : C.bt(o.rise);
  const placeCity = (t) => {
    boxes.forEach((b, k) => {
      const g = riseT == null ? 1 : Motion.step(t - riseT - 0.6 * Math.hypot(b.x, b.z) / half - 0.15 * b.k, { response: 0.45, damping: 0.75 });
      m4.makeScale(b.w, Math.max(0.001, b.h * g), b.d).setPosition(b.x, 0, b.z); city.setMatrixAt(k, m4);
    });
    city.instanceMatrix.needsUpdate = true;
  };

  // the route ribbon, rebuilt every frame from the cut polyline (round joins: a disc at each passed corner)
  const col = new THREE.Color(o.color || '#e8452c'), RW = o.width ?? 0.16, MAXV = (pts.length + 2) * 4;
  const rib = new THREE.BufferGeometry(); rib.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXV * 3), 3));
  const idx = []; for (let k = 0; k < pts.length + 1; k++) idx.push(4 * k, 4 * k + 1, 4 * k + 2, 4 * k + 1, 4 * k + 3, 4 * k + 2); rib.setIndex(idx);
  const routeMat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, fog: false });
  const ribbon = new THREE.Mesh(rib, routeMat); ribbon.position.y = 0.025; grp.add(ribbon);
  const joint = new THREE.CircleGeometry(RW / 2, 24); joint.rotateX(-Math.PI / 2);
  const joints = pts.map((p) => { const m = new THREE.Mesh(joint, routeMat); m.position.set(p.x, 0.026, p.z); grp.add(m); return m; });
  const dot = new THREE.Mesh(new THREE.SphereGeometry(RW * 0.62, 24, 16), new THREE.MeshStandardMaterial({ color: col, roughness: 0.4 })); dot.castShadow = true; grp.add(dot);
  const buildRibbon = (s) => {
    const a = rib.attributes.position.array; let v = 0, acc = 0;
    for (let k = 0; k < segL.length && acc < s; k++) {
      const p0 = pts[k], p1 = acc + segL[k] <= s ? pts[k + 1] : p0.clone().lerp(pts[k + 1], (s - acc) / segL[k]);
      const dx = pts[k + 1].x - p0.x, dz = pts[k + 1].z - p0.z, l = Math.hypot(dx, dz) || 1, nx = -dz / l * RW / 2, nz = dx / l * RW / 2;
      for (const [x, z] of [[p0.x + nx, p0.z + nz], [p0.x - nx, p0.z - nz], [p1.x + nx, p1.z + nz], [p1.x - nx, p1.z - nz]]) { a[v++] = x; a[v++] = 0; a[v++] = z; }
      acc += segL[k];
    }
    rib.setDrawRange(0, (v / 12) * 6); rib.attributes.position.needsUpdate = true; rib.computeBoundingSphere();
    let acc2 = 0; joints.forEach((j, k) => { j.visible = s > 0 && acc2 <= s; acc2 += segL[k] ?? Infinity; });
  };

  // the pin: falls from above the lens onto the destination as the route arrives, a ring spreads from the impact
  const END = T0 + DUR, LAND = END + 0.05;
  const pin = new THREE.Group(), pinMat = new THREE.MeshStandardMaterial({ color: col, roughness: 0.35 });
  const headBall = new THREE.Mesh(new THREE.SphereGeometry(0.32, 32, 24), pinMat); headBall.position.y = 0.95;
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.75, 32), pinMat); cone.rotation.x = Math.PI; cone.position.y = 0.42;
  const eye = new THREE.Mesh(new THREE.SphereGeometry(0.12, 24, 16), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.5 })); eye.position.set(0, 0.97, 0.24);
  pin.add(headBall, cone, eye); pin.traverse((m) => { m.castShadow = true; }); grp.add(pin);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 64), new THREE.MeshBasicMaterial({ color: col, transparent: true, fog: false, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.copy(pts[pts.length - 1]).setY(0.03); grp.add(ring);
  const placePin = (t) => {
    const u = C.clamp((t - (LAND - 0.45)) / 0.45), fall = 1 - u * u;              // accelerating fall, lands on LAND
    const sq = t > LAND ? 0.22 * Math.exp(-(t - LAND) / 0.09) * Math.cos((t - LAND) * 30) : 0;   // squash, rings out
    pin.visible = t > LAND - 0.45;
    pin.position.copy(pts[pts.length - 1]).setY(7 * fall);
    pin.scale.set(1 + sq, 1 - sq, 1 + sq);
    const r = C.clamp((t - LAND) / 0.9); ring.visible = r > 0 && r < 1; ring.scale.setScalar(0.2 + 1.6 * C.ease.out(r)); ring.material.opacity = 0.55 * (1 - r);
  };

  // camera: low behind the head (direction averaged over the last world unit, so corners swing, not snap) → high plan
  const lo = o.low ?? 2, back = o.back ?? 3.2, lead = o.lead ?? 1.5, tilt = o.tilt ?? 0.42;
  const bbox = new THREE.Box3().setFromPoints(pts), mid = bbox.getCenter(new THREE.Vector3()), size3 = bbox.getSize(new THREE.Vector3());
  const R = Math.max(size3.x, size3.z * C.W / C.H) / 2;   // half the route's extent, in frame heights' terms
  const cam = (t) => {
    const s = sOf(t), h = at(s), prev = at(s - 1.1), dir = h.clone().sub(prev);
    if (dir.lengthSq() < 1e-6) dir.copy(pts[1]).sub(pts[0]);
    dir.y = 0; dir.normalize();
    const chasePos = h.clone().addScaledVector(dir, -back).setY(lo), chaseLook = h.clone().addScaledVector(dir, lead).setY(0);
    // plan: far enough that the route fills ~80 % of the frame, tilted toward the viewer by `tilt`
    const D = ((o.card ? 1.3 : 1) * R / (C.W / C.H) + 0.9) / Math.tan((L.camera.fov / 2) * Math.PI / 180) / 0.8, a = Math.atan(tilt);
    const aim = mid.clone().add(new THREE.Vector3(o.card ? 0.3 * R : 0, 0, 0));   // a card needs room right of the route
    const planPos = aim.clone().add(new THREE.Vector3(0, D * Math.cos(a), D * Math.sin(a))), planLook = aim;
    const w = C.ease.inOut(C.clamp((t - (END - 0.5)) / 2.2));
    return { pos: chasePos.lerp(planPos, w), look: chaseLook.lerp(planLook, w) };
  };
  const scratch = L.camera.clone();
  const screen = (v, t) => {
    const c = cam(t); scratch.position.copy(c.pos); scratch.lookAt(c.look); scratch.updateMatrixWorld(); scratch.updateProjectionMatrix();
    const p = v.clone().project(scratch); return { x: (p.x + 1) / 2 * C.W, y: (1 - p.y) / 2 * C.H };
  };

  const card = o.card || null;
  L.frame((t) => {
    placeCity(t);
    const s = sOf(t); buildRibbon(s); dot.position.copy(at(s)).setY(0.1); dot.visible = t >= T0;
    placePin(t);
    if (o.camera !== false) { const c = cam(t); L.camera.position.copy(c.pos); L.camera.lookAt(c.look); }
    const dist = L.camera.position.distanceTo(o.camera !== false ? cam(t).look : mid);   // the fog starts past what we look at
    L.scene.fog.near = dist + 6; L.scene.fog.far = dist + 30;
    if (card) {
      const k = Motion.step(t - LAND - 0.15, { response: 0.4, damping: 0.7 }), p = screen(pts[pts.length - 1].clone().setY(0.95), t);
      // beside the pin (right, or left when the right is short of room), never over the route's end; 48 px inside the frame
      const cw = card.offsetWidth, ch = card.offsetHeight, right = p.x + 56 + cw <= C.W - 48;
      const x = right ? p.x + 56 : Math.max(48, p.x - 56 - cw), y = Math.max(48, Math.min(C.H - 48 - ch, p.y - ch / 2));
      C.put(card, { x, y: y + 26 * (1 - k), s: 0.92 + 0.08 * k, o: C.clamp(k * 3), hide: t < LAND + 0.15 });
    }
  });
  return { end: LAND, head, cam, screen };
}
