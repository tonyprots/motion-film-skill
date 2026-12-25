// A drawn picture from a 3D scene: gouache brushwork on surfaces, an inked line on silhouettes and folds. three.js, WebGL2.
//   const D = painted(L, { brush: 5, line: 1.3, ink: '#2a2236', steps: 3 });   replaces the composer of layer()
//   steps: 0 keeps the materials (gouache over the real light); 2-4 = cel shading. grit = strength of the brush marks
//   mesh.userData.ink = 0       this object gets no line (sky, water, distant ground); any number groups parts into one silhouette
// Brush and line are adapted from One Sweep (anstapnever, MIT), engine.js and passes-env.js: eight-sector Kuwahara brush along
// a slow stroke field, and ink where the object, depth or normal changes. Theirs reads ids written by its own materials; here
// a second drawing with one override material supplies them, so any scene works. steps > 0 turns the materials into cel shading.
import * as THREE from 'three';
const NOISE = /* glsl */`float h1(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f); return mix(mix(h1(i), h1(i + vec2(1, 0)), u.x), mix(h1(i + vec2(0, 1)), h1(i + 1.), u.x), u.y); }
float fb(vec2 p){ float s = 0., a = .5; for (int i = 0; i < 4; i++){ s += a * vn(p); p = p * 2.03 + vec2(1.7, 9.2); a *= .5; } return s; }`;
const PAINT = /* glsl */`uniform sampler2D tC, tD; uniform vec2 res; uniform float brush, S, grit; varying vec2 v; ${NOISE}
void main(){ vec3 c0 = texture2D(tC, v).rgb; vec2 px = 1. / res, fc = gl_FragCoord.xy / S; float ang = (fb(fc / 140.) - .5) * 3.2 + .4; vec2 A = vec2(cos(ang), sin(ang)), B = vec2(-A.y, A.x);
  float rad = brush * S; vec3 m[8], s[8]; float n[8]; for (int k = 0; k < 8; k++){ m[k] = c0; s[k] = c0 * c0; n[k] = 1.; }
  for (int r = 1; r <= 3; r++){ float rr = rad * float(r) / 3.; for (int k = 0; k < 16; k++){ float a = float(k) * .39269908 + (r == 2 ? .19634954 : 0.); vec3 t = texture2D(tC, v + (A * cos(a) * 1.45 + B * sin(a) * .8) * rr * px).rgb;
    int i = k / 2; if (i * 2 == k){ m[i] += t; s[i] += t * t; n[i] += 1.; } else { int j = (i + 1) % 8; m[i] += t * .5; s[i] += t * t * .5; n[i] += .5; m[j] += t * .5; s[j] += t * t * .5; n[j] += .5; } } }
  vec3 acc = vec3(0.); float w = 0.; for (int k = 0; k < 8; k++){ vec3 mu = m[k] / n[k], q = abs(s[k] / n[k] - mu * mu); float g = 1. / (1. + pow(sqrt(q.r + q.g + q.b) * 22., 8.)); acc += mu * g; w += g; }
  vec3 c = w > 1e-5 ? acc / w : c0; vec2 q = fc + 26. * (vec2(vn(fc / 210.), vn(fc / 210. + 7.3)) - .5), sp = vec2(.88 * q.x + .47 * q.y, .88 * q.y - .47 * q.x); float dry = vn(vec2(sp.x / 60., sp.y / 5.)) - .5, bris = vn(vec2(sp.x / 26., sp.y / 2.2)) - .5; c = mix(c, c * mix(vec3(.93, .9, 1.02), vec3(1.05, 1.03, .96), vn(fc / 190.)), .7); c *= 1. + grit * (.16 * dry + .09 * bris); c *= .985 + .03 * (vn(fc / 2.5) * .5 + vn(fc / 9.) * .5); gl_FragColor = vec4(c, 1.); }`;
const INK = /* glsl */`uniform sampler2D tC, tD; uniform vec2 res; uniform float line, S, far; uniform vec3 ink; varying vec2 v; ${NOISE}
vec3 N(vec4 d){ vec2 a = d.rg * 2. - 1.; return vec3(a, sqrt(max(0., 1. - dot(a, a)))); }
float edge(vec4 c, vec3 n, float w, vec2 o){ float e = 0.; for (int k = 0; k < 8; k++){ float a = float(k) * .78539816; vec4 q = texture2D(tD, v + o + vec2(cos(a), sin(a)) * w / res); if (c.a < .5 && q.a < .5) continue; float g;
  if (abs(q.a - c.a) > .5) g = c.a > .5 && q.a > .5 ? 1. : c.a > .5 ? step(c.b, q.b) : step(q.b, c.b);
  else { g = smoothstep(.015, .035, abs(q.b - c.b) / max(min(q.b, c.b), .01)) * smoothstep(.0, .25, c.b) ; g = max(g, smoothstep(.78, .6, dot(n, N(q))) * .85); } e = max(e, g); } return e; }
void main(){ vec3 col = texture2D(tC, v).rgb; vec4 d = texture2D(tD, v); vec3 n = N(d); vec2 fc = gl_FragCoord.xy / S; float w = line * S * (.72 + .56 * vn(fc / 34.)) * clamp(far / max(d.b, .1), .75, 1.25);
  float e = 0.; for (int i = 0; i < 4; i++){ vec2 o = (vec2(i & 1, i >> 1) - .5) * .5 / res; vec4 q = texture2D(tD, v + o); e += .25 * edge(q, N(q), w, o); } float a = e * (.82 + .18 * vn(fc / 7.)); gl_FragColor = vec4(mix(col, mix(ink, col * .32, .25), clamp(a, 0., 1.)), 1.);
#include <colorspace_fragment>
}`;
export function toon(scene, steps = 3) { // every lit material -> cel shading in the same colour; textures and own shaders are dropped
  const d = new Uint8Array(Array.from({ length: steps }, (_, i) => Math.round(255 * (0.42 + 0.58 * i / (steps - 1))))), ramp = new THREE.DataTexture(d, steps, 1, THREE.RedFormat); ramp.needsUpdate = true; const made = new Map();
  scene.traverse(o => { const m = o.material; if (!o.isMesh || !m.isMeshStandardMaterial) return; if (!made.has(m)) { const u = m.userData.u, c = m.color.clone(); if (u?.cA) c.multiply(u.cA.value).lerp(u.cB?.value ?? c, 0.35); made.set(m, new THREE.MeshToonMaterial({ color: c, gradientMap: ramp, side: m.side })); } o.material = made.get(m); });
}
export function painted(L, o = {}) {
  const { renderer: R, scene, camera } = L, z = R.getDrawingBufferSize(new THREE.Vector2()), S = z.y / 1080, half = { type: THREE.HalfFloatType };
  const col = new THREE.WebGLRenderTarget(z.x, z.y, { ...half, samples: 4 }), data = new THREE.WebGLRenderTarget(z.x * 2, z.y * 2, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), tmp = new THREE.WebGLRenderTarget(z.x, z.y, { ...half, depthBuffer: false });
  if (o.steps ?? 3) { toon(scene, o.steps ?? 3); scene.add(new THREE.HemisphereLight(o.sky ?? '#b9c6e8', o.ground ?? '#d9a97a', o.fill ?? 1.3)); }   // toon ignores the environment: without this light shadows are black
  let id = 1; scene.traverse(m => { if (m.isMesh && m.userData.ink === undefined) m.userData.ink = id++; });
  const ids = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { id: { value: 0 } }, vertexShader: 'varying vec3 n; varying float d; void main(){ vec4 p = modelViewMatrix * vec4(position, 1.); n = normalMatrix * normal; d = -p.z; gl_Position = projectionMatrix * p; }', fragmentShader: 'uniform float id; varying vec3 n; varying float d; void main(){ vec3 q = normalize(n); if (q.z < 0.) q = -q; gl_FragColor = vec4(q.xy * .5 + .5, d, id); }' });
  scene.traverse(m => { if (m.isMesh) { const was = m.onBeforeRender; m.onBeforeRender = function (r, s, c, g, mat, gr) { if (mat === ids) { ids.uniforms.id.value = m.userData.ink; ids.uniformsNeedUpdate = true; } else was.call(this, r, s, c, g, mat, gr); }; } });
  const flat = new THREE.Camera(), quad = (frag, u) => { const s = new THREE.Scene(), q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: u, vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: frag, depthTest: false, depthWrite: false })); q.frustumCulled = false; s.add(q); return s; };
  const com = { tD: { value: data.texture }, res: { value: z }, S: { value: S } }, paint = quad(PAINT, { ...com, tC: { value: col.texture }, brush: { value: o.brush ?? 5 }, grit: { value: o.grit ?? 1 } }), ink = quad(INK, { ...com, tC: { value: tmp.texture }, line: { value: o.line ?? 1.3 }, far: { value: o.far ?? 6 }, ink: { value: new THREE.Color(o.ink ?? '#2a2236') } });
  function draw() {
    const bg = scene.background, cc = R.getClearColor(new THREE.Color()), ca = R.getClearAlpha(); R.toneMapping = THREE.NoToneMapping; R.autoClear = true; R.setRenderTarget(col); R.render(scene, camera);
    const sh = R.shadowMap.autoUpdate; R.shadowMap.autoUpdate = false; scene.background = null; scene.overrideMaterial = ids; R.setClearColor(0x000000, 0); R.setRenderTarget(data); R.render(scene, camera); scene.overrideMaterial = null; scene.background = bg; R.setClearColor(cc, ca); R.shadowMap.autoUpdate = sh;
    R.setRenderTarget(tmp); R.render(paint, flat); R.setRenderTarget(null); R.render(ink, flat);
  }
  if (L.composer) L.composer.render = draw;
  return { draw };
}
