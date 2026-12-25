/**
 * curved-space.js: constant-curvature space (spherical, flat, hyperbolic) as cubic rooms glued face to face. No scene knowledge.
 *
 * Every room is the cube [-1,1]^3 in projective (Klein / gnomonic) coordinates, where geodesics are STRAIGHT LINES for every curvature.
 * All of the curvature is therefore in two places: how a ray direction shears when it crosses a face (`crossFace`), and the metric used
 * for angles, distances and light falloff. One signed number describes the space:
 *
 *     sigma = tanh^2(h) > 0 hyperbolic     sigma = 0 Euclidean     sigma = -tan^2(h) < 0 spherical      (h = room half-size / curvature radius)
 *
 * Lengths are in units of the room half-size measured at its centre. Metric: ds^2 = du^2/Q + sigma (u.du)^2/Q^2, with Q = 1 - sigma u^2.
 */

/** sigma for which n cubes fit exactly around an edge: 3 = hypersphere (8 rooms), 4 = flat, 5 = compact {4,3,5}, 6 = {4,3,6}, ideal corners. */
export const sigmaForCubesPerEdge = (n) => { const c = Math.cos(2 * Math.PI / n); return c / (1 + c); };

/** Generalised cos and sin/k along a geodesic: cosh/sinh, 1/s or cos/sin depending on the sign of sigma. */
const cs = (s, sigma) => { const k = Math.sqrt(Math.abs(sigma)), a = k * s; return k < 1e-5 ? [1, s] : sigma > 0 ? [Math.cosh(a), Math.sinh(a) / k] : [Math.cos(a), Math.sin(a) / k]; };

/** Isometry: slide the homogeneous vector X = [w, x, y, z] by geodesic length s along axis 0..2. */
export function translate(X, axis, s, sigma) { const [c, S] = cs(s, sigma), o = X.slice(), a = axis + 1; o[0] = c * X[0] + sigma * S * X[a]; o[a] = S * X[0] + c * X[a]; return o; }

/** Room pitch: geodesic length between the centres of neighbouring rooms. */
export const roomPitch = (sigma) => { const k = Math.sqrt(Math.abs(sigma)); return k < 1e-5 ? 2 : 2 * (sigma > 0 ? Math.atanh(k) : Math.atan(k)) / k; };

/**
 * Camera pose. eye = [x, y, z] in half-rooms, as in flat space: rooms are centred on z = 0, 2, 4, ... and x, y are sideways offsets. The frame is carried along the axis by isometries, so it is continuous through every wall.
 * rollAt(r) = quarter turns about the axis between room r and r + 1: eye and frame are given as seen from room `home`, whose up is up.
 * Returns homogeneous eye and orthonormal tangents, reduced into the home cube, plus the room index along the axis.
 */
export function cameraPose(eye, right, up, fwd, sigma, rollAt = () => 0, home = 0) {
  const z = eye[2] / 2; let room = Math.round(z); const s = (z - room) * roomPitch(sigma);
  const place = (X) => translate(translate(translate(X, 1, eye[1], sigma), 0, eye[0], sigma), 2, s, sigma);
  const turn = (X, k) => { for (k = ((k % 4) + 4) % 4; k--;) X = [X[0], -X[2], X[1], X[3]]; return X; };
  let k0 = 0; for (let r = home; r < room; r++) k0 += rollAt(r); for (let r = room; r < home; r++) k0 -= rollAt(r);
  let V = [[1, 0, 0, 0], [0, ...right], [0, ...up], [0, ...fwd]].map((X) => turn(place(X), k0));
  for (let guard = 0; guard < 64; guard++) {
    let a = 0; for (let i = 1; i < 3; i++) if (Math.abs(V[0][i + 1]) > Math.abs(V[0][a + 1])) a = i;
    if (Math.abs(V[0][a + 1] / V[0][0]) <= 1) break;
    const g = Math.sign(V[0][a + 1] / V[0][0]), n = 1 / (1 - sigma); let k = 0; if (a === 2) { k = g > 0 ? rollAt(room) : -rollAt(room - 1); room += g; }
    V = V.map((X) => { const o = X.map((x) => x); o[0] = ((1 + sigma) * X[0] - 2 * sigma * g * X[a + 1]) * n; o[a + 1] = (-2 * g * X[0] + (1 + sigma) * X[a + 1]) * n; return turn(o, k); });
  }
  return { eye: V[0], right: V[1], up: V[2], fwd: V[3], room };
}

/** WGSL. The host must define `sigma() -> f32`. */
export const curvedSpace = /* wgsl */`
fn metricQ(u: vec3f) -> f32 { return 1.0 - sigma() * dot(u, u); }
// Physical orthonormal frame <-> chart. G^(-1/2) = sqrt(Q) (I - a u u^T).
fn chartFromPhys(u: vec3f, w: vec3f) -> vec3f { let q = sqrt(metricQ(u)); return q * (w - u * dot(u, w) * sigma() / (1.0 + q)); }
fn physFromChart(u: vec3f, d: vec3f) -> vec3f { let q = sqrt(metricQ(u)); return (d + u * dot(u, d) * sigma() / (q * (1.0 + q))) / q; }
// A surface normal is a covector (gradient), so it maps with the inverse-transpose, which is chartFromPhys itself.
fn physNormal(u: vec3f, n: vec3f) -> vec3f { return normalize(chartFromPhys(u, n)); }
// Geodesic from homogeneous point X with homogeneous tangent W, as a chart direction.
fn chartDir(X: vec4f, W: vec4f) -> vec3f { return normalize(W.yzw * X.x - X.yzw * W.x); }
// sn^2(d): squared radius of the geodesic sphere through b centred on a (sinh^2, d^2 or sin^2). Light falls off as 1/sn^2.
fn sn2(a: vec3f, b: vec3f) -> f32 { let c = cross(a, b); let e = a - b; return max(dot(e, e) - sigma() * dot(c, c), 0.0) / (metricQ(a) * metricQ(b)); }
fn snToDist(s: f32) -> f32 { let k = sqrt(abs(sigma())); if (k < 0.01) { return s; } let x = k * s; if (sigma() > 0.0) { return log(x + sqrt(x * x + 1.0)) / k; } return asin(min(x, 1.0)) / k; }
fn distToSn(d: f32) -> f32 { let k = sqrt(abs(sigma())); if (k < 0.01) { return d; } if (sigma() > 0.0) { return sinh(min(k * d, 20.0)) / k; } return abs(sin(k * d)) / k; }
fn geoDist(a: vec3f, b: vec3f) -> f32 { return snToDist(sqrt(sn2(a, b))); }
// Distance to the cube wall along the ray, and which axis is hit.
fn faceExit(p: vec3f, d: vec3f) -> vec2f { let t = (sign(d) - p) / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9)); if (t.x < t.y && t.x < t.z) { return vec2f(t.x, 0.0); } if (t.y < t.z) { return vec2f(t.y, 1.0); } return vec2f(t.z, 2.0); }
// Step through a face into the neighbouring room. The point flips side; the direction shears towards or away from the axis. This line IS the curvature.
fn crossFace(p: ptr<function, vec3f>, d: ptr<function, vec3f>, axis: i32) {
  let s = sign((*d)[axis]); var side = *p; side[axis] = 0.0;
  let nd = *d + side * abs((*d)[axis]) * 2.0 * sigma() / (1.0 - sigma());
  var np = *p; np[axis] = -s; *p = np; *d = normalize(nd);
}
// k quarter turns about an axis: the gluing between two halls that disagree about which way is up. Matches rollAt in cameraPose for axis z.
fn quarterTurns(v: vec3f, axis: i32, k: i32) -> vec3f { var w = v; for (var i = ((k % 4) + 4) % 4; i > 0; i--) { if (axis == 2) { w = vec3f(-w.y, w.x, w.z); } else if (axis == 0) { w = vec3f(w.x, -w.z, w.y); } else { w = vec3f(w.z, w.y, -w.x); } } return w; }
`;
