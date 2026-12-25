export const sdf = /* wgsl */`
fn sdSphere(p: vec3f, r: f32) -> f32 { return length(p) - r; }
fn sdBox(p: vec3f, b: vec3f) -> f32 { let q = abs(p) - b; return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0); }
fn sdRoundBox(p: vec3f, b: vec3f, r: f32) -> f32 { return sdBox(p, b - r) - r; }
fn sdTorus(p: vec3f, t: vec2f) -> f32 { return length(vec2f(length(p.xz) - t.x, p.y)) - t.y; }
fn sdCapsule(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 { let pa = p - a; let ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r; }
fn sdCylinder(p: vec3f, r: f32, h: f32) -> f32 { let d = abs(vec2f(length(p.xz), p.y)) - vec2f(r, h); return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0))); }
fn sdOctahedron(p0: vec3f, s: f32) -> f32 { let p = abs(p0); return (p.x + p.y + p.z - s) * 0.57735027; }
fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
fn smax(a: f32, b: f32, k: f32) -> f32 { return -smin(-a, -b, k); }
fn rot2(a: f32) -> mat2x2f { let c = cos(a); let s = sin(a); return mat2x2f(c, s, -s, c); }
fn rotAxis(p: vec3f, ax: vec3f, a: f32) -> vec3f { return mix(dot(ax, p) * ax, p, cos(a)) + cross(ax, p) * sin(a); }
`;
export const intersect = /* wgsl */`
// Slab test: x = entry, y = exit (miss when x > y).
fn hitBox(o: vec3f, d: vec3f, lo: vec3f, hi: vec3f) -> vec2f { let inv = 1.0 / select(d, vec3f(1e-8), abs(d) < vec3f(1e-8)); let a = (lo - o) * inv; let b = (hi - o) * inv; let mn = min(a, b); let mx = max(a, b); return vec2f(max(mn.x, max(mn.y, mn.z)), min(mx.x, min(mx.y, mx.z))); }
fn hitSphere(o: vec3f, d: vec3f, c: vec3f, r: f32) -> vec2f { let oc = o - c; let b = dot(oc, d); let q = oc - b * d; let h = r * r - dot(q, q); if (h < 0.0) { return vec2f(1e9, -1e9); } let s = sqrt(h); return vec2f(-b - s, -b + s); }
fn hitPlane(o: vec3f, d: vec3f, n: vec3f, h: f32) -> f32 { let k = dot(d, n); return select(-1.0, (h - dot(o, n)) / k, abs(k) > 1e-7); }
`;
