/**
 * lib/xpbd/demo/render.js: small deferred renderer for simulated surfaces and strands. Every sub-frame draws a fresh set of light samples as shadow maps,
 * so the host's sub-frame average converges to area light shadows and true sky occlusion.
 */
import { V, M, halton } from '../../../core/math.js';
const LIGHTS = 12;
const FRAME = { ldir: `vec4f[${LIGHTS}]`, lcol: `vec4f[${LIGHTS}]`, lvp: `vec4f[${LIGHTS * 4}]`, skyA: 'vec4f', skyB: 'vec4f', floorC: 'vec4f', bound: 'vec4f', texel: 'f32', spec: 'i32', ssr: 'f32', floorY: 'f32' };
const MAT = { base: 'vec4f', a: 'vec4f', b: 'vec4f', kind: 'f32', id: 'f32', radius: 'f32', points: 'f32' };

const vsCode = (U) => /* wgsl */`
#include <view>
${U.wgsl}
struct SV { m: mat4x4f }
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> mt: Mat; @group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read> nrm: array<vec4f>; @group(0) @binding(4) var<storage, read> uvs: array<vec2f>; @group(0) @binding(5) var<storage, read> idx: array<u32>; @group(0) @binding(6) var<uniform> sv: SV;
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) t: vec3f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let k = idx[i]; var o: O; o.w = pos[k].xyz; o.p = view.viewProj * vec4f(o.w, 1.0); o.n = nrm[k].xyz; o.uv = uvs[k]; o.t = vec3f(0.0); return o; }
@vertex fn vsShadow(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return sv.m * vec4f(pos[idx[i]].xyz, 1.0); }
fn tangentAt(k: u32) -> vec3f { let j = k % u32(mt.points); let a = select(k - 1u, k, j == 0u); let b = select(k + 1u, k, j == u32(mt.points) - 1u); return normalize(pos[b].xyz - pos[a].xyz + vec3f(0.0, 1e-9, 0.0)); }
fn ribbon(vi: u32, ii: u32, first: u32) -> array<vec3f, 3> { let k = first + ii / (u32(mt.points) - 1u) * u32(mt.points) + ii % (u32(mt.points) - 1u); let c = array<vec2f, 6>(vec2f(0, -1), vec2f(1, -1), vec2f(1, 1), vec2f(0, -1), vec2f(1, 1), vec2f(0, 1))[vi]; let e = k + u32(c.x); return array<vec3f, 3>(pos[e].xyz, tangentAt(e), vec3f(c.y, f32(e), 0.0)); }
@vertex fn vsRibbon(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> O { let r = ribbon(vi, ii, u32(mt.b.w)); var o: O; let s = normalize(cross(r[1], view.eye - r[0])); let rad = max(mt.radius, 0.35 * length(view.eye - r[0]) * view.tanHalfFov * 2.0 / view.resolution.y); o.w = r[0] + s * r[2].x * rad; o.p = view.viewProj * vec4f(o.w, 1.0); o.n = s * r[2].x; o.t = r[1]; o.uv = uvs[u32(r[2].y)]; return o; }
@vertex fn vsRibbonShadow(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> @builtin(position) vec4f { let r = ribbon(vi, ii, u32(mt.b.w)); let d = vec3f(sv.m[0][2], sv.m[1][2], sv.m[2][2]); let s = normalize(cross(r[1], d)); return sv.m * vec4f(r[0] + s * r[2].x * mt.radius, 1.0); }
struct G { @location(0) n: vec4f, @location(1) t: vec4u }
@fragment fn fs(o: O, @builtin(front_facing) ff: bool) -> G { var g: G; let v = normalize(view.eye - o.w);
  let dx = dpdx(o.w); let dy = dpdy(o.w); let ux = dpdx(o.uv); let uy = dpdy(o.uv);
  if (mt.points > 0.0) { let x = clamp(length(o.n), 0.0, 1.0) * sign(dot(o.n, normalize(cross(o.t, v)))); let s = normalize(cross(o.t, v)); g.n = vec4f(normalize(s * x + v * sqrt(max(0.0, 1.0 - x * x))), mt.id + 0.5); g.t = vec4u(bitcast<vec3u>(normalize(o.t)), pack(o.uv)); return g; }
  var n = normalize(o.n); let gn = cross(dx, dy); let fl = select(1.0, -1.0, dot(gn, n) * dot(gn, v) < 0.0); n *= fl; let k = dot(n, v); if (k < 0.02) { n = normalize(n + v * (0.02 - k)); }
  let T = dx * uy.y - dy * ux.y; let sgn = sign(ux.x * uy.y - uy.x * ux.y); g.n = vec4f(n, mt.id + select(0.0, 0.5, fl > 0.0)); g.t = vec4u(bitcast<vec3u>(normalize(T * sgn + vec3f(1e-9, 0.0, 0.0))), pack(o.uv)); return g; }
fn pack(u: vec2f) -> u32 { let q = vec2u(clamp(u, vec2f(0.0), vec2f(1.0)) * 65535.0); return q.x | (q.y << 16u); }
`;

const shadeCode = (F, detail) => /* wgsl */`
#include <view>
#include <noise>
#include <pbr>
#include <color>
${F.wgsl}
struct Mats { m: array<vec4f, 64> }
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> f: Frame; @group(0) @binding(2) var<uniform> mats: Mats; @group(0) @binding(3) var gn: texture_2d<f32>; @group(0) @binding(4) var gt: texture_2d<u32>; @group(0) @binding(5) var gz: texture_depth_2d; @group(0) @binding(6) var sm: texture_depth_2d_array; @group(0) @binding(7) var cmp: sampler_comparison; @group(0) @binding(8) var prev: texture_2d<f32>;
fn sky(d: vec3f) -> vec3f { return mix(f.skyB.rgb, f.skyA.rgb, smoothstep(-0.15, 0.9, d.y)); }
// The boxes themselves are sampled as shadowed lights, so an escaping reflection ray only sees the sky.
fn env(d: vec3f) -> vec3f { return sky(d); }
fn vis(l: i32, p: vec3f, n: vec3f) -> f32 { let m = mat4x4f(f.lvp[l * 4], f.lvp[l * 4 + 1], f.lvp[l * 4 + 2], f.lvp[l * 4 + 3]); let nl = clamp(dot(n, f.ldir[l].xyz), 0.0, 1.0); let q = m * vec4f(p + n * f.texel * (1.0 + 2.0 * sqrt(1.0 - nl * nl)) + f.ldir[l].xyz * f.texel, 1.0); let uv = q.xy * vec2f(0.5, -0.5) + 0.5; if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || q.z > 1.0) { return 1.0; } return textureSampleCompareLevel(sm, cmp, uv, l, q.z); }
fn anisoD(h: vec3f, n: vec3f, t: vec3f, b: vec3f, ax: f32, ay: f32) -> f32 { let x = dot(h, t) / ax; let y = dot(h, b) / ay; let z = dot(h, n); let k = x * x + y * y + z * z; return 1.0 / (PI * ax * ay * k * k); }
struct Surf { alb: vec3f, spec: vec3f, ax: f32, ay: f32, metal: f32, sheen: f32, trans: f32, n: vec3f, t: vec3f }
${detail}
struct M { base: vec4f, a: vec4f, b: vec4f, kind: f32, id: f32, radius: f32, points: f32 }
fn mat(i: u32) -> M { let k = i * 4u; let e = mats.m[k + 3u]; return M(mats.m[k], mats.m[k + 1u], mats.m[k + 2u], e.x, e.y, e.z, e.w); }
fn floorShade(p: vec3f) -> vec3f { return f.floorC.rgb; }
// Screen space reflection against the previous sub-frame, falling back to floor and environment.
fn trace(p: vec3f, d: vec3f, n: vec3f, jit: f32) -> vec3f { let R = f.bound.w; 
  if (f.ssr > 0.0) { let L = R * 1.6; for (var i = 0; i < 28; i++) { let s = (f32(i) + jit) / 28.0; let q = p + n * R * 0.004 + d * L * s * s; let c = view.viewProj * vec4f(q, 1.0); if (c.w <= view.near) { break; } let uv = c.xy / c.w * vec2f(0.5, -0.5) + 0.5; if (any(uv <= vec2f(0.0)) || any(uv >= vec2f(1.0))) { break; } let px = vec2i(uv * view.resolution); let z = linearDepth(view, textureLoad(gz, px, 0)); let dz = c.w - z; let st = L * (2.0 * s + 0.03) / 28.0; if (dz > 0.0015 * R && dz < st * 1.6 + 0.02 * R) { return min(textureLoad(prev, px, 0).rgb, vec3f(12.0)); } } }
  if (d.y < 0.0) { let h = max(p.y - f.floorY, 0.0) / -d.y; return mix(f.floorC.rgb * f.floorC.w, sky(d), smoothstep(3.0 * R, 14.0 * R, h)); } return env(d); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy); let z = textureLoad(gz, px, 0); let ray = cameraRay(view, in.uv, vec2f(0.5)); if (z >= 1.0) { return vec4f(f.skyB.rgb * mix(0.55, 1.25, smoothstep(0.35, 0.0, abs(ray.d.y - 0.05))), 1.0); }
  let g = textureLoad(gn, px, 0); let gu = textureLoad(gt, px, 0); let m = mat(u32(g.w)); let front = fract(g.w) > 0.25; let p = worldFromDepth(view, in.uv + view.jitter * vec2f(0.0), z); let v = normalize(view.eye - p); var s = seedPixel(vec2u(px), view.seed);
  let cp = hash22(px); let uv = vec2f(vec2u(gu.w & 0xffffu, gu.w >> 16u)) / 65535.0; let ng = normalize(g.xyz); let tg = normalize(bitcast<vec3f>(gu.xyz)); let dist = length(view.eye - p);
  let sf = surface(m, p, uv, ng, tg, front, dist); let n = sf.n; var t = sf.t - n * dot(sf.t, n); let tl = dot(t, t); if (tl > 1e-6 && tl < 4.0) { t = normalize(t); } else { t = onb(n)[0]; } let b = cross(n, t); let nv = max(dot(n, v), 0.02); var c = vec3f(0.0); var occ = 0.0; var ow = 0.0;
  for (var l = 0; l < ${LIGHTS}; l++) { let L = f.ldir[l].xyz; let nl = dot(ng, L); let dl = dot(n, L); if (nl <= 0.0 && sf.trans <= 0.0) { if (l >= 8) { ow += 1.0; } continue; }
    if (nl <= 0.0) { c += sf.alb * sf.trans * f.lcol[l].rgb * (-nl) / PI * vis(l, p, -ng); continue; }
    let vs = vis(l, p, ng); if (l >= 8) { occ += vs; ow += 1.0; } if (vs <= 0.0 || dl <= 0.0) { continue; } let rad = f.lcol[l].rgb * vs;
    if (m.kind > 2.5) { let th = dot(tg, L); let tv = dot(tg, v); let sl = sqrt(max(0.0, 1.0 - th * th)); let a1 = asin(clamp(th, -1.0, 1.0)) + asin(clamp(tv, -1.0, 1.0)); let r1 = exp(-0.5 * pow((a1 + 0.1) / 0.14, 2.0)); let r2 = exp(-0.5 * pow((a1 - 0.14) / 0.26, 2.0)); c += rad * sl * (sf.alb * 0.35 + sf.spec * r1 * 0.55 + sf.alb * r2 * 1.1) * (0.35 + 0.65 * dl); continue; }
    var k = sf.alb * (1.0 - sf.metal) / PI * dl; if (sf.sheen >= 0.0) { let h = normalize(L + v); let vh = max(dot(v, h), 0.0); let F = sf.spec + (1.0 - sf.spec) * pow(1.0 - vh, 5.0) * select(0.6, 1.0, sf.metal > 0.5); let D = anisoD(h, n, t, b, sf.ax, sf.ay); let ga = 0.5 * (sf.ax + sf.ay); if (l < 8 || sf.metal < 0.5) { k += min(F * D * vSmith(nv, dl, ga) * dl, vec3f(60.0)); } let sn = sqrt(max(0.0, 1.0 - pow(dot(h, n), 2.0))); k += sf.sheen * sf.alb * pow(sn, 5.0) * dl; } c += rad * k; }
  let ao = occ / max(ow, 1.0);
  if (sf.metal > 0.5) { let B = mat3x3f(t, b, n); let ve = v * B; for (var i = 0; i < f.spec; i++) { let u = fract(cp + vec2f(0.754877666, 0.569840291) * f32(u32(i) + (view.seed % 4096u) * u32(f.spec))); let a = vec3f(sf.ax, sf.ay, 1.0); let vh = normalize(ve * a); let hh = sampleVNDF(vh, 1.0, u); let h = normalize(vec3f(hh.x * sf.ax, hh.y * sf.ay, max(hh.z, 1e-4))); let d = reflect(-ve, h); if (d.z <= 0.0) { continue; } let F = fresnelSchlick(max(dot(ve, h), 0.0), sf.spec); let wd = B * d; c += F * smithG1(d.z, 0.5 * (sf.ax + sf.ay)) * trace(p, wd, ng, rand(&s)) * mix(0.35 + 0.65 * ao, 1.0, 0.5) / f32(f.spec); } }
  else if (sf.sheen < 0.0) { for (var i = 0; i < 4; i++) { let u = fract(cp + vec2f(0.754877666, 0.569840291) * f32(u32(i) + (view.seed % 4096u) * 4u)); let o = diskSample(u) * sf.ax * 0.5; let d = reflect(-v, normalize(n + t * o.x + b * o.y)); let F = 0.02 + 0.14 * pow(1.0 - max(dot(v, n), 0.0), 5.0); c += 0.25 * F * trace(p, d, ng, rand(&s)); } }
  if (m.kind < 0.5) { c = mix(c, f.skyB.rgb * 1.25, smoothstep(3.0, 11.0, length(p.xz - f.bound.xz) / f.bound.w)); }
  return vec4f(c, 1.0);
}`;

export class Renderer {
  /** scene: { items, bound: [center, radius], boxes: [{dir, up, size:[tanU,tanV], color, n}...3], sky: [top, horizon], floorColor, detail (WGSL fn surface) } */
  constructor(gpu, scene, { width, height, shadow = 1536, spec = 6 }) {
    this.gpu = gpu; this.scene = scene; this.U = gpu.uniforms('Mat', MAT); this.F = gpu.uniforms('Frame', FRAME); this.SV = gpu.uniforms('SV', { m: 'mat4x4f' }); this.spec = spec; this.res = shadow;
    const code = vsCode(this.U), T = ['rgba16float', 'rgba32uint'];
    this.gb = gpu.raster({ code, vs: 'vs', fs: 'fs', targets: T, depth: {}, label: 'gbuffer' }); this.gbR = gpu.raster({ code, vs: 'vsRibbon', fs: 'fs', targets: T, depth: {}, label: 'gbufferRibbon' }); this.sh = gpu.raster({ code, vs: 'vsShadow', fs: null, depth: { slope: 1.5, bias: 1 }, label: 'shadow' }); this.shR = gpu.raster({ code, vs: 'vsRibbonShadow', fs: null, depth: {}, label: 'shadowRibbon' });
    this.shade = gpu.screen({ label: 'shade', code: shadeCode(this.F, scene.detail) }); this.gn = gpu.texture({ size: [width, height], format: 'rgba16float' }); this.gt = gpu.texture({ size: [width, height], format: 'rgba32uint', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }); this.gz = gpu.texture({ size: [width, height], format: 'depth32float' }); this.prev = gpu.texture({ size: [width, height] }); this.sm = gpu.texture({ size: [shadow, shadow, LIGHTS], array: true, format: 'depth32float' });
    this.mats = gpu.buffer(16 * 64, { usage: GPUBufferUsage.UNIFORM }); this.n = 0; this.first = true; this.setMaterials();
  }
  setMaterials() { const d = new Float32Array(256); this.scene.items.forEach((it, i) => { const m = it.mat; d.set([...(m.base || [0.5, 0.5, 0.5]), m.rough ?? 0.4, ...(m.a || [0, 0, 0, 0]), ...(m.b || [0, 0, 0, 0]), m.kind || 0, i, it.radius || 0, it.points || 0], i * 16); }); this.gpu.flush(); this.gpu.write(this.mats, d); this.md = d; }
  _lights() {
    const { bound: [c, R], boxes, sky } = this.scene, dir = [], col = [], vp = [], k = this.n++; let l = 0;
    boxes.forEach((b, bi) => { const cnt = [4, 3, 1][bi], C = V.norm(b.dir), r = V.norm(V.cross(b.up || [0, 1, 0], C)), u = V.cross(C, r); for (let i = 0; i < cnt; i++, l++) { const j = k * cnt + i + 1, x = halton(j, 2) * 2 - 1, y = halton(j, 3) * 2 - 1, px = x * b.size[0], py = y * b.size[1], q = V.mad(V.mad(C, r, px), u, py), w = (4 * b.size[0] * b.size[1]) / (1 + px * px + py * py) ** 1.5 / cnt, e = 0.65 + 0.35 * (1 - 0.5 * (x * x + y * y)); dir.push([...V.norm(q), 0]); col.push([...V.mul(b.color, w * e), 0]); } });
    for (let i = 0; i < 4; i++, l++) { const j = k * 4 + i + 1, y = halton(j, 2), a = 6.2831853 * halton(j, 3), s = Math.sqrt(1 - y * y); dir.push([Math.cos(a) * s, y, Math.sin(a) * s, 0]); const t = Math.min(1, Math.max(0, (y + 0.15) / 1.05)), w = t * t * (3 - 2 * t); col.push([...V.mul(V.lerp(sky[1], sky[0], w), 6.2831853 / 4), 0]); }
    this.vps = dir.map((d) => { const D = d.slice(0, 3), up = Math.abs(D[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0], m = M.mul(M.ortho(-R, R, -R, R, 0, 4 * R), M.lookAt(V.mad(c, D, 2 * R), c, up)); return m; });
    for (const m of this.vps) for (let i = 0; i < 4; i++) vp.push([m[i * 4], m[i * 4 + 1], m[i * 4 + 2], m[i * 4 + 3]]);
    this.F.set({ ldir: dir, lcol: col, lvp: vp, skyA: [...sky[0], 0], skyB: [...sky[1], 0], floorC: [...this.scene.floorColor, this.scene.floorLight ?? 1], bound: [...c, R], texel: (2 * R) / this.res, spec: this.spec, ssr: this.first ? 0 : 1, floorY: this.scene.floorY || 0 });
  }
  render(target, view) {
    const g = this.gpu, items = this.scene.items.filter((x) => x.visible !== false); this._lights();
    const matOf = (it) => { const i = this.scene.items.indexOf(it), d = this.md; return { base: d.slice(i * 16, i * 16 + 4), a: d.slice(i * 16 + 4, i * 16 + 8), b: [d[i * 16 + 8], d[i * 16 + 9], d[i * 16 + 10], it.first || 0], kind: d[i * 16 + 12], id: i, radius: it.radius || 0, points: it.points || 0 }; };
    const bind = (it) => ({ view, mt: it._b, sv: this.SV, pos: it.position, nrm: it.normal, uvs: it.uv, idx: it.index }); const us = new Map(); for (const it of items) { this.U.set(matOf(it)); it._b = this.U.binding; }
    for (let l = 0; l < LIGHTS; l++) { this.SV.set({ m: this.vps[l] }); const p = g.pass([], { depth: this.sm.view({ layer: l }) }); for (const it of items) if (it.shadow !== false) it.points ? this.shR.draw(p, bind(it), 6, it.count) : this.sh.draw(p, bind(it), it.count, 1, it.firstIndex || 0); p.end(); }
    const p = g.pass([this.gn, this.gt], { depth: this.gz }); for (const it of items) it.points ? this.gbR.draw(p, bind(it), 6, it.count) : this.gb.draw(p, bind(it), it.count, 1, it.firstIndex || 0); p.end();
    this.shade.full({ view, f: this.F, mats: { buffer: this.mats }, gn: this.gn, gt: this.gt, gz: this.gz, sm: this.sm, cmp: g.samplers.shadow, prev: this.prev }, target); g.copyTex(target, this.prev); this.first = false;
  }
  dispose() { for (const t of [this.gn, this.gt, this.gz, this.prev, this.sm]) t.destroy(); this.mats.destroy(); for (const u of [this.U, this.F, this.SV]) u.destroy(); }
}
/** Static mesh -> renderer item buffers. */
export function meshItem(gpu, m, mat) { const n = m.positions.length / 3, p = new Float32Array(n * 4), q = new Float32Array(n * 4); for (let i = 0; i < n; i++) { p.set(m.positions.subarray(i * 3, i * 3 + 3), i * 4); q.set(m.normals.subarray(i * 3, i * 3 + 3), i * 4); } return { position: gpu.buffer(p), normal: gpu.buffer(q), uv: gpu.buffer(m.uvs || new Float32Array(n * 2)), index: gpu.buffer(m.indices), count: m.indices.length, mat, mesh: m }; }
export function solverItem(s, body, mat) { return { position: s.position, normal: s.normal, uv: s.uv, index: s.index, firstIndex: body.firstIndex, count: body.indexCount, mat }; }
/** Surface of revolution from a profile [[r, y], ...]. */
export function revolve(profile, seg = 128) { const P = [], N = [], T = [], I = [], n = profile.length; for (let j = 0; j < n; j++) { const a = profile[Math.max(0, j - 1)], b = profile[Math.min(n - 1, j + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; for (let i = 0; i <= seg; i++) { const t = (i / seg) * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t); P.push(profile[j][0] * c, profile[j][1], profile[j][0] * s); N.push((dy / l) * c, -dx / l, (dy / l) * s); T.push(i / seg, j / (n - 1)); if (j < n - 1 && i < seg) { const k = j * (seg + 1) + i; I.push(k, k + seg + 1, k + 1, k + 1, k + seg + 1, k + seg + 2); } } } return { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(T), indices: Uint32Array.from(I) }; }
export function sphereMesh(r, seg = 128) { return revolve(Array.from({ length: seg / 2 + 1 }, (_, i) => { const a = (i / (seg / 2)) * Math.PI; return [r * Math.sin(a), -r * Math.cos(a)]; }), seg); }
export function planeMesh(R, y = 0) { return { positions: Float32Array.from([-R, y, -R, R, y, -R, R, y, R, -R, y, R]), normals: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]), indices: Uint32Array.from([0, 2, 1, 0, 3, 2]) }; }
