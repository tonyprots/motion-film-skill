/** lib/pathtrace/geometry.js — procedural meshes in the PHENOMENA mesh convention. Pure JS. */
const PI = Math.PI, sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Area-weighted smooth normals; pass `out` to reuse memory. */
export function computeNormals(positions, indices, out = new Float32Array(positions.length)) {
  out.fill(0); const n = indices.length; for (let i = 0; i < n; i += 3) { const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3, x = positions[a], y = positions[a + 1], z = positions[a + 2], ux = positions[b] - x, uy = positions[b + 1] - y, uz = positions[b + 2] - z, vx = positions[c] - x, vy = positions[c + 1] - y, vz = positions[c + 2] - z, nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; out[a] += nx; out[a + 1] += ny; out[a + 2] += nz; out[b] += nx; out[b + 1] += ny; out[b + 2] += nz; out[c] += nx; out[c + 1] += ny; out[c + 2] += nz; }
  for (let i = 0; i < out.length; i += 3) { const l = 1 / (Math.hypot(out[i], out[i + 1], out[i + 2]) || 1); out[i] *= l; out[i + 1] *= l; out[i + 2] *= l; } return out;
}
/** Parametric surface f(u, v) -> [x,y,z], u,v in 0..1. closeU / closeV weld the normals across the seam. */
export function surface(f, nu, nv, { closeU = false, closeV = false, flip = false } = {}) {
  const w = nv + 1, positions = new Float32Array((nu + 1) * w * 3), uvs = new Float32Array((nu + 1) * w * 2), indices = new Uint32Array(nu * nv * 6); let k = 0;
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) { const o = i * w + j; positions.set(f(closeU && i === nu ? 0 : i / nu, closeV && j === nv ? 0 : j / nv), o * 3); uvs[o * 2] = i / nu; uvs[o * 2 + 1] = j / nv; }
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * w + j, b = a + w; if (flip) indices.set([a, a + 1, b, b, a + 1, b + 1], k); else indices.set([a, b, a + 1, b, b + 1, a + 1], k); k += 6; }
  const normals = computeNormals(positions, indices), weld = (a, b) => { const n = unit([normals[a * 3] + normals[b * 3], normals[a * 3 + 1] + normals[b * 3 + 1], normals[a * 3 + 2] + normals[b * 3 + 2]]); normals.set(n, a * 3); normals.set(n, b * 3); };
  if (closeV) for (let i = 0; i <= nu; i++) weld(i * w, i * w + nv); if (closeU) for (let j = 0; j <= nv; j++) weld(j, nu * w + j); return { positions, normals, uvs, indices };
}
/** Surface of revolution about +Y. profile: [[r, y], ...] ordered bottom outside -> top. Hard edges: repeat a point. */
export function lathe(profile, segments = 128) {
  const parts = []; let run = [profile[0]]; for (let i = 1; i <= profile.length; i++) { const p = profile[i], q = run[run.length - 1]; if (!p || (p[0] === q[0] && p[1] === q[1])) { if (run.length > 1) { const r = run, m = r.length - 1; parts.push(surface((u, v) => { const j = Math.round(v * m), a = u * 2 * PI; return [r[j][0] * Math.cos(a), r[j][1], r[j][0] * Math.sin(a)]; }, segments, m, { closeU: true, flip: true })); } run = p ? [p] : []; } else run.push(p); } return merge(...parts);
}
/** Rounded-edge profile helper for lathe: puck of radius r, height h, bevel b, optional concave dish depth. */
export function puckProfile(r, h, b, steps = 8) { const p = [[0, 0], [r - b, 0]]; for (let i = 0; i <= steps; i++) { const a = i / steps * PI / 2; p.push([r - b + b * Math.sin(a), b - b * Math.cos(a)]); } for (let i = 0; i <= steps; i++) { const a = i / steps * PI / 2; p.push([r - b + b * Math.cos(a), h - b + b * Math.sin(a)]); } p.push([0, h]); return p; }
export function torus(R, r, nu = 256, nv = 64, squash = 1) { return surface((u, v) => { const a = u * 2 * PI, b = v * 2 * PI, q = R + r * Math.cos(b); return [q * Math.cos(a), r * squash * Math.sin(b), q * Math.sin(a)]; }, nu, nv, { closeU: true, closeV: true, flip: true }); }
/** UV sphere with optional radial displacement disp(dir) -> metres. */
export function sphere(radius = 1, nu = 128, nv = 64, disp = null) { return surface((u, v) => { const a = u * 2 * PI, b = Math.min(Math.max(v, 1e-4), 1 - 1e-4) * PI, d = [Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)], r = radius + (disp ? disp(d) : 0); return [d[0] * r, d[1] * r, d[2] * r]; }, nu, nv, { closeU: true }); }
/** Photographic sweep: floor that curves up into a wall. Floor at y = 0, wall at z = -depth. */
export function sweep({ width = 6, depth = 1.5, front = 3, radius = 0.8, height = 3, segments = 96 } = {}) {
  const prof = [[front, 0], [-(depth - radius), 0]]; for (let i = 1; i <= segments; i++) { const a = i / segments * PI / 2; prof.push([-(depth - radius) - radius * Math.sin(a), radius - radius * Math.cos(a)]); } prof.push([-depth, height]); const m = prof.length - 1;
  const g = surface((u, v) => { const p = prof[Math.round(v * m)]; return [(u - 0.5) * width, p[1], p[0]]; }, 8, m, { flip: false }); for (let i = 0; i < g.positions.length / 3; i++) { const j = i % (m + 1), a = j <= 1 ? 0 : j > segments + 1 ? PI / 2 : (j - 1) / segments * PI / 2; g.normals.set([0, Math.cos(a), Math.sin(a)], i * 3); } return g;
}
/** Merge meshes (all with the same attributes). */
export function merge(...m) { const out = {}; for (const k of ['positions', 'normals', 'uvs']) if (m.every((x) => x[k])) { const a = new Float32Array(m.reduce((s, x) => s + x[k].length, 0)); let o = 0; for (const x of m) { a.set(x[k], o); o += x[k].length; } out[k] = a; } const idx = new Uint32Array(m.reduce((s, x) => s + x.indices.length, 0)); let o = 0, v = 0; for (const x of m) { for (let i = 0; i < x.indices.length; i++) idx[o + i] = x.indices[i] + v; o += x.indices.length; v += x.positions.length / 3; } out.indices = idx; return out; }
/** Flat-shaded convex solid from planes [nx, ny, nz, d] (inside: n.p <= d). No normals: the tracer uses exact facet normals. */
export function convex(planes, size = 10) {
  const positions = [], uvs = []; planes = planes.map(([x, y, z, d]) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l, d / l]; });
  planes.forEach((p, i) => { const n = p, t = unit(Math.abs(n[1]) < 0.9 ? cross(n, [0, 1, 0]) : cross(n, [1, 0, 0])), b = cross(n, t); let poly = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [0, 1, 2].map((k) => n[k] * p[3] + (t[k] * u + b[k] * v) * size));
    for (let j = 0; j < planes.length && poly.length; j++) { if (j === i) continue; const q = planes[j], out = []; for (let k = 0; k < poly.length; k++) { const a = poly[k], c = poly[(k + 1) % poly.length], da = dot(q, a) - q[3], dc = dot(q, c) - q[3]; if (da <= 1e-9) out.push(a); if ((da > 1e-9) !== (dc > 1e-9)) { const s = da / (da - dc); out.push([0, 1, 2].map((m) => a[m] + (c[m] - a[m]) * s)); } } poly = out; }
    poly = poly.filter((a, k) => Math.hypot(...sub(a, poly[(k + 1) % poly.length])) > 1e-7); if (poly.length < 3) return; const flip = dot(cross(sub(poly[1], poly[0]), sub(poly[2], poly[0])), n) < 0; for (let k = 1; k < poly.length - 1; k++) { const tri = flip ? [poly[0], poly[k + 1], poly[k]] : [poly[0], poly[k], poly[k + 1]]; for (const v of tri) { positions.push(...v); uvs.push(v[0], v[2]); } } });
  return { positions: new Float32Array(positions), uvs: new Float32Array(uvs), indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) };
}
/** Round brilliant cut, girdle radius 1, girdle centred on y = 0, table up. Angles in degrees. */
export function brilliant({ table = 0.56, crown = 34.5, pavilion = 40.75, girdle = 0.025, culet = 0.012 } = {}) {
  const P = [], R = PI / 180, add = (phi, ang, r, y, down) => { const s = Math.sin(ang * R), c = Math.cos(ang * R) * (down ? -1 : 1), n = [s * Math.cos(phi), c, s * Math.sin(phi)]; P.push([...n, n[0] * r * Math.cos(phi) + n[1] * y + n[2] * r * Math.sin(phi)]); };
  const h = girdle + (1 - table) * Math.tan(crown * R), g = 0.995; P.push([0, 1, 0, h]); P.push([0, -1, 0, girdle + (1 - culet) * Math.tan(pavilion * R)]);
  for (let k = 0; k < 8; k++) { const f = k * PI / 4; add(f, crown, g, girdle); add(f + PI / 8, crown - 12.5, table * Math.cos(PI / 8), h); add(f, pavilion, g, -girdle, true); for (const s of [-1, 1]) { add(f + s * PI / 16, crown + 6.2, g, girdle); add(f + s * PI / 16, pavilion + 1.25, g, -girdle, true); } }
  for (let k = 0; k < 64; k++) { const f = (k + 0.5) * PI / 32; P.push([Math.cos(f), 0, Math.sin(f), 1]); } return convex(P, 4);
}
/** Emerald (step) cut, half sizes x, z with truncated corners. */
export function stepCut({ x = 1, z = 0.72, corner = 0.28, girdle = 0.03, crown = [48, 38, 27], pavilion = [52, 43, 34] } = {}) {
  const P = [[0, 1, 0, 0.27], [0, -1, 0, 0.62]], c = Math.SQRT1_2, dirs = [[1, 0, x], [-1, 0, x], [0, 1, z], [0, -1, z], ...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => [a * c, b * c, (x + z) * c - corner * c])];
  for (const [a, b, r] of dirs) { P.push([a, 0, b, r]); let q = r, y = girdle; for (const g of crown) { const s = Math.sin(g * PI / 180), k = Math.cos(g * PI / 180); P.push([a * s, k, b * s, s * q + k * y]); const dy = 0.08; y += dy; q -= dy * k / s; } q = r; y = -girdle; for (const g of pavilion) { const s = Math.sin(g * PI / 180), k = -Math.cos(g * PI / 180); P.push([a * s, k, b * s, s * q + k * y]); const dy = 0.2; y -= dy; q += dy * k / s; } } return convex(P, 4);
}
/** Ribbed planispiral shell (ammonite) of outer radius ~1 lying in the XY plane. nu*nv*2 triangles. */
export function ammonite({ turns = 4.2, growth = 0.158, ribs = 34, ribDepth = 0.075, nu = 1500, nv = 100, thickness = 0.92 } = {}) {
  const tMax = turns * 2 * PI, end = Math.exp(growth * tMax), w = Math.exp(-growth * 2 * PI), tube = (1 - w) / (1 + w) * 1.13; let ph = [0]; for (let i = 1; i <= 4000; i++) ph.push(i / 4000 * ribs * turns);
  return surface((u, v) => {
    const t = u * tMax, close = Math.min(1, (1 - u) * 90), r = Math.exp(growth * t) / end / (1 + tube), a = v * 2 * PI, ca = Math.cos(a), sa = Math.sin(a), out = 0.5 + 0.5 * ca; // ca = 1 on the venter (outside)
    const swing = 0.42 * (1 - out) * (1 - out) - 0.25 * out * out, rib = Math.pow(0.5 + 0.5 * Math.cos(ribs * (t + swing) * 1.0), 1.5), side = Math.min(1, Math.max(0, (ca + 0.92) * 1.4)), keel = Math.exp(-a * a * 60) + Math.exp(-((a - 2 * PI) ** 2) * 60);
    const q = r * tube * (1 + ribDepth * (rib - 0.35) * side * (1 - 0.35 * out) + 0.06 * keel) * Math.sqrt(Math.max(0, 1 - (1 - close) ** 2)) * Math.min(1, 0.2 + u * 40), R = r + q * ca; return [R * Math.cos(t), R * Math.sin(t), q * sa * thickness];
  }, nu, nv, { closeV: true });
}
