/**
 * A basilica-like stone hall, fully analytic: nave with two colonnades, barrel vault, arched portal, rose window and side windows.
 * Pure WGSL and numbers; knows nothing about water. Metres, +Y up, the nave runs along +X, the portal wall is at x = 0.
 */
export const HALL = {
  length: 15, wallZ: 4.4, colZ: 2.5, colR: 0.36, colX: [3, 6, 9, 12], plinth: [0.52, 0.16], aisleY: 5.9, beamY: [5.35, 6.2], naveZ: 2.1,
  door: { half: 1.75, spring: 2.95, depth: 0.9 }, rose: { y: 6.75, r: 0.72 }, window: { half: 0.72, sill: 2.0, spring: 4.15, depth: 0.45, x0: 1.5, step: 3, n: 5 },
};
const H = HALL, f = (x) => Number(x).toFixed(4);

/** Signed distance to everything that blocks water below the vault (used by the solver). */
export const hallSolid = /* wgsl */`
fn hallArch(q: vec2f, a: f32, lo: f32, sp: f32) -> f32 { let u = abs(q.x); let b = vec2f(u - a, abs(q.y - 0.5 * (lo + sp)) - 0.5 * (sp - lo)); let r = length(max(b, vec2f(0.0))) + min(max(b.x, b.y), 0.0); return min(r, select(length(q - vec2f(0.0, sp)) - a, 1e3, q.y < sp)); }
fn hallColumns(p: vec3f) -> f32 { let x = p.x - clamp(round(p.x / 3.0), 1.0, 4.0) * 3.0; let z = abs(p.z) - ${f(H.colZ)}; let r = length(vec2f(x, z)); let base = 0.07 * smoothstep(0.42, 0.16, p.y);
  return min(r - ${f(H.colR)} - base, sdBox(vec3f(x, p.y - ${f(H.plinth[1] / 2)}, z), vec3f(${f(H.plinth[0])}, ${f(H.plinth[1] / 2)}, ${f(H.plinth[0])}))); }
fn hallDoorWall(p: vec3f) -> f32 { return max(max(p.x, -p.x - ${f(H.door.depth)}), -hallArch(p.zy, ${f(H.door.half)}, -2.0, ${f(H.door.spring)})); }
fn hallSolid(p: vec3f) -> f32 { return min(hallColumns(p), hallDoorWall(p)); }`;

/** Ray intersection, sun visibility, ambient light and stone shading. Needs <noise>, <pbr>; the caller supplies hallWet(p, n) and hallWater(p, n) hooks. */
export const hallWGSL = /* wgsl */`
struct HallLight { sunDir: vec3f, sunColor: vec3f, sky: vec3f }
struct HallHit { t: f32, n: vec3f, mat: i32, id: f32 }
const HC = array<vec2f, 8>(${H.colX.flatMap((x) => [-1, 1].map((s) => `vec2f(${f(x)}, ${f(s * H.colZ)})`)).join(', ')});
// The world outside: low hazy sun over a bright sea.
fn hallSky(d: vec3f, L: HallLight) -> vec3f { let s = max(dot(d, L.sunDir), 0.0); let y = max(d.y, 0.0); let hz = exp(-y * 3.5); var c = mix(vec3f(0.42, 0.62, 0.95), vec3f(1.15, 1.02, 0.86), hz); c += vec3f(1.5, 1.05, 0.62) * (0.55 * pow(s, 5.0) + 2.2 * pow(s, 40.0)); let q = d.xz / (y + 0.2); let cl = smoothstep(0.0, 0.7, 0.35 + fbm(vec3f(q * 0.8, 5.0), 3)); c = mix(c, vec3f(1.25, 1.12, 0.98) * (0.8 + pow(s, 3.0)), 0.6 * cl * smoothstep(0.0, 0.2, y));
  return L.sky * mix(vec3f(0.30, 0.33, 0.34), c, smoothstep(-0.03, 0.01, d.y)); }
// Inside a convex arched tunnel (local axes: u across, v up, w outwards). Returns exit distance and which face was hit (0 = open end).
fn hallTunnel(o: vec3f, d: vec3f, a: f32, sill: f32, sp: f32, depth: f32) -> vec4f { var t = (depth - o.z) / max(d.z, 1e-5); var k = 0.0; var nu = 0.0; var nv = 0.0;
  if (abs(d.x) > 1e-5) { let ts = (sign(d.x) * a - o.x) / d.x; if (ts < t) { t = ts; k = 1.0; nu = -sign(d.x); nv = 0.0; } } if (d.y < -1e-5) { let ts = (sill - o.y) / d.y; if (ts < t) { t = ts; k = 1.0; nu = 0.0; nv = 1.0; } }
  let oc = vec2f(o.x, o.y - sp); let aa = dot(d.xy, d.xy); let b = dot(oc, d.xy); let q = b * b - aa * (dot(oc, oc) - a * a); if (q > 0.0 && aa > 1e-8) { let ts = (-b + sqrt(q)) / aa; let h = oc + d.xy * ts; if (ts < t && h.y > 0.0) { t = ts; k = 1.0; nu = -h.x / a; nv = -h.y / a; } } return vec4f(t, k, nu, nv); }
fn hallWinX(x: f32) -> f32 { return ${f(H.window.x0)} + 3.0 * clamp(round((x - ${f(H.window.x0)}) / 3.0), 0.0, ${f(H.window.n - 1)}); }
fn hallHit(o: vec3f, d: vec3f) -> HallHit { var h = HallHit(1e9, vec3f(0.0, 1.0, 0.0), 0, 0.0); let inv = 1.0 / select(d, vec3f(1e-7), abs(d) < vec3f(1e-7)); var t = 0.0;
  if (d.y < 0.0) { t = -o.y * inv.y; if (t > 1e-4) { h.t = t; } }
  t = (sign(d.z) * ${f(H.wallZ)} - o.z) * inv.z; if (t > 1e-4 && t < h.t) { h = HallHit(t, vec3f(0.0, 0.0, -sign(d.z)), 1, 1.0); }
  if (d.x > 0.0) { t = (${f(H.length)} - o.x) * inv.x; if (t > 1e-4 && t < h.t) { h = HallHit(t, vec3f(-1.0, 0.0, 0.0), 1, 2.0); } } else { t = -o.x * inv.x; if (t > 1e-4 && t < h.t) { h = HallHit(t, vec3f(1.0, 0.0, 0.0), 1, 3.0); } }
  if (d.y > 0.0) { t = (${f(H.aisleY)} - o.y) * inv.y; if (t > 1e-4 && t < h.t && abs(o.z + d.z * t) > ${f(H.naveZ)}) { h = HallHit(t, vec3f(0.0, -1.0, 0.0), 1, 4.0); } }
  for (var k = 0; k < 2; k++) { let zc = select(-1.0, 1.0, k == 1) * ${f(H.colZ)}; let b = hitBox(o, d, vec3f(-1.0, ${f(H.beamY[0])}, zc - 0.4), vec3f(20.0, ${f(H.beamY[1])}, zc + 0.4)); if (b.x < b.y && b.x > 1e-4 && b.x < h.t) { let q = o + d * b.x; h = HallHit(b.x, select(vec3f(0.0, 0.0, sign(q.z - zc)), vec3f(0.0, sign(q.y - 5.7), 0.0), abs(q.z - zc) < 0.3995), 3, 5.0); } }
  { let oc = vec2f(o.z, o.y - ${f(H.beamY[1])}); let e = d.zy; let a = dot(e, e); let b = dot(oc, e); for (var k = 0; k < 2; k++) { let R = select(${f(H.naveZ)}, ${f(H.naveZ - 0.16)}, k == 1); let q = b * b - a * (dot(oc, oc) - R * R); if (q > 0.0 && a > 1e-8) { t = (-b + sqrt(q)) / a; let y = oc.y + e.y * t; let x = o.x + d.x * t; let rib = abs(x - 3.0 * round(x / 3.0)) < 0.2; if (t > 1e-4 && t < h.t && y > 0.0 && (k == 0 || rib)) { h = HallHit(t, vec3f(0.0, -y / R, -(oc.x + e.x * t) / R), select(4, 3, k == 1), 6.0); } } } }
  let a2 = max(dot(d.xz, d.xz), 1e-9); for (var i = 0; i < 8; i++) { let oc = o.xz - HC[i]; let b = dot(oc, d.xz); let q = b * b - a2 * (dot(oc, oc) - 0.56); if (q < 0.0) { continue; }
    let sq = b * b - a2 * dot(oc, oc); var R = ${f(H.colR)}; var g = sq + a2 * R * R; if (g > 0.0) { t = (-b - sqrt(g)) / a2; if (t > 1e-4 && t < h.t && o.y + d.y * t < 5.36) { let n = (oc + d.xz * t) / R; h = HallHit(t, vec3f(n.x, 0.0, n.y), 2, f32(i)); } }
    for (var k = 0; k < 4; k++) { let m = array<vec3f, 4>(vec3f(0.16, 0.27, 0.45), vec3f(0.27, 0.36, 0.40), vec3f(4.72, 4.80, 0.40), vec3f(4.98, 5.16, 0.47))[k]; g = sq + a2 * m.z * m.z; if (g > 0.0) { let t0 = (-b - sqrt(g)) / a2; let t1 = (-b + sqrt(g)) / a2; let y0 = select(m.x, m.y, d.y < 0.0); let ty = (y0 - o.y) * inv.y; let y = o.y + d.y * t0; let ym = 0.5 * (m.x + m.y);
        if (t0 > 1e-4 && t0 < h.t && y > m.x && y < m.y) { let n = (oc + d.xz * t0) / m.z; h = HallHit(t0, normalize(vec3f(n.x, (y - ym) / (m.y - m.x) * 2.4, n.y)), 3, f32(i)); } else if (ty > t0 && ty < t1 && ty > 1e-4 && ty < h.t) { h = HallHit(ty, vec3f(0.0, -sign(d.y), 0.0), 3, f32(i)); } } }
    for (var k = 0; k < 2; k++) { let bx = select(vec4f(0.0, ${f(H.plinth[1])}, ${f(H.plinth[0])}, 0.0), vec4f(5.16, 5.36, 0.52, 0.0), k == 1); let c = vec3f(HC[i].x, 0.5 * (bx.x + bx.y), HC[i].y); let e = vec3f(bx.z, 0.5 * (bx.y - bx.x), bx.z); let b2 = hitBox(o, d, c - e, c + e); if (b2.x < b2.y && b2.x > 1e-4 && b2.x < h.t) { let q = (o + d * b2.x - c) / e; let aq = abs(q); h = HallHit(b2.x, select(select(vec3f(0.0, 0.0, sign(q.z)), vec3f(sign(q.x), 0.0, 0.0), aq.x > aq.z), vec3f(0.0, sign(q.y), 0.0), aq.y > max(aq.x, aq.z)), 3, f32(i)); } } }
  if (h.t > 1e8) { return h; } let p = o + d * h.t;
  if (h.id == 3.0 && h.mat == 1) { let dr = hallArch(p.zy, ${f(H.door.half)}, -1.0, ${f(H.door.spring)}) < 0.0; let rq = p.zy - vec2f(0.0, ${f(H.rose.y)}); if (dr) { let w = hallTunnel(vec3f(p.z, p.y, 0.0), vec3f(d.z, d.y, -d.x), ${f(H.door.half)}, 0.0, ${f(H.door.spring)}, ${f(H.door.depth)}); if (w.y == 0.0) { h.t = -1.0; } else { h.t += w.x; h.n = vec3f(0.0, w.w, w.z); h.mat = select(3, 0, w.w > 0.99); } }
    else if (dot(rq, rq) < ${f(H.rose.r ** 2)}) { let a = atan2(rq.y, rq.x); let r = length(rq); let bar = min(abs(sin(a * 4.0)) * r / 4.0, abs(r - 0.3)); if (bar > 0.03) { h.t = -1.0; } } }
  else if (h.id == 1.0 && h.mat == 1) { let s = sign(p.z); let u = p.x - hallWinX(p.x); if (hallArch(vec2f(u, p.y), ${f(H.window.half)}, ${f(H.window.sill)}, ${f(H.window.spring)}) < 0.0) { let w = hallTunnel(vec3f(u, p.y, 0.0), vec3f(d.x, d.y, d.z * s), ${f(H.window.half)}, ${f(H.window.sill)}, ${f(H.window.spring)}, ${f(H.window.depth)});
      let tm = 0.3 / max(d.z * s, 1e-5); let m = vec2f(u, p.y) + d.xy * tm; if (tm < w.x && (abs(m.x) < 0.035 || abs(fract(m.y / 0.72) - 0.5) < 0.028)) { h.t += tm; h.mat = 5; } else if (w.y == 0.0) { h.t = -1.0; } else { h.t += w.x; h.n = vec3f(w.z, w.w, 0.0); h.mat = 3; } } }
  return h; }
// Analytic soft sun visibility through windows, rose and portal, past the columns.
fn hallSun(p: vec3f, s: vec3f) -> f32 { let tz = (sign(s.z) * ${f(H.wallZ)} - p.z) / s.z; let tx = -p.x / s.x; var v = 0.0; let t = min(tz, tx); let pen = 0.008 + 0.0075 * t;
  if (p.x < 0.0) { let q = p + s * (-${f(H.door.depth)} - p.x) / s.x; return smoothstep(0.02, -0.02, hallArch(q.zy, ${f(H.door.half)}, -1.0, ${f(H.door.spring)})); }
  if (tz < tx) { let q = p + s * tz; let q2 = q + s * ${f(H.window.depth)} / abs(s.z); let xc = hallWinX(q.x); let e = max(hallArch(vec2f(q.x - xc, q.y), ${f(H.window.half)}, ${f(H.window.sill)}, ${f(H.window.spring)}), hallArch(vec2f(q2.x - xc, q2.y), ${f(H.window.half)}, ${f(H.window.sill)}, ${f(H.window.spring)})); v = smoothstep(pen, -pen, e); if (v > 0.0) { let m = mix(q, q2, 0.66); v *= mix(1.0, smoothstep(0.035 - pen, 0.035 + pen, abs(m.x - xc)), min(1.0, 0.035 / pen)); } }
  else { let q = p + s * tx; let q2 = q + s * ${f(H.door.depth)} / abs(s.x); v = smoothstep(pen, -pen, max(hallArch(q.zy, ${f(H.door.half)}, -1.0, ${f(H.door.spring)}), hallArch(q2.zy, ${f(H.door.half)}, -1.0, ${f(H.door.spring)}))); v = max(v, smoothstep(pen, -pen, length(q.zy - vec2f(0.0, ${f(H.rose.y)})) - ${f(H.rose.r)}) * 0.8); }
  if (v <= 0.0) { return 0.0; } let k = normalize(s.xz); let ch = length(s.xz); for (var i = 0; i < 8; i++) { let e = HC[i] - p.xz; let a = dot(e, k); if (a < 0.0 || a > t * ch) { continue; } let w = 0.006 + 0.0075 * a / ch; v *= smoothstep(-w, w, abs(e.x * k.y - e.y * k.x) - ${f(H.colR)}); if (v <= 0.0) { return 0.0; } } return v; }
fn hallPanel(p: vec3f, n: vec3f, c: vec3f, m: vec3f, A: f32, wrap: f32) -> f32 { let v = c - p; let d2 = dot(v, v); let l = v / sqrt(d2); return A * max((dot(n, l) + wrap) / (1.0 + wrap), 0.0) * max(-dot(m, l), 0.0) / (3.14159 * d2 + A); }
// Diffuse sky light arriving through the openings plus one warm bounce off the sunlit floor. n = 0 gives the mean over directions.
fn hallAmbient(p: vec3f, n: vec3f, L: HallLight) -> vec3f { let w = select(0.15, 1.0, dot(n, n) < 0.5); var e = hallPanel(p, n, vec3f(-0.45, 2.3, 0.0), vec3f(1.0, 0.0, 0.0), 13.0, w) * 1.25; e += hallPanel(p, n, vec3f(-0.1, 6.75, 0.0), vec3f(1.0, 0.0, 0.0), 1.6, w);
  var s = 0.0; for (var i = 0; i < 5; i++) { let x = 1.5 + 3.0 * f32(i); s += hallPanel(p, n, vec3f(x, 3.5, -${f(H.wallZ)}), vec3f(0.0, 0.0, 1.0), 3.4, w) + hallPanel(p, n, vec3f(x, 3.5, ${f(H.wallZ)}), vec3f(0.0, 0.0, -1.0), 3.4, w); }
  let b = 0.5 - 0.5 * n.y; return L.sky * (vec3f(0.92, 1.0, 1.08) * e + vec3f(0.62, 0.80, 1.05) * s) + L.sunColor * vec3f(0.011, 0.0088, 0.0062) * (0.35 + 0.65 * b) * smoothstep(17.0, 6.0, p.x); }
struct HallMat { a: vec3f, n: vec3f, rough: f32, ao: f32, wet: f32 }
fn hallMaterial(p: vec3f, h: HallHit, lod: i32) -> HallMat { var m: HallMat; m.n = h.n; m.ao = 1.0; m.rough = 0.62; let big = fbm(p * 0.7 + 3.0, 2); var fine = 0.0; if (lod == 0) { fine = fbm(p * vec3f(5.0, 9.0, 5.0), 5); } else { fine = 0.6 * gnoise(p * vec3f(5.0, 9.0, 5.0)); }
  var a = mix(vec3f(0.36, 0.315, 0.255), vec3f(0.60, 0.545, 0.455), clamp(0.5 + 0.55 * fine + 0.5 * big, 0.0, 1.0)); var bump = 1.0;
  if (h.mat == 0) { let q = p.xz / 1.0 + vec2f(0.0, 0.5); let id = floor(q); let g = abs(fract(q) - 0.5); let e = 0.5 - max(g.x, g.y); let r = hash22(vec2i(id) + 11); let ck = (i32(id.x) + i32(id.y)) & 1; let vein = pow(1.0 - abs(gnoise(p * 1.7 + r.x * 20.0 + 0.8 * fine)), 9.0);
    a = select(vec3f(0.56, 0.51, 0.43), vec3f(0.115, 0.125, 0.115), ck == 1) * (0.8 + 0.3 * r.y + 0.35 * fine); a = mix(a, vec3f(0.62, 0.58, 0.5), vein * 0.35); let j = smoothstep(0.004, 0.012, e); a *= mix(0.35, 1.0, j); m.rough = mix(0.6, 0.27 + 0.16 * abs(fine) + 0.1 * r.x, j); bump = 0.22; m.ao = smoothstep(-0.1, 0.45, hallColumns(vec3f(p.x, 0.3, p.z))) * 0.6 + 0.4; m.ao *= smoothstep(-0.2, 1.0, ${f(H.wallZ)} - abs(p.z)); }
  else if (h.mat == 1 || h.mat == 4) { var uv = vec2f(p.x, p.y); if (abs(h.n.x) > 0.7) { uv = p.zy; } if (h.id == 4.0) { uv = p.xz; } if (h.mat == 4) { uv = vec2f(p.x, atan2(p.y - 6.2, p.z) * 2.1); } let row = floor(uv.y / 0.44); let q = vec2f(uv.x / 0.95 + 0.5 * fract(row * 0.5) * 2.0 + 0.13 * hash11(u32(i32(row) + 90)), uv.y / 0.44); let id = floor(q); let g = 0.5 - abs(fract(q) - 0.5); let e = min(g.x * 0.95, g.y * 0.44); let r = hash22(vec2i(id) + 40);
    a *= 0.82 + 0.3 * r.x; a *= mix(0.55, 1.0, smoothstep(0.002, 0.012, e)); a *= mix(vec3f(1.0), vec3f(1.05, 0.98, 0.9), r.y); m.ao = 0.55 + 0.45 * smoothstep(0.0, 0.8, p.y); if (h.id == 1.0) { let u = p.x - hallWinX(p.x); let w = hallArch(vec2f(u, p.y), ${f(H.window.half)}, ${f(H.window.sill)}, ${f(H.window.spring)}); a *= 1.0 - 0.45 * smoothstep(0.004, 0.0, abs(w - 0.16) - 0.004); m.ao *= 1.0 - 0.5 * smoothstep(0.03, 0.0, abs(w - 0.18)); }
    if (h.id == 3.0) { let w = hallArch(p.zy, ${f(H.door.half)}, -1.0, ${f(H.door.spring)}); m.ao *= 1.0 - 0.6 * smoothstep(0.03, 0.0, abs(w - 0.32)) - 0.4 * smoothstep(0.02, 0.0, abs(w - 0.2)); } }
  else if (h.mat == 2) { a = mix(vec3f(0.56, 0.515, 0.44), vec3f(0.74, 0.69, 0.60), clamp(0.5 + 0.6 * fine + 0.5 * big, 0.0, 1.0)); let dr = floor(p.y / 1.13); a *= 0.9 + 0.16 * hash11(u32(i32(dr) + 17 * i32(h.id))); a *= mix(0.6, 1.0, smoothstep(0.002, 0.007, abs(p.y - 1.13 * round(p.y / 1.13)))); let ang = atan2(h.n.z, h.n.x) * 20.0 / 6.2831853; let u = fract(ang) - 0.5; let sl = u * 1.5; m.n = normalize(h.n - sl * vec3f(-h.n.z, 0.0, h.n.x)); m.ao = 0.55 + 0.45 * smoothstep(0.0, 0.42, abs(u)); m.ao *= 0.6 + 0.4 * smoothstep(0.3, 1.2, p.y); m.rough = 0.5; bump = 0.5; }
  else if (h.mat == 3) { a *= 1.08; m.ao = 0.75; }
  else if (h.mat == 5) { a = vec3f(0.03); }
  if (lod == 0) { let b = (gnoised(p * 17.0).xyz * 0.06 + gnoised(p * 61.0).xyz * 0.045) * bump; m.n = normalize(m.n - (b - m.n * dot(b, m.n))); }
  m.a = a; m.a *= 0.62; let sp = hallWet(p, h.n); let edge = 0.5 * fine + 0.35 * big; m.wet = smoothstep(0.25, 0.55, sp + 0.35 * edge * (1.0 - abs(2.0 * clamp(sp, 0.0, 1.0) - 1.0))); m.a *= mix(vec3f(1.0), vec3f(0.40, 0.42, 0.44), m.wet); m.rough = mix(m.rough, 0.13 + 0.12 * abs(fine), m.wet * 0.92); return m; }
fn hallShade(p: vec3f, h: HallHit, m: HallMat, v: vec3f, L: HallLight, lod: i32) -> vec3f { let nl = dot(m.n, L.sunDir); var c = vec3f(0.0); if (nl > 0.0 && dot(h.n, L.sunDir) > 0.0) { let s = hallSun(p + h.n * 0.004, L.sunDir); if (s > 0.0) { let sun = L.sunColor * s * nl * hallWater(p, h.n); let hv = normalize(v + L.sunDir); let al = m.rough * m.rough; let sp = dGGX(max(dot(m.n, hv), 0.0), al) * vSmith(max(dot(m.n, v), 0.03), nl, al) * (0.04 + 0.96 * pow(1.0 - max(dot(hv, v), 0.0), 5.0)); c = sun * (m.a / PI + min(sp, 30.0)); } }
  let w = hallWaterAmb(p + h.n * 0.06); return c + m.a * hallAmbient(p, m.n, L) * m.ao * w; }
`;
