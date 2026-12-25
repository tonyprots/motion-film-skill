/** lib/mesh demo: a GPU isosurface that opens from a solid pebble into a lattice; a gallery of generated solids; subdivision and remeshing with real topology. */
import * as L from '../index.js';
import { Studio } from './studio.js';
import { orbit, ease, Q, V, drift } from '../../../core/math.js';

const FIELD = (U) => /* wgsl */`
#include <noise>
#include <sdf>
${U.wgsl}
@group(1) @binding(0) var<uniform> f: FieldU;
fn isoField(p: vec3f) -> f32 {
  let r = vec3f(0.98, 0.8, 0.9); let q = p / r; let lq = length(q); let body = (lq - 1.0) * min(lq / max(length(p / (r * r)), 1e-3), 1.0) + 0.035 * gnoise(p * 1.7 + 3.0); if (body > 0.35) { return body; }
  let warp = 0.55 * vec3f(gnoise(p * 1.3 + 7.0), gnoise(p * 1.3 + 19.0), gnoise(p * 1.3 + 37.0)); let k = f.freq * (1.0 + 0.12 * p.y); let w = p * k + warp + vec3f(0.0, f.phase, f.phase * 0.6);
  let gy = dot(sin(w), cos(w.yzx)); let front = dot(p, normalize(vec3f(0.75, 0.5, 0.35))) + 0.22 * gnoise(p * 2.1 + 11.0); let open = smoothstep(f.front - 0.28, f.front + 0.28, front);
  let shell = (abs(gy) - mix(1.75, f.thick, sqrt(open))) / (k * 1.35);
  let core = length(p - vec3f(0.0, 0.02, 0.0)) - 0.3; return smin(smax(body, shell, 0.045), core, 0.03);
}`;

const T = L.transform, rest = (m, x, z, { yaw = 0, y = 0 } = {}) => { const r = T(m, { rotate: Q.axis([0, 1, 0], yaw) }), b = L.bounds(r); return T(r, { translate: [x, y - b.min[1], z] }); }, tilt = (m, ax, a) => T(m, { rotate: Q.axis(ax, a) });
const P = { bone: { albedo: [0.72, 0.68, 0.6], rough: 0.46, texture: 0.35 }, clay: { albedo: [0.46, 0.17, 0.08], rough: 0.7, texture: 0.9 }, brass: { albedo: [0.95, 0.62, 0.34], rough: 0.23, metal: 1, texture: 0.35 }, steel: { albedo: [0.56, 0.57, 0.58], rough: 0.29, metal: 1, texture: 0.25 }, ink: { albedo: [0.035, 0.038, 0.045], rough: 0.22, texture: 0.2 }, sage: { albedo: [0.2, 0.27, 0.2], rough: 0.45, texture: 0.5 }, stone: { albedo: [0.33, 0.31, 0.29], rough: 0.85, texture: 1 }, ochre: { albedo: [0.62, 0.36, 0.1], rough: 0.5, texture: 0.5 } };

function gallery() {
  const gear = () => { const o = [], n = 18; for (let i = 0; i < n; i++) for (const [a, r] of [[-0.3, 0.36], [-0.17, 0.44], [0.17, 0.44], [0.3, 0.36]]) { const t = (i + a) / n * 2 * Math.PI; o.push([r * Math.cos(t), r * Math.sin(t)]); } return o; }, holes = [L.circle({ radius: 0.09, segments: 40 }), ...[0, 1, 2, 3, 4].map((i) => L.circle({ radius: 0.062, segments: 32, center: [0.23 * Math.cos(i * 1.2566), 0.23 * Math.sin(i * 1.2566)] }))];
  const rock = L.displace(L.icosphere({ radius: 0.34, detail: 6 }), ([x, y, z]) => 0.16 * L.fbm3(x * 3, y * 3, z * 3, 3) - 0.07 * Math.max(0, L.ridged3(x * 7, y * 7, z * 7, 4) - 0.45) + 0.012 * L.fbm3(x * 30, y * 30, z * 30, 3));
  const low = L.flatNormals(L.simplify(L.displace(L.icosphere({ radius: 0.3, detail: 5 }), ([x, y, z]) => 0.2 * L.fbm3(x * 2.4 + 5, y * 2.4, z * 2.4, 3)), { triangles: 150 }));
  let cage = L.boxCage({ size: 0.3 }); cage = L.extrudeFaces(cage, [0, 1, 2, 3, 4, 5], { distance: 0.2, scale: 0.55, twist: 0.5 }); cage = L.extrudeFaces(cage, [0, 1, 2, 3, 4, 5], { distance: 0.07, scale: 1.9, twist: 0.3 }); const jack = L.catmullClark(cage, { levels: 4 });
  const tets = L.tetEllipsoid({ radii: [0.34, 0.42, 0.34], cell: 0.24 }), te = []; for (let i = 0; i < tets.edges.length; i += 2) { const [a, b] = [tets.edges[i], tets.edges[i + 1]].map((v) => [...tets.positions.subarray(v * 3, v * 3 + 3)]); te.push(L.tube([a, b], { radius: 0.0075, segments: 8, caps: 'none' })); } for (let v = 0; v < tets.positions.length; v += 3) te.push(T(L.icosphere({ radius: 0.017, detail: 2 }), { translate: [...tets.positions.subarray(v, v + 3)] })); const strut = L.merge(te.map(({ positions, normals, indices }) => ({ positions, normals, indices })));
  const vase = L.spline([[0.14, 0, 0], [0.27, 0.22, 0], [0.24, 0.48, 0], [0.1, 0.72, 0], [0.095, 0.86, 0], [0.16, 0.98, 0]], { samples: 70 }).map((p) => [p[0], p[1]]), inner = vase.slice().reverse().map(([r, y]) => [Math.max(r - 0.016, 0.01), Math.max(y, 0.03)]);
  const list = [ // back row, middle row, front row
    [rest(L.lathe({ profile: [[0, 0], ...vase, ...inner, [0, 0.03]], segments: 128 }), -1.95, -0.75), P.bone], [rest(L.sweep(L.star({ points: 6, outer: 0.17, inner: 0.105 }), [[0, 0, 0], [0, 0.35, 0], [0, 0.7, 0], [0, 1.05, 0], [0, 1.4, 0]].flatMap((p, i, a) => (i < 4 ? Array.from({ length: 30 }, (_, k) => V.lerp(p, a[i + 1], k / 30)) : [p])), { twist: 3.4, scale: (s) => 1 - 0.35 * s, crease: 30 }), -1.02, -1.2), P.ink],
    [rest(L.tube(L.curve(L.torusKnot({ p: 2, q: 5, radius: 0.36, tube: 0.16 }), { samples: 520, closed: true }), { radius: 0.056, closed: true, segments: 32 }), 0, 0, { yaw: 0.3 }), P.brass], [rest(strut, 1.12, -0.95, { yaw: 0.4 }), P.steel], [rest(L.cone({ radius: 0.3, height: 0.85, segments: 128, bevel: 0.03 }), 2.0, -0.85), P.ochre],
    [rest(jack, -1.05, 0.02, { yaw: 0.5 }), P.sage], [rest(rock, 1.0, 0.15, { yaw: 1.1, y: -0.035 }), P.stone],
    [rest(L.box({ size: [0.42, 0.42, 0.42], bevel: 0.055, bevelSegments: 6 }), -1.9, 0.35, { yaw: 0.55 }), P.clay], [T(L.extrude(gear(), { depth: 0.12, holes, bevel: 0.014 }), { rotate: Q.mul(Q.axis([0, 1, 0], -0.35), Q.axis([1, 0, 0], -Math.PI / 2)), translate: [-0.55, 0.06, 0.85] }), P.steel],
    [rest(L.torus({ radius: 0.24, tube: 0.085, segments: 128 }), 0.42, 0.95), P.ink], [rest(low, 1.72, 0.55, { yaw: 0.3, y: -0.03 }), P.bone], [rest(tilt(L.capsule({ radius: 0.095, height: 0.36 }), [0, 0, 1], Math.PI / 2), -1.32, 1.02, { yaw: -0.5 }), P.ochre],
    [rest(L.tube(L.curve(L.helix({ radius: 0.13, height: 0.5, turns: 6 }), { samples: 420 }), { radius: 0.02, segments: 16 }), 1.15, 0.95), P.brass], [rest(L.sphere({ radius: 0.09, segments: 96, rings: 48 }), 0.02, 1.3), P.clay], [rest(L.cylinder({ radius: 0.13, height: 0.16, bevel: 0.016, segments: 96 }), 1.6, 1.25), P.sage]];
  list[2][0] = T(list[2][0], { translate: [0, 0, -0.35] });
  return list;
}
function topology() {
  let cage = L.boxCage({ size: 0.27 }); cage = L.extrudeFaces(cage, [0, 1, 2, 3, 4, 5], { distance: 0.2, scale: 0.6, twist: 0.2 }); cage = L.extrudeFaces(cage, [0, 1, 2, 3, 4, 5], { distance: 0.1, scale: 1.7, twist: 0.2 });
  const w = (c, wire) => ({ ...c, wire }), out = [];
  [0, 1, 2, 4].forEach((l, i) => { const m = l ? L.catmullClark(cage, { levels: l, normals: l < 2 ? 1 : 'smooth' }) : L.creaseNormals(L.cageToMesh(cage), 1); out.push([rest(m, -1.95 + i * 1.3, -0.95, { yaw: 0.5 }), w([P.clay, P.ochre, P.bone, P.bone][i], [-1.6, -1.3, -1, 0][i])]); });
  // the same solid as clumsy lathe triangles, isotropic triangles, and a quadric-simplified version of those
  const src = L.displace(L.sphere({ radius: 0.27, segments: 40, rings: 40 }), ([x, y, z]) => 0.16 * L.fbm3(x * 3.8 + 2, y * 3.8, z * 3.8, 2)), iso = L.remesh(src, { edgeLength: 0.046, featureAngle: 180 }), low = L.flatNormals(L.simplify(iso, { triangles: 260 }));
  [src, iso, low].forEach((m, i) => out.push([rest(m, -1.3 + i * 1.3, 0.75, { y: -0.02 }), w([P.sage, P.stone, P.bone][i], [1, 1.1, 1.3][i])])); return out;
}
const rects = (o = {}) => [{ center: [-3.4, 3.3, 1.1], u: [0.32, 0, 1.0], v: [0.6, 0.62, -0.2], radiance: [21, 19.2, 17] }, { center: [5.2, 2.7, -3.9], u: [0.5, 0, 0.67], v: [0, 1.9, 0], radiance: [9, 10.6, 13] }, { center: [-5.4, 2.3, -3.8], u: [0.6, 0, -0.85], v: [0, 1.3, 0], radiance: [6, 4.2, 2.8] }].map((r, i) => { const t = o.center || [0, 0.4, 0], n = V.cross(r.u, r.v), f = V.dot(n, V.sub(t, r.center)) < 0; const c = o.offset ? V.add(r.center, o.offset) : r.center; return { ...r, center: c, u: f ? V.mul(r.u, -1) : r.u, radiance: V.mul(r.radiance, i ? o.rim ?? 1 : o.key ?? 1) }; });

export default {
  id: 'mesh', number: 0, title: 'Geometry toolkit', category: 'Library', summary: 'Marching cubes on the GPU, generated solids, subdivision, and signed distance volumes used for the lighting itself.', techniques: ['Marching cubes', 'Prefix sums', 'Catmull-Clark subdivision', 'Jump flooding'], seed: 3,
  params: { frequency: { label: 'Lattice frequency', value: 8.6, min: 4, max: 16 }, thickness: { label: 'Wall thickness', value: 0.42, min: 0.15, max: 1 }, flow: { label: 'Lattice drift', value: 0.32, min: 0, max: 2 }, key: { label: 'Key light', value: 1, min: 0, max: 3 }, rim: { label: 'Rim light', value: 1, min: 0, max: 3 }, ambient: { label: 'Ambient', value: 1, min: 0, max: 3 } },
  quality: { preview: { grid: 160, rays: 2, shadow: 1024 }, high: { grid: 256, rays: 4, shadow: 2048, subframes: 4 }, cinematic: { grid: 256, rays: 4, shadow: 3072, subframes: 16 } },
  post: { exposure: 0.35, bloom: 0.025, vignette: 0.3, contrast: 1.12, saturation: 1.02, grain: 0.012 }, film: ['field', 'gallery', 'topology'],
  shots: {
    field: { duration: 7, camera: (t, { u }) => ({ eye: orbit([0, 0.72, 0], 4.9 - 0.75 * ease.inOut(u), 38 - 46 * ease.inOut(u), 13 + 5 * u), target: [0.05, 0.74, 0], fov: 30, aperture: 0.012, focus: 3.9 - 0.6 * ease.inOut(u) }) },
    gallery: { duration: 6, camera: (t, { u }) => { const e = ease.inOut(u); return { eye: V.lerp([-2.5, 0.95, 4.5], [1.9, 1.35, 4.2], e), target: V.lerp([-0.55, 0.36, 0], [0.3, 0.32, -0.1], e), fov: 31, aperture: 0.018, focus: 4.55 }; } },
    topology: { duration: 5, camera: (t, { u }) => { const e = ease.inOut(u); return { eye: V.lerp([-1.7, 2.35, 4.6], [1.3, 2.0, 4.7], e), target: V.lerp([-0.3, 0.34, 0], [0.1, 0.34, 0], e), fov: 33, aperture: 0.012, focus: 4.6 }; } },
  },
  async create({ gpu, params, q, width, height, shotName }) {
    const field = shotName === 'field', st = new Studio(gpu, { width, height, center: field ? [0, 0.75, 0] : [0, 0.45, 0], radius: field ? 1.35 : 2.75, shadowSize: q.shadow, rays: q.rays });
    if (field) {
      const F = gpu.uniforms('FieldU', { freq: 'f32', thick: 'f32', phase: 'f32', front: 'f32' }), n = q.grid, S = 1.12, base = 0.74, iso = new L.Isosurface(gpu, { dims: [n, Math.round(n * 0.75 / 4) * 4, n], min: [-S, -base, -S], max: [S, -base + S * 2 * (Math.round(n * 0.75 / 4) * 4) / n, S], field: FIELD(F), lipschitz: 1.8, capped: true, maxVertices: 1.6e6 });
      const lift = new Lifted(gpu, iso, base); // the field lives around the origin, the studio floor is y = 0
      return { lens: 'global', render({ target, view, sub, subCount, time, t }) { F.set({ freq: params.frequency, thick: params.thickness, phase: time * params.flow, front: 1.25 - 2.75 * ease.inOut((t - 0.4) / 5.4) }); iso.run({ binds: { f: F } }); lift.run(); st.render({ target, view, sub, subCount, mesh: lift, volume: { texture: iso.field, min: V.add(iso.min, [0, base, 0]), max: V.add(iso.max, [0, base, 0]), cell: iso.cell[0], scale: 0.7 }, rects: rects({ key: params.key, rim: params.rim }), mode: 1, ambient: params.ambient, floor: [0.1, 0.093, 0.085], time }); }, dispose() { st.destroy(); iso.destroy(); lift.destroy(); F.destroy(); } };
    }
    const items = shotName === 'gallery' ? gallery() : topology(), all = L.merge(items.map(([m]) => m)), mesh = new L.GpuMesh(gpu, all, { attribute: all.partIds }), g = L.fitGrid(all, { resolution: shotName === 'gallery' ? 384 : 320, padding: 6 }), sdf = await new L.MeshSDF(gpu, g).build(mesh);
    return { lens: 'global', render({ target, view, sub, subCount, time }) { st.render({ target, view, sub, subCount, mesh, pulled: true, volume: { texture: sdf.texture, min: g.min, max: g.max, cell: g.cell }, rects: rects({ key: params.key * 1.05, rim: params.rim }), materials: items.map((i) => i[1]), ambient: params.ambient, floor: [0.105, 0.098, 0.09], time }); }, dispose() { st.destroy(); mesh.destroy(); sdf.destroy(); } };
  },
};
/** Moves an isosurface up by h, in place, with an indirect dispatch over its vertices: the pattern for any GPU post-process of extracted geometry. */
class Lifted {
  constructor(gpu, iso, h) { this.gpu = gpu; this.iso = iso; this.positions = iso.positions; this.normals = iso.normals; this.indices = iso.indices; this.ind = gpu.buffer(128); this.k = gpu.kernel({ label: 'lift', code: `@group(0) @binding(0) var<storage, read_write> positions: array<vec4f>; @group(0) @binding(1) var<storage, read> a: array<u32>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { if (id.x < a[24]) { positions[id.x].y += ${h}; } }` }); }
  run() { this.gpu.copy(this.iso.args, this.ind, 128); this.k.indirect({ positions: this.positions, a: this.iso.args }, this.ind, L.ISO_ARGS.dispatchVertices); }
  draw(p, r, b) { this.iso.draw(p, r, b); } drawPulled(p, r, b) { this.iso.drawPulled(p, r, b); } destroy() { this.ind.destroy(); }
}
