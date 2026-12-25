// One film frame as a real exposure: N drawings inside ONE seek(t), averaged in linear light on the video card. Each drawing
// takes its own point on the lamp, on the lens and inside the pixel, so shadows soften with distance, focus is a real lens
// (no halo, correct behind thin objects) and edges are clean. The frame stays a function of t: same t, same pixels.
//   const X = exposure(L, { samples: 32, lights: [{ light: key, size: 0.9 }], lens: 0.012, focus: () => distance });
// lights: size = diameter of the source, metres. lens = radius of the aperture, metres; focus = distance or a function.
// Replaces the composer of layer(): dof, bloom and vignette of the layer do not run. tone: 'neutral' | 'agx' | 'aces'.
// Price: samples x one drawing. Motion blur still comes from the sub-frames of render.mjs.
import * as THREE from 'three';
const point = (i, n, turn = 0) => { const r = Math.sqrt((i + 0.5) / n), a = i * 2.399963 + turn; return [r * Math.cos(a), r * Math.sin(a)]; };
const halton = (i, b) => { let f = 1, r = 0; for (i++; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); } return r; };
export function exposure(L, o = {}) {
  const { renderer: R, scene, camera } = L, size = R.getDrawingBufferSize(new THREE.Vector2()), N = o.samples ?? 32;
  const one = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType }), sum = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.FloatType, depthBuffer: false });
  if (!R.extensions.has('EXT_float_blend')) sum.texture.type = THREE.HalfFloatType;
  const quad = (frag, u, extra) => { const m = new THREE.ShaderMaterial({ uniforms: u, vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: frag, depthTest: false, depthWrite: false, ...extra }), s = new THREE.Scene(); const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m); q.frustumCulled = false; s.add(q); return s; };
  const flat = new THREE.Camera(), uA = { t: { value: one.texture }, k: { value: 1 / N } };
  const add = quad('uniform sampler2D t; uniform float k; varying vec2 v; void main(){ gl_FragColor = vec4(min(texture2D(t, v).rgb, vec3(24.)) * k, 1.); }', uA, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, toneMapped: false });
  const out = quad('uniform sampler2D t; varying vec2 v; void main(){ gl_FragColor = vec4(texture2D(t, v).rgb, 1.);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}', { t: { value: sum.texture } });
  const tone = { neutral: THREE.NeutralToneMapping, agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping }[o.tone ?? 'neutral'];
  const right = new THREE.Vector3(), up = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), dir = new THREE.Vector3();
  function draw() {
    const auto = R.autoClear, base = camera.position.clone(), kept = (o.lights || []).map(l => l.light.position.clone()), f = typeof o.focus === 'function' ? o.focus() : o.focus ?? base.length();
    camera.updateMatrixWorld(); right.setFromMatrixColumn(camera.matrixWorld, 0); up.setFromMatrixColumn(camera.matrixWorld, 1); camera.updateProjectionMatrix(); const P = camera.projectionMatrix.clone();
    R.toneMapping = THREE.NoToneMapping; R.setRenderTarget(sum); R.setClearColor(0, 0); R.clear();
    for (let i = 0; i < N; i++) {
      (o.lights || []).forEach(({ light, size: d }, j) => { const [x, y] = point((i * 7 + 3) % N, N, j); light.getWorldDirection(dir); dir.copy(light.target.position).sub(kept[j]).normalize(); a.set(0, 1, 0).cross(dir).normalize(); b.crossVectors(dir, a); light.position.copy(kept[j]).addScaledVector(a, x * d / 2).addScaledVector(b, y * d / 2); });
      const [lx, ly] = o.lens ? point(i, N) : [0, 0], dx = lx * (o.lens || 0), dy = ly * (o.lens || 0); camera.position.copy(base).addScaledVector(right, dx).addScaledVector(up, dy);
      const e = camera.projectionMatrix.copy(P).elements; e[8] += -P.elements[0] * dx / f + (halton(i, 2) - 0.5) * 2 / size.x; e[9] += -P.elements[5] * dy / f + (halton(i, 3) - 0.5) * 2 / size.y; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      R.setRenderTarget(one); R.autoClear = true; R.render(scene, camera); R.autoClear = false; R.setRenderTarget(sum); R.render(add, flat);
    }
    camera.position.copy(base); camera.projectionMatrix.copy(P); camera.projectionMatrixInverse.copy(P).invert(); camera.updateMatrixWorld(); (o.lights || []).forEach((l, j) => l.light.position.copy(kept[j]));
    R.toneMapping = tone; R.setRenderTarget(null); R.autoClear = true; R.render(out, flat); R.autoClear = auto; R.toneMapping = THREE.NoToneMapping;
  }
  if (L.composer) L.composer.render = draw;
  return { draw, sum };
}
