// Reflections in a horizontal floor without drawing the scene again: a ray from each floor pixel walks along the depth map.
// Cost does not depend on the scene; it can only show what is already on the screen. mirrorFloor() in scene-light.js
// is the other choice: it sees everything and costs a second drawing of the scene.
//   const refl = createFloorReflection(renderer);
//   refl.render({ color, depth, camera, target, strength: .8 });   // color + depth textures of a rendered scene -> target
import * as THREE from 'three';
import { noiseTex, NOISE } from './scene-light.js';

const VS = 'out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const TRACE = /* glsl */`in vec2 vUv; uniform sampler2D tSrc, tDepth; uniform mat4 uP, uPI, uV; uniform vec3 uUp; uniform float uY, uFar, uReach; ${NOISE}
  vec3 view(vec2 uv){ vec4 q = uPI * vec4(vec3(uv, texture(tDepth, uv).x) * 2. - 1., 1.); return q.xyz / q.w; }
  vec2 onScreen(vec3 p){ vec4 c = uP * vec4(p, 1.); return c.xy / c.w * .5 + .5; }
  void main(){
    gl_FragColor = vec4(0.); if (texture(tDepth, vUv).x >= 1.) return;
    vec3 v = view(vUv), w = (uV * vec4(v, 1.)).xyz; if (abs(w.y - uY) > .012 || -v.z > uFar) return; // the floor is whatever lies at this height
    vec3 I = normalize(v), R = reflect(I, uUp); float fresnel = pow(1. - clamp(dot(-I, uUp), 0., 1.), 4.);
    // the first step is the same for every pixel: a random one leaves a grid of dots under tables
    float t = .02, st = .045, from = 0.;
    for (int i = 0; i < 18; i++) {
      float to = t + st * .5; vec3 p = v + R * to; vec2 uv = onScreen(p);
      if (p.z > -.05 || uv != clamp(uv, 0., 1.)) return;
      float behind = view(uv).z - p.z;
      if (behind > .004 && behind < .14 + st * 1.8) {
        for (int k = 0; k < 5; k++) { float m = (from + to) * .5; vec3 q = v + R * m; vec2 e = onScreen(q); if (view(e).z > q.z) { to = m; uv = e; } else from = m; }
        vec2 edge = smoothstep(vec2(0.), vec2(.08), uv) * smoothstep(vec2(0.), vec2(.08), 1. - uv);
        float a = pow(clamp(1. - to / uReach, 0., 1.), 1.6) * edge.x * edge.y * (.24 + .76 * fresnel) * (.55 + .75 * vn(w * 2.3)) * smoothstep(uFar, uFar * .7, -v.z);
        gl_FragColor = vec4(min(texture(tSrc, uv).rgb, vec3(1.6)) * a, a); return;
      }
      from = to; t += st; st *= 1.27;
    } }`;
const MIX = /* glsl */`in vec2 vUv; uniform sampler2D tSrc, tRef; uniform float uK; uniform vec2 uPx;
  void main(){ vec2 o = uPx * 2.; vec4 r = (texture(tRef, vUv) * 2. + texture(tRef, vUv + o * vec2(.7, 2.2)) + texture(tRef, vUv + o * vec2(-.7, 1.)) + texture(tRef, vUv + o * vec2(.7, -1.)) + texture(tRef, vUv + o * vec2(-.7, -2.2))) / 6. * uK;
    gl_FragColor = vec4(texture(tSrc, vUv).rgb * (1. - r.a) + r.rgb, 1.); }`;

export function createFloorReflection(renderer) {
  const u = n => Object.fromEntries(n.map(k => [k, { value: null }]));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), geo = new THREE.PlaneGeometry(2, 2);
  const pass = (fragmentShader, uniforms) => { const o = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader, uniforms, depthTest: false, depthWrite: false })), s = new THREE.Scene(); o.frustumCulled = false; s.add(o); return { u: uniforms, m: o.material, draw(t) { renderer.setRenderTarget(t); renderer.render(s, cam); } }; };
  const trace = pass(TRACE, { ...u(['tSrc', 'tDepth', 'uP', 'uPI', 'uV', 'uY', 'uFar', 'uReach']), uUp: { value: new THREE.Vector3() }, tN: { value: noiseTex() } });
  const mix = pass(MIX, { ...u(['tSrc', 'tRef', 'uK']), uPx: { value: new THREE.Vector2() } });
  const half = new Map(); // one half-size buffer per picture size: quality levels do not rebuild it
  return {
    // target: linear colour buffer, not the one being read. floorY: height of the floor. reach: longest reflection, metres.
    // strength 0 outdoors: snow or grass at floor height would count as a floor.
    render({ color, depth, camera, target, strength = 0.8, floorY = 0, reach = 4.2, far = 30 }) {
      const w = target.width >> 1, h = target.height >> 1, k = w + 'x' + h;
      if (!half.has(k)) half.set(k, new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false }));
      const rt = half.get(k), a = trace.u, b = mix.u;
      if (strength > 0) {
        a.tSrc.value = color; a.tDepth.value = depth; a.uP.value = camera.projectionMatrix; a.uPI.value = camera.projectionMatrixInverse; a.uV.value = camera.matrixWorld;
        a.uUp.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse); a.uY.value = floorY; a.uFar.value = far; a.uReach.value = reach; trace.draw(rt);
      }
      b.tSrc.value = color; b.tRef.value = rt.texture; b.uK.value = strength; b.uPx.value.set(1 / target.width, 1 / target.height); mix.draw(target);
    },
    dispose() { half.forEach(t => t.dispose()); half.clear(); geo.dispose(); trace.m.dispose(); mix.m.dispose(); },
  };
}
