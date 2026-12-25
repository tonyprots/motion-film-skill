/** lib/mpm/svd.js — WGSL 3x3 SVD, F = U diag(s) V^T, by cyclic Jacobi on F^T F. Reflections are pushed into the smallest singular value, so det U = det V = +1. */
export const svdWGSL = /* wgsl */`
struct Svd { U: mat3x3f, s: vec3f, V: mat3x3f }
// (cos, sin, tan) of the rotation that zeroes apq
fn jacobiCS(app: f32, aqq: f32, apq: f32) -> vec3f {
  if (abs(apq) < 1e-12) { return vec3f(1.0, 0.0, 0.0); }
  let tau = (aqq - app) / (2.0 * apq); let t = select(-1.0, 1.0, tau >= 0.0) / (abs(tau) + sqrt(1.0 + tau * tau)); let c = 1.0 / sqrt(1.0 + t * t); return vec3f(c, t * c, t);
}
fn svd3(F: mat3x3f) -> Svd {
  var a = dot(F[0], F[0]); var b = dot(F[1], F[1]); var c = dot(F[2], F[2]); var d = dot(F[0], F[1]); var e = dot(F[0], F[2]); var f = dot(F[1], F[2]); // [a d e; d b f; e f c]
  var v0 = vec3f(1.0, 0.0, 0.0); var v1 = vec3f(0.0, 1.0, 0.0); var v2 = vec3f(0.0, 0.0, 1.0);
  for (var i = 0; i < 5; i++) {
    if (abs(d) + abs(e) + abs(f) < 1e-8 * (a + b + c)) { break; }
    var r = jacobiCS(a, b, d); a -= r.z * d; b += r.z * d; d = 0.0; var t = e; e = r.x * t - r.y * f; f = r.y * t + r.x * f; var v = v0; v0 = r.x * v - r.y * v1; v1 = r.y * v + r.x * v1;
    r = jacobiCS(a, c, e); a -= r.z * e; c += r.z * e; e = 0.0; t = d; d = r.x * t - r.y * f; f = r.y * t + r.x * f; v = v0; v0 = r.x * v - r.y * v2; v2 = r.y * v + r.x * v2;
    r = jacobiCS(b, c, f); b -= r.z * f; c += r.z * f; f = 0.0; t = d; d = r.x * t - r.y * e; e = r.y * t + r.x * e; v = v1; v1 = r.x * v - r.y * v2; v2 = r.y * v + r.x * v2;
  }
  v0 = normalize(v0); v1 = normalize(v1 - v0 * dot(v0, v1)); v2 = cross(v0, v1);
  let V = mat3x3f(v0, v1, v2); var B = F * V; var s = vec3f(length(B[0]), length(B[1]), length(B[2]));
  // rebuild the column of the smallest singular value from the other two: exact orthogonality, sign carries inversion
  var U: mat3x3f;
  if (s.x <= s.y && s.x <= s.z) { let u1 = B[1] / max(s.y, 1e-12); let u2 = normalize(B[2] - u1 * dot(u1, B[2]) + vec3f(1e-20)); let u0 = cross(u1, u2); s.x = dot(u0, B[0]); U = mat3x3f(u0, u1, u2); }
  else if (s.y <= s.z) { let u0 = B[0] / max(s.x, 1e-12); let u2 = normalize(B[2] - u0 * dot(u0, B[2]) + vec3f(1e-20)); let u1 = cross(u2, u0); s.y = dot(u1, B[1]); U = mat3x3f(u0, u1, u2); }
  else { let u0 = B[0] / max(s.x, 1e-12); let u1 = normalize(B[1] - u0 * dot(u0, B[1]) + vec3f(1e-20)); let u2 = cross(u0, u1); s.z = dot(u2, B[2]); U = mat3x3f(u0, u1, u2); }
  return Svd(U, s, V);
}
fn udvt(U: mat3x3f, s: vec3f, V: mat3x3f) -> mat3x3f { return mat3x3f(U[0] * s.x, U[1] * s.y, U[2] * s.z) * transpose(V); }
fn outer3(a: vec3f, b: vec3f) -> mat3x3f { return mat3x3f(a * b.x, a * b.y, a * b.z); }
`;
