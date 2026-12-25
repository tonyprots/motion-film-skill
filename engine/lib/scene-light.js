// Light, reflection and surface for procedural three.js worlds (WebGL2, MeshStandardMaterial).
// Everything is computed once when the scene is built: no baked files, no extra dependencies.
//   mergeStatic  - merges still meshes by material, so a furnished room costs a few draw calls; keeps the grain of each part;
//   lightVolume  - 3D irradiance: every lamp, shadows under tables, bounce from the floor;
//   mirrorFloor  - a normal PBR floor that reflects this very scene, blurred, by Fresnel;
//   envFrom      - an environment map made from the scene's own sky and light cards;
//   surf         - uneven roughness, brushing and a slight wave, so metal stops reading as plastic;
//   noiseTex + NOISE - value noise from a 64^3 texture: one fetch per octave instead of eight hashes.
// All of them patch materials through onBeforeCompile and can be stacked on one material.
// The room at the end (makeLitRoom) is a runnable example. Read references/graphics-pass.md first.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

let NT = null;
export function noiseTex() {
  if (NT) return NT;
  const N = 64, d = new Uint8Array(N * N * N); let s = 20260911;
  for (let i = 0; i < d.length; i++) { s = Math.imul(s ^ (s >>> 15), 1 | s); s ^= s + Math.imul(s ^ (s >>> 7), 61 | s); d[i] = (s ^ (s >>> 14)) & 255; s = (s + 0x6D2B79F5) | 0; }
  NT = new THREE.Data3DTexture(d, N, N, N);
  NT.format = THREE.RedFormat; NT.minFilter = NT.magFilter = THREE.LinearFilter;
  NT.wrapS = NT.wrapT = NT.wrapR = THREE.RepeatWrapping; NT.unpackAlignment = 1; NT.needsUpdate = true;
  return NT;
}
// GLSL: vn(p) is noise in 0..1, fbm(p, octaves) is a sum. Bind the uniform: tN = { value: noiseTex() }.
export const NOISE = /* glsl */`uniform highp sampler3D tN;
  float vn(vec3 p){ vec3 i = floor(p), f = p - i; f = f * f * (3. - 2. * f); return textureLod(tN, (i + f + .5) / 64., 0.).r; }
  float fbm(vec3 p, int o){ float a = .5, s = 0.; for (int i = 0; i < 8; i++){ if (i >= o) break; s += a * vn(p); p = p * 2.03 + 17.1; a *= .5; } return s; }
`;

// Environment map from the scene's own objects (sky dome, light cards). They are borrowed and returned.
export function envFrom(renderer, objs, { sigma = 0.015, far = 2000, bg = null, at = [0, 1, 0] } = {}) {
  const pm = new THREE.PMREMGenerator(renderer), sc = new THREE.Scene(), back = [];
  if (bg) sc.background = new THREE.Color(bg);
  for (const o of [].concat(objs)) { back.push([o, o.parent]); sc.add(o); }
  const auto = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
  const tex = pm.fromScene(sc, sigma, 0.1, far, { position: new THREE.Vector3(...at) }).texture;
  renderer.shadowMap.autoUpdate = auto;
  for (const [o, p] of back) p ? p.add(o) : o.removeFromParent();
  pm.dispose();
  return tex;
}

// Coordinates of the material inside each part: x along its longest side, then width and thickness, metres from the centre;
// w = 2 + tone of the part. mergeStatic writes them before joining, otherwise all parts share one axis and the grain runs
// across table legs. Call it yourself for a moving part: grain(mesh). Used by materials with userData.grain (surfaces.js).
export function grain(mesh, geometry = mesh.geometry, matrix = mesh.matrixWorld) {
  const g = geometry; if (!g.boundingBox) g.computeBoundingBox();
  const lo = g.boundingBox.min.toArray(), hi = g.boundingBox.max.toArray(), e = matrix.elements;
  const k = [0, 4, 8].map(i => Math.hypot(e[i], e[i + 1], e[i + 2])), s = k.map((v, i) => (hi[i] - lo[i]) * v), ax = [0, 1, 2].sort((i, j) => s[j] - s[i] || i - j);
  const tone = 2 + Math.abs(Math.sin(e[12] * 12.9 + e[13] * 78.2 + e[14] * 37.7) * 4375.85) % 1 * 0.999;
  const p = g.attributes.position, a = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) { const q = [p.getX(i), p.getY(i), p.getZ(i)]; for (let n = 0; n < 3; n++) a[i * 4 + n] = (q[ax[n]] - (lo[ax[n]] + hi[ax[n]]) / 2) * k[ax[n]]; a[i * 4 + 3] = tone; }
  g.setAttribute('aGrain', new THREE.BufferAttribute(a, 4)); return mesh;
}

// skip: nodes that move on their own (their subtrees are left alone); keep(mesh): leave this mesh separate.
export function mergeStatic(root, { skip = [], keep = () => false } = {}) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert(), out = new Set(skip), B = new Map(), dead = [];
  const walk = o => {
    if (out.has(o) || !o.visible) return;
    if (o.isMesh && !o.isSkinnedMesh && !o.isInstancedMesh && !Array.isArray(o.material) && !o.material.transparent && !o.children.length && !keep(o)
      && !o.geometry.morphAttributes.position && o.onBeforeRender === THREE.Object3D.prototype.onBeforeRender) {
      const mm = o.material, uv = !!(mm.map || mm.bumpMap || mm.normalMap || mm.roughnessMap || mm.emissiveMap), vc = !!mm.vertexColors, gr = !!mm.userData.grain;
      const key = [mm.uuid, o.castShadow, o.receiveShadow, uv, o.renderOrder, o.layers.mask].join();
      if (!B.has(key)) B.set(key, { o, list: [], uv, vc, gr });
      B.get(key).list.push(o);
    }
    for (const c of o.children) walk(c);
  };
  walk(root);
  const N3 = new THREE.Matrix3(), M4 = new THREE.Matrix4();
  for (const { o, list, uv, vc, gr } of B.values()) {
    if (list.length < 2) { if (gr) { const m = list[0]; m.geometry = m.geometry.clone(); grain(m); } continue; }
    const gs = list.map(m => {
      M4.multiplyMatrices(inv, m.matrixWorld);
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      for (const k of Object.keys(g.attributes)) if (!(k === 'position' || k === 'normal' || (uv && k === 'uv') || (vc && k === 'color'))) g.deleteAttribute(k);
      if (gr) grain(m, g);
      g.applyMatrix4(M4);
      if (M4.determinant() < 0) { const p = g.attributes; for (const k in p) { const a = p[k], n = a.itemSize; for (let i = 0; i < a.count; i += 3) for (let j = 0; j < n; j++) { const q = a.array[(i + 1) * n + j]; a.array[(i + 1) * n + j] = a.array[(i + 2) * n + j]; a.array[(i + 2) * n + j] = q; } } }
      g.clearGroups(); return g;
    });
    const mg = mergeGeometries(gs); if (!mg) continue;
    const m = new THREE.Mesh(mg, o.material); m.castShadow = o.castShadow; m.receiveShadow = o.receiveShadow; m.renderOrder = o.renderOrder; m.layers.mask = o.layers.mask;
    m.name = 'merged ' + list.length; root.add(m); dead.push(...list); gs.forEach(g => g.dispose());
  }
  dead.forEach(m => m.parent.remove(m));
  return root;
}

// lamps: [{ p: [x,y,z], I, R }] shine down; tables: [{x,z,hx,hz}] at tableY cast shadows. World coordinates, metres.
// Call apply(root) on furniture and figures alike. If direct lights stay on, lower them: the volume is added on top.
// Per cell: r - light on a face looking up, g - looking down (bounce), b - sideways.
export function lightVolume({ min, max, step = [0.34, 0.25, 0.34], lamps, tables = [], tableY = 0.62, floorAlbedo = 0.34, tableAlbedo = 0.75, amb = 0.04, color = '#FFD7A8' }) {
  const size = max.map((v, i) => v - min[i]), n = size.map((v, i) => Math.max(2, Math.round(v / step[i]) + 1));
  const [nx, ny, nz] = n, U = new Float32Array(nx * ny * nz), S = new Float32Array(nx * ny * nz);
  const X = i => min[0] + i / (nx - 1) * size[0], Yy = j => min[1] + j / (ny - 1) * size[1], Z = k => min[2] + k / (nz - 1) * size[2];
  for (const l of lamps) {
    const [lx, ly, lz] = l.p, R = l.R || 7;
    for (let k = 0; k < nz; k++) { const z = Z(k), dz = lz - z; if (Math.abs(dz) > R) continue;
      for (let i = 0; i < nx; i++) { const x = X(i), dx = lx - x, h2 = dx * dx + dz * dz; if (h2 > R * R) continue;
        for (let j = 0; j < ny; j++) { const y = Yy(j), dy = ly - y; if (dy <= 0.02) continue;
          const d2 = h2 + dy * dy + 0.12, d = Math.sqrt(d2), c = dy / d, win = 1 - h2 / (R * R); let E = l.I * c / d2 * win * win;
          if (y < tableY - 0.01 && ly > tableY) { const f = (tableY - y) / dy, tx = x + dx * f, tz = z + dz * f;
            for (const t of tables) { const a = Math.min(t.hx - Math.abs(tx - t.x), t.hz - Math.abs(tz - t.z)); if (a > -0.12) { E *= Math.max(0.06, -a / 0.12); break; } } }
          const q = (k * ny + j) * nx + i; U[q] += E * c; S[q] += E * Math.sqrt(Math.max(0, 1 - c * c)) * 0.32; } } }
  }
  // bounce: what glows below (floor and table tops), blurred over a couple of metres
  const jt = Math.min(ny - 1, Math.round((tableY + 0.05 - min[1]) / size[1] * (ny - 1))), src = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const x = X(i), z = Z(k), on = tables.some(t => Math.abs(x - t.x) < t.hx && Math.abs(z - t.z) < t.hz);
    src[k * nx + i] = on ? U[(k * ny + jt) * nx + i] * tableAlbedo : U[k * ny * nx + i] * floorAlbedo;
  }
  const blur = (a, r) => { const t = new Float32Array(a.length), o = new Float32Array(a.length);
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { let s = 0, w = 0; for (let q = -r; q <= r; q++) { const e = Math.min(nx - 1, Math.max(0, i + q)), g = Math.exp(-3 * q * q / (r * r)); s += a[k * nx + e] * g; w += g; } t[k * nx + i] = s / w; }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { let s = 0, w = 0; for (let q = -r; q <= r; q++) { const e = Math.min(nz - 1, Math.max(0, k + q)), g = Math.exp(-3 * q * q / (r * r)); s += t[e * nx + i] * g; w += g; } o[k * nx + i] = s / w; }
    return o; };
  const lo = blur(src, 2), hi = blur(src, Math.max(3, Math.round(3.2 / step[0])));
  const d = new Uint16Array(nx * ny * nz * 4), H = THREE.DataUtils.toHalfFloat;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const q = (k * ny + j) * nx + i, f = j / (ny - 1), b = lo[k * nx + i] * (1 - f) + hi[k * nx + i] * f;
    d[q * 4] = H(U[q] + b * 0.1 + amb); d[q * 4 + 1] = H(b + amb); d[q * 4 + 2] = H(S[q] + b * 0.55 + amb); d[q * 4 + 3] = H(1);
  }
  const t = new THREE.Data3DTexture(d, nx, ny, nz); t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  const u = { tVol: { value: t }, uVolMin: { value: new THREE.Vector3(...min) }, uVolSize: { value: new THREE.Vector3(...size) }, uVolC: { value: new THREE.Color(color) } };
  const patched = new WeakSet();
  const apply = root => root.traverse(o => { for (const m of [].concat(o.material || [])) if (m.isMeshStandardMaterial && !patched.has(m)) { patched.add(m); volPatch(m, u, n); } });
  return { u, apply, texture: t };
}
function volPatch(m, u, n) {
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey.call(m);
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r); Object.assign(sh.uniforms, u);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform highp sampler3D tVol; uniform vec3 uVolMin, uVolSize, uVolC;')
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        { vec3 wp = cameraPosition - vViewPosition * mat3(viewMatrix), wn = normal * mat3(viewMatrix);
          vec3 nn = vec3(${n.map(v => v + '.').join()}), q = (wp + wn * .1 - uVolMin) / uVolSize;
          vec3 e = textureLod(tVol, (q * (nn - 1.) + .5) / nn, 0.).rgb;
          vec3 ins = step(vec3(-.02), q) * step(q, vec3(1.02));
          irradiance += uVolC * (e.r * max(wn.y, 0.) + e.g * max(-wn.y, 0.) + e.b * (1. - abs(wn.y))) * ins.x * ins.y * ins.z; }`);
  };
  m.customProgramCacheKey = () => key + '|vol' + n.join();
  m.needsUpdate = true;
}

// geo is a plane in XY; rotate the returned mesh, not the geometry. The material keeps its map, light and shadows.
// blur: mip level of the reflection; k: strength; wet: GLSL expression 0..1, where the floor is smooth (vMW is world position);
// rough: GLSL expression added to the mip level; hide: objects the mirror skips. It draws the scene a second time: keep w, h small.
export function mirrorFloor(geo, mat, { w = 960, h = 540, k = 0.6, f0 = 0.06, blur = 2.2, rough = '0.', wet = '1.', hide = [] } = {}) {
  const R = new Reflector(geo, { textureWidth: w, textureHeight: h, clipBias: 0.002, multisample: 0 });
  const rt = R.getRenderTarget(); rt.texture.generateMipmaps = true; rt.texture.minFilter = THREE.LinearMipmapLinearFilter; rt.texture.magFilter = THREE.LinearFilter;
  const tm = R.material.uniforms.textureMatrix.value, u = { tMir: { value: rt.texture }, uMir: { value: tm }, uMirK: { value: k } };
  R.material.dispose(); R.material = mat;
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.call(mat);
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r); Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform mat4 uMir; out vec4 vMir; out vec3 vMW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvMir = uMir * vec4(position, 1.); vMW = (modelMatrix * vec4(position, 1.)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D tMir; uniform float uMirK; in vec4 vMir; in vec3 vMW;')
      .replace('#include <opaque_fragment>', `{
          vec2 mu = vMir.xy / vMir.w, px = 1. / vec2(textureSize(tMir, 0)); float wetK = ${wet};
          vec3 V = normalize(cameraPosition - vMW); mu += (normal * mat3(viewMatrix)).xz * .05;
          float lod = ${blur.toFixed(2)} + ${rough}, s = exp2(lod);
          vec3 rf = textureLod(tMir, mu, lod).rgb * .28;
          rf += (textureLod(tMir, mu + px * s * vec2(1., .4), lod).rgb + textureLod(tMir, mu + px * s * vec2(-.4, 1.), lod).rgb + textureLod(tMir, mu + px * s * vec2(-1., -.4), lod).rgb + textureLod(tMir, mu + px * s * vec2(.4, -1.), lod).rgb) * .18;
          float fr = (${f0.toFixed(3)} + (1. - ${f0.toFixed(3)}) * pow(1. - clamp(V.y, 0., 1.), 4.)) * uMirK * wetK;
          outgoingLight = mix(outgoingLight, rf, clamp(fr, 0., 1.)); }
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => key + '|mir' + wet + rough + blur + f0;
  if (hide.length) { const f = R.onBeforeRender; R.onBeforeRender = (...a) => { const v = hide.map(o => o.visible); hide.forEach(o => { o.visible = false; }); f.apply(R, a); hide.forEach((o, i) => { o.visible = v[i]; }); }; }
  R.userData.mir = u;
  return R;
}

// dir: brushing axis in object space ('x' | 'y' | 'z' | null); brush: frequency; vary: roughness spread; wave: normal wobble.
// Brushing fades out where it gets finer than a pixel, so it does not shimmer in the distance.
// The axis is that of the merged object: for parts turned different ways take make('wood') or make('brushed') from surfaces.js.
export function surf(m, { dir = null, brush = 60, vary = 0.12, wave = 0.02, scale = 2, tint = 0.06 } = {}) {
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey.call(m), F = n => Number(n).toFixed(4);
  const st = { x: `vec3(vSP.x * ${F(brush * 0.02)}, vSP.yz * ${F(brush)})`, y: `vec3(vSP.x * ${F(brush)}, vSP.y * ${F(brush * 0.02)}, vSP.z * ${F(brush)})`, z: `vec3(vSP.xy * ${F(brush)}, vSP.z * ${F(brush * 0.02)})` }[dir];
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r); sh.uniforms.tN = { value: noiseTex() };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nout vec3 vSP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSP = position;');
    const has = sh.fragmentShader.includes('sampler3D tN');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nin vec3 vSP;\n${has ? '' : NOISE}\nfloat gSurf, gBr;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        gSurf = fbm(vSP * ${F(scale)}, 3) - .5;
        gBr = ${st ? `(vn(${st}) - .5) * (1. - smoothstep(.4, 1.2, length(fwidth(vSP)) * ${F(brush)}))` : '0.'};
        diffuseColor.rgb *= 1. + ${F(tint)} * gSurf * 2. + ${F(tint)} * gBr;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + ${F(vary)} * (gSurf * 2. + gBr), .04, 1.);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = normalize(normal + ${F(wave)} * (vec3(vn(vSP * ${F(scale * 0.8)}), vn(vSP * ${F(scale * 0.8)} + 7.), 0.) - vec3(.5, .5, 0.)));`);
  };
  m.customProgramCacheKey = () => key + '|surf' + [dir, brush, vary, wave, scale, tint].join();
  return m;
}

// Runnable example: a lamp-lit room with tables on a dark mirror floor.
// const room = makeLitRoom(renderer); renderer.render(room.scene, room.camera)
export function makeLitRoom(renderer, { aspect = 16 / 9, lit = true } = {}) {
  const scene = new THREE.Scene(), root = new THREE.Group(); scene.background = new THREE.Color('#0B0D12'); scene.add(root);
  const std = (color, roughness, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const wood = std('#B58A5E', 0.55), steel = std('#A9AFB8', 0.38, 1), wall = std('#C9C4BB', 0.9), floor = std('#2A2D33', 0.6);
  const shade = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 3.6, 2.2) });
  const box = (w, h, d, x, y, z, m) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); root.add(o); return o; };
  const lamps = [], tables = [];
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) {
    const x = (i - 1) * 3, z = -k * 2.6;
    box(1.8, 0.05, 0.9, x, 0.72, z, wood); tables.push({ x, z, hx: 0.9, hz: 0.45 });
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(0.05, 0.7, 0.05, x + a * 0.82, 0.35, z + b * 0.38, steel);
    box(0.3, 0.42, 0.3, x + 0.4, 0.955, z, steel);
    const s = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.24, 0.16, 24), shade); s.position.set(x, 2.2, z); root.add(s);
    lamps.push({ p: [x, 2.1, z], I: 5, R: 6 });
  }
  box(12, 3.4, 0.1, 0, 1.7, -7.2, wall);
  const ground = lit ? mirrorFloor(new THREE.PlaneGeometry(14, 14), floor, { k: 0.8, blur: 3.4 }) : new THREE.Mesh(new THREE.PlaneGeometry(14, 14), floor);
  ground.rotation.x = -Math.PI / 2; ground.position.z = -2; scene.add(ground);
  if (lit) {
    surf(steel, { dir: 'y', brush: 90 }); surf(wood, { dir: 'x', brush: 40, vary: 0.15 });
    // metal shows only what surrounds it: put cards where its visible faces look, here behind the camera and to the sides
    const card = (w, h, x, y, z, c) => { const o = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(...c), side: THREE.DoubleSide })); o.position.set(x, y, z); o.lookAt(0, 1, 0); return o; };
    scene.environment = envFrom(renderer, [card(6, 1.2, 0, 4, 0.01, [4, 3, 2]), card(5, 5, 4, 2, 7, [2.6, 2.1, 1.6]), card(4, 5, -4, 2, 7, [0.5, 0.7, 1.1]), card(5, 4, -8, 2, 0, [0.7, 1, 1.5]), card(5, 4, 8, 2, 0, [1.8, 1.2, 0.8])], { bg: '#20242E' }); scene.environmentIntensity = 0.6;
    mergeStatic(root);
    lightVolume({ min: [-7, 0, -9], max: [7, 3.4, 5], lamps, tables, tableY: 0.72 }).apply(scene);
  } else for (const l of lamps) { const p = new THREE.PointLight('#FFD7A8', 3, 6); p.position.set(...l.p); scene.add(p); }
  const camera = new THREE.PerspectiveCamera(42, aspect, 0.1, 60); camera.position.set(1.6, 1.7, 5.2); camera.lookAt(0, 0.8, -2.5);
  return { scene, camera };
}
