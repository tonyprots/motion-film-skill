// Shapes as distance fields and one smooth mesh out of each: figures, clothes, props, anything rounded that has to
// flow together. A field is f(x, y, z) -> metres to the surface, negative inside.
//   sculpt(f, lo, hi, step, opts) -> BufferGeometry: samples only near the surface, normals from the field, creases darkened.
// Used by figure.js and wardrobe.js; independent of both.
import * as THREE from 'three';
const { sqrt, abs, max, min, sin, cos, exp, PI, ceil } = Math;

// ---------- fields ----------
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const len = (x, y, z) => sqrt(x * x + y * y + z * z);
export const bell = (x, c, w) => { const t = (x - c) / w; return exp(-t * t); };
export const smin = (a, b, k) => { const t = max(1 - abs(a - b) / k, 0); return min(a, b) - k * t * t / 4; };      // joins with a fillet about k wide
export const cmin = (a, b, k) => { const t = max(1 - abs(a - b) / k, 0); return min(a, b) - k * t * t * t / 6; };  // the same without a jump in curvature: for faces
export const smax = (a, b, k) => -smin(-a, -b, k);
export const sph = (x, y, z, cx, cy, cz, r) => len(x - cx, y - cy, z - cz) - r;
// Ellipsoid, first-order estimate: value of |p / r| - 1 divided by the length of its gradient
export function ell(x, y, z, cx, cy, cz, rx, ry, rz) {
  const px = (x - cx) / rx, py = (y - cy) / ry, pz = (z - cz) / rz, m = len(px, py, pz), g = len(px / rx, py / ry, pz / rz);
  return g < 1e-9 ? -min(rx, ry, rz) : m * (m - 1) / g;
}
// Limb: spheres rolling from a (r1) to b (r2). Among all of them the nearest one sits where the line to the point
// leaves the axis at the slope of the cone, s = (r1 - r2) / length.
export function rcone(x, y, z, ax, ay, az, bx, by, bz, r1, r2) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, L = len(dx, dy, dz) || 1e-9, px = x - ax, py = y - ay, pz = z - az;
  const t = (px * dx + py * dy + pz * dz) / L, q = max(0, px * px + py * py + pz * pz - t * t), s = clamp((r1 - r2) / L, -0.99, 0.99);
  const u = clamp(t - sqrt(q / (1 - s * s)) * s, 0, L);
  return sqrt(q + (t - u) * (t - u)) - r1 + s * u;
}
export const cap = (x, y, z, ax, ay, az, bx, by, bz, r) => rcone(x, y, z, ax, ay, az, bx, by, bz, r, r);
export function rbox(x, y, z, cx, cy, cz, bx, by, bz, r) {
  const qx = abs(x - cx) - bx + r, qy = abs(y - cy) - by + r, qz = abs(z - cz) - bz + r;
  return len(max(qx, 0), max(qy, 0), max(qz, 0)) + min(max(qx, qy, qz), 0) - r;
}
export const torus = (x, y, z, cx, cy, cz, R, r, sz = 1) => len(len(x - cx, 0, (z - cz) * sz) - R, y - cy, 0) - r;   // around the y axis
export const tube = (q, h, r) => min(max(q, h), 0) + len(max(q, 0), max(h, 0), 0) - r;                              // rounds the edge between two distances

// ---------- mesh ----------
const CORNER = [0, 1, 2, 3, 4, 5, 6, 7].map(c => [c & 1, (c >> 1) & 1, c >> 2]);
const EDGE = []; for (let a = 0; a < 8; a++) for (const b of [1, 2, 4]) if (!(a & b)) EDGE.push([a, a | b]);
// opts: sym   - the field is even in x: half is computed, half mirrored
//       ao    - 0..1, how much creases darken (written into vertex colours); aoD - how far to look, metres
//       color - (x, y, z) -> [r, g, b] linear, multiplied by the darkening
//       rest  - keep the coordinates as attribute 'rest': seams and prints in the shader stay put when the part moves
//       L     - raise if holes appear: how much the field may exceed the true distance
export function sculpt(f, lo, hi, h, o = {}) {
  let nx = ceil((hi[0] - lo[0]) / h) + 1; if (o.sym) { nx |= 1; lo = [-h * (nx - 1) / 2, lo[1], lo[2]]; }
  const ny = ceil((hi[1] - lo[1]) / h) + 1, nz = ceil((hi[2] - lo[2]) / h) + 1, nxy = nx * ny, N = nxy * nz, V = new Float32Array(N), done = new Uint8Array(N);
  const val = (i, j, k) => {
    const id = i + nx * j + nxy * k;
    if (!done[id]) { V[id] = o.sym && 2 * i > nx - 1 ? val(nx - 1 - i, j, k) : f(lo[0] + i * h, lo[1] + j * h, lo[2] + k * h); done[id] = 1; }
    return V[id];
  };
  // Blocks of 4, then of 2: if all corners are farther from the surface than half the diagonal, only the sign is needed.
  const block = (i0, j0, k0, B) => {
    const i1 = min(i0 + B, nx - 1), j1 = min(j0 + B, ny - 1), k1 = min(k0 + B, nz - 1); let near = Infinity, neg = 0, first = 0;
    for (let c = 0; c < 8; c++) { const v = val(c & 1 ? i1 : i0, c & 2 ? j1 : j0, c & 4 ? k1 : k0); if (!c) first = v; near = min(near, abs(v)); if (v < 0) neg++; }
    const cross = (neg && neg < 8) || near < (o.L ?? 1.6) * h * B * 0.867;
    if (cross && B > 2) { for (let k = k0; k < k1; k += 2) for (let j = j0; j < j1; j += 2) for (let i = i0; i < i1; i += 2) block(i, j, k, 2); return; }
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (cross) val(i, j, k); else { const id = i + nx * j + nxy * k; if (!done[id]) V[id] = first < 0 ? -near : near; }
  };
  for (let k = 0; k < nz - 1; k += 4) for (let j = 0; j < ny - 1; j += 4) for (let i = 0; i < nx - 1; i += 4) block(i, j, k, 4);

  // One vertex per cell the surface passes through, pulled onto the surface along the gradient.
  const cx = nx - 1, cy = ny - 1, cz = nz - 1, cell = new Int32Array(cx * cy * cz).fill(-1), P = [], G = [], C = [], e = h * 0.3, g = [0, 0, 0], v = new Float32Array(8), aoD = o.aoD || h * 2;
  for (let k = 0; k < cz; k++) for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    let neg = 0; const id = i + nx * j + nxy * k; for (let c = 0; c < 8; c++) { const q = CORNER[c]; v[c] = V[id + q[0] + nx * q[1] + nxy * q[2]]; if (v[c] < 0) neg++; }
    if (!neg || neg === 8) continue; const at = i + cx * (j + cy * k);
    if (o.sym && 2 * i >= cx) { const m = cell[cx - 1 - i + cx * (j + cy * k)] * 3; if (m >= 0) { cell[at] = P.length / 3; P.push(-P[m], P[m + 1], P[m + 2]); G.push(-G[m], G[m + 1], G[m + 2]); if (C.length) C.push(C[m], C[m + 1], C[m + 2]); continue; } }
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of EDGE) { if ((v[a] < 0) === (v[b] < 0)) continue; const t = v[a] / (v[a] - v[b]), A = CORNER[a], B = CORNER[b]; sx += A[0] + (B[0] - A[0]) * t; sy += A[1] + (B[1] - A[1]) * t; sz += A[2] + (B[2] - A[2]) * t; n++; }
    const X = lo[0] + i * h, Y = lo[1] + j * h, Z = lo[2] + k * h; let x = X + sx / n * h, y = Y + sy / n * h, z = Z + sz / n * h;
    gradient(f, x, y, z, e, g); const s = clamp(f(x, y, z), -h, h), m = 0.1 * h; // stays in its cell: in narrow grooves neighbours would jump over each other
    x = clamp(x - g[0] * s, X - m, X + h + m); y = clamp(y - g[1] * s, Y - m, Y + h + m); z = clamp(z - g[2] * s, Z - m, Z + h + m);
    cell[at] = P.length / 3; P.push(x, y, z); G.push(g[0], g[1], g[2]);
    let ao = 1; if (o.ao) { let a = 0; for (let q = 1, w = 1; q <= 3; q++, w /= 2) { const t = q * aoD; a += w * clamp(1 - f(x + g[0] * t, y + g[1] * t, z + g[2] * t) / t, 0, 1); } ao = 1 - o.ao * a / 1.75; }
    if (o.color) { const c = o.color(x, y, z); C.push(c[0] * ao, c[1] * ao, c[2] * ao); } else C.push(ao, ao, ao);
  }
  const I = [], d2 = (a, b) => (P[a * 3] - P[b * 3]) ** 2 + (P[a * 3 + 1] - P[b * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[b * 3 + 2]) ** 2;
  const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) [b, d] = [d, b]; if (d2(a, c) < d2(b, d)) I.push(a, b, c, a, c, d); else I.push(a, b, d, b, c, d); };
  const at = (i, j, k) => cell[i + cx * (j + cy * k)];
  for (let k = 0; k < cz; k++) for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    const id = i + nx * j + nxy * k, a = V[id] < 0;
    if (j && k && a !== V[id + 1] < 0) quad(at(i, j - 1, k - 1), at(i, j, k - 1), at(i, j, k), at(i, j - 1, k), !a);
    if (i && k && a !== V[id + nx] < 0) quad(at(i - 1, j, k - 1), at(i - 1, j, k), at(i, j, k), at(i, j, k - 1), !a);
    if (i && j && a !== V[id + nxy] < 0) quad(at(i - 1, j - 1, k), at(i, j - 1, k), at(i, j, k), at(i - 1, j, k), !a);
  }
  return build(P, G, I, { color: C, rest: o.rest ? P : null });
}
export function build(P, N, I, extra = {}) {
  const g = new THREE.BufferGeometry(), set = (n, a) => g.setAttribute(n, new THREE.Float32BufferAttribute(a, 3));
  set('position', P); set('normal', N); for (const k in extra) if (extra[k]) set(k, extra[k]); g.setIndex(I); g.computeBoundingSphere(); return g;
}
export function gradient(f, x, y, z, e = 0.0005, out = [0, 0, 0]) { // four samples at the corners of a tetrahedron
  const a = f(x + e, y - e, z - e), b = f(x - e, y - e, z + e), c = f(x - e, y + e, z - e), d = f(x + e, y + e, z + e), gx = a - b - c + d, gy = c + d - a - b, gz = b + d - a - c, l = len(gx, gy, gz) || 1;
  out[0] = gx / l; out[1] = gy / l; out[2] = gz / l; return out;
}
// Where the surface is, coming from the front (z) or from above (y): to put a button, a brow, a lace on it
export function onFront(f, x, y, z = 0.4) { for (let i = 0; i < 300; i++) { const d = f(x, y, z); if (d < 1e-4) break; z -= max(d * 0.55, 0.0003); } return z; }
export function onTop(f, x, z, y = 0.25) { for (let i = 0; i < 300; i++) { const d = f(x, y, z); if (d < 1e-4) break; y -= max(d * 0.8, 0.0004); } return y; }
export function mirrorX(g) { const m = g.clone(); m.scale(-1, 1, 1); const a = m.index.array; for (let i = 0; i < a.length; i += 3) [a[i + 1], a[i + 2]] = [a[i + 2], a[i + 1]]; return m; }

// Cord through points, tapering r0 -> r1, ends rounded. flat < 1 presses it along `out`: laces, straps.
export function strand(pts, r0, r1 = r0, { flat = 1, out = [0, 0, 1], seg = 6, rad = 8 } = {}) {
  const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p))), n = max(2, (pts.length - 1) * seg), P = [], N = [], I = [];
  const O = new THREE.Vector3(...out).normalize(), U = new THREE.Vector3(), W = new THREE.Vector3(); let rings = 0;
  const ring = (c, t, r, along) => {
    U.copy(O).addScaledVector(t, -O.dot(t)); if (U.lengthSq() < 1e-8) U.set(1, 0, 0).addScaledVector(t, -t.x); U.normalize(); W.crossVectors(U, t); const side = sqrt(max(0, 1 - along * along));
    for (let a = 0; a < rad; a++) { const ca = cos(a / rad * 2 * PI), sa = sin(a / rad * 2 * PI), k = [0, 1, 2].map(i => W.getComponent(i) * ca + U.getComponent(i) * sa / flat), l = len(...k) || 1;
      for (let i = 0; i < 3; i++) { P.push(c.getComponent(i) + (W.getComponent(i) * ca + U.getComponent(i) * sa * flat) * r); N.push(k[i] / l * side + t.getComponent(i) * along); } }
    rings++;
  };
  const end = (u, r, s) => { const c = curve.getPointAt(u), t = curve.getTangentAt(u); for (const b of s < 0 ? [1.45, 1.05, 0.6] : [0.6, 1.05, 1.45]) ring(c.clone().addScaledVector(t, s * r * sin(b) * 0.9), t, r * cos(b), s * sin(b)); };
  end(0, r0, -1); for (let i = 0; i <= n; i++) ring(curve.getPointAt(i / n), curve.getTangentAt(i / n), r0 + (r1 - r0) * i / n, 0); end(1, r1, 1);
  for (let k = 0; k < rings - 1; k++) for (let a = 0; a < rad; a++) { const b = (a + 1) % rad, p = k * rad, q = p + rad; I.push(p + a, p + b, q + a, p + b, q + b, q + a); }
  return build(P, N, I);
}
