/** Two-level BVH4 traversal, analytic shapes, hit reconstruction. Bindings: ptNodes, ptTris, ptTriX, ptObjs. */
export const trace = (F) => /* wgsl */`
struct PtNode { lx: vec4f, ly: vec4f, lz: vec4f, hx: vec4f, hy: vec4f, hz: vec4f, child: vec4u, pad: vec4u }
struct PtObj { w0: vec4f, w1: vec4f, w2: vec4f, o0: vec4f, o1: vec4f, o2: vec4f, info: vec4u, info2: vec4u } // info: shape, material, root node, light+1; info2: flags
struct PtHit { t: f32, obj: u32, tri: u32, uv: vec2f }
const PT_NONE = 0xFFFFFFFFu; const PT_POP = 0xFFFFFFFEu; const PT_STACK = ${F.stack}u;
const PT_ANY = 1u; const PT_CAMERA = 2u;
const PT_OF_HIDDEN = 1u; const PT_OF_TSHADOW = 2u; const PT_OF_NOSHADOW = 4u;
@group(0) @binding(1) var<storage, read> ptNodes: array<PtNode>;
@group(0) @binding(2) var<storage, read> ptTris: array<vec4f>;
@group(0) @binding(3) var<storage, read> ptTriX: array<vec4u>;
@group(0) @binding(4) var<storage, read> ptObjs: array<PtObj>;
${F.priv ? `var<private> ptStack: array<array<u32, 1>, ${F.stack}>;` : `var<workgroup> ptStack: array<array<u32, ${F.wg * F.wg}>, ${F.stack}>;`}
var<private> ptLane: u32;
var<private> ptShadowT: vec3f; var<private> ptShadowOD: vec3f;

fn ptToObj(b: PtObj, p: vec3f) -> vec3f { let q = vec4f(p, 1.0); return vec3f(dot(b.w0, q), dot(b.w1, q), dot(b.w2, q)); }
fn ptDirToObj(b: PtObj, d: vec3f) -> vec3f { return vec3f(dot(b.w0.xyz, d), dot(b.w1.xyz, d), dot(b.w2.xyz, d)); }
fn ptToWorld(b: PtObj, p: vec3f) -> vec3f { let q = vec4f(p, 1.0); return vec3f(dot(b.o0, q), dot(b.o1, q), dot(b.o2, q)); }
fn ptDirToWorld(b: PtObj, d: vec3f) -> vec3f { return vec3f(dot(b.o0.xyz, d), dot(b.o1.xyz, d), dot(b.o2.xyz, d)); }
fn ptNrmToWorld(b: PtObj, n: vec3f) -> vec3f { return normalize(n.x * b.w0.xyz + n.y * b.w1.xyz + n.z * b.w2.xyz); }

// Unit shapes in object space: 1 sphere, 2 box, 3 rect (xz, +y), 4 disk, 5 cylinder, 6 plane (infinite). Returns t or -1.
fn ptShape(shape: u32, o: vec3f, d: vec3f, tmax: f32) -> f32 {
  if (shape == 1u) { let a = dot(d, d); let b = dot(o, d) / a; let q = o - b * d; let h = 1.0 - dot(q, q); if (h < 0.0) { return -1.0; } let s = sqrt(h / a); let t = select(-b - s, -b + s, -b - s <= 0.0); return select(-1.0, t, t > 0.0 && t < tmax); }
  if (shape == 2u) { let inv = 1.0 / select(d, vec3f(1e-20), abs(d) < vec3f(1e-20)); let a = (-1.0 - o) * inv; let b = (1.0 - o) * inv; let mn = min(a, b); let mx = max(a, b); let t0 = max(mn.x, max(mn.y, mn.z)); let t1 = min(mx.x, min(mx.y, mx.z)); if (t0 > t1) { return -1.0; } let t = select(t0, t1, t0 <= 0.0); return select(-1.0, t, t > 0.0 && t < tmax); }
  if (shape == 5u) { let a = dot(d.xz, d.xz); var t0 = -1e30; var t1 = 1e30; if (a > 1e-20) { let b = dot(o.xz, d.xz) / a; let q = o.xz - b * d.xz; let h = 1.0 - dot(q, q); if (h < 0.0) { return -1.0; } let s = sqrt(h / a); t0 = -b - s; t1 = -b + s; } else if (dot(o.xz, o.xz) > 1.0) { return -1.0; }
    let iy = 1.0 / select(d.y, 1e-20, abs(d.y) < 1e-20); let u = (-1.0 - o.y) * iy; let v = (1.0 - o.y) * iy; t0 = max(t0, min(u, v)); t1 = min(t1, max(u, v)); if (t0 > t1) { return -1.0; } let t = select(t0, t1, t0 <= 0.0); return select(-1.0, t, t > 0.0 && t < tmax); }
  if (abs(d.y) < 1e-20) { return -1.0; } let t = -o.y / d.y; if (!(t > 0.0 && t < tmax)) { return -1.0; } if (shape == 6u) { return t; } let p = o.xz + t * d.xz;
  if (shape == 3u) { return select(-1.0, t, max(abs(p.x), abs(p.y)) <= 1.0); } return select(-1.0, t, dot(p, p) <= 1.0);
}
fn ptInv(d: vec3f) -> vec3f { return 1.0 / select(d, select(vec3f(-1e-18), vec3f(1e-18), d >= vec3f(0.0)), abs(d) < vec3f(1e-18)); }

// mode: PT_ANY stops at the first hit; PT_CAMERA skips hidden objects. only: restrict to one object (random walks), PT_NONE = whole scene.
fn ptTrace(o0: vec3f, d0: vec3f, tmax: f32, mode: u32, only: u32) -> PtHit {
  var h = PtHit(tmax, PT_NONE, 0u, vec2f(0.0)); var o = o0; var d = d0; var inv = ptInv(d); var obj = PT_NONE; var sp = 1u; let lane = ${F.priv ? '0u' : 'ptLane'}; ptStack[0][lane] = PT_NONE; var cur = ptu.root;
  if (only != PT_NONE) { cur = 0x80000000u | only; } // enter the object as if the top-level tree had led there
  else { for (var i = 0u; i < ptu.planes; i++) { let B = ptObjs[i]; if ((mode & PT_CAMERA) != 0u && (B.info2.x & PT_OF_HIDDEN) != 0u) { continue; } if ((mode & PT_ANY) != 0u && (B.info2.x & PT_OF_NOSHADOW) != 0u) { continue; } let t = ptShape(B.info.x, ptToObj(B, o0), ptDirToObj(B, d0), h.t); if (t > 0.0) { h.t = t; h.obj = i; if ((mode & PT_ANY) != 0u) { return h; } } } }
  loop {
    if (cur < 0x80000000u) {
      let n = &ptNodes[cur];
      let ax = ((*n).lx - o.x) * inv.x; let bx = ((*n).hx - o.x) * inv.x; let ay = ((*n).ly - o.y) * inv.y; let by = ((*n).hy - o.y) * inv.y; let az = ((*n).lz - o.z) * inv.z; let bz = ((*n).hz - o.z) * inv.z;
      let tn = max(max(min(ax, bx), min(ay, by)), max(min(az, bz), vec4f(0.0))); let tf = min(min(max(ax, bx), max(ay, by)), min(max(az, bz), vec4f(h.t))) * 1.0000005;
      var c = (*n).child; var t = select(vec4f(1e30), tn, (tn <= tf) & (c != vec4u(PT_NONE)));
      if (t.y < t.x) { t = t.yxzw; c = c.yxzw; } if (t.w < t.z) { t = t.xywz; c = c.xywz; } if (t.z < t.x) { t = t.zyxw; c = c.zyxw; } if (t.w < t.y) { t = t.xwzy; c = c.xwzy; } if (t.z < t.y) { t = t.xzyw; c = c.xzyw; }
      if (t.x < 1e30) { cur = c.x; if (t.w < 1e30 && sp < PT_STACK) { ptStack[sp][lane] = c.w; sp++; } if (t.z < 1e30 && sp < PT_STACK) { ptStack[sp][lane] = c.z; sp++; } if (t.y < 1e30 && sp < PT_STACK) { ptStack[sp][lane] = c.y; sp++; } continue; }
    } else if (cur == PT_NONE) { break; }
    else if (cur == PT_POP) { o = o0; d = d0; inv = ptInv(d); obj = PT_NONE; }
    else if (obj != PT_NONE) {
      var k = cur & 0x0FFFFFFFu; let e = k + ((cur >> 28u) & 7u);
      loop {
        let v0 = ptTris[k * 3u].xyz; let e1 = ptTris[k * 3u + 1u].xyz; let e2 = ptTris[k * 3u + 2u].xyz; let p = cross(d, e2); let det = dot(e1, p); let id = 1.0 / det; let s = o - v0; let u = dot(s, p) * id; let q = cross(s, e1); let v = dot(d, q) * id; let t = dot(e2, q) * id;
        if (det != 0.0 && u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > 0.0 && t < h.t) {
          if ((mode & PT_ANY) != 0u) { ${F.tshadow ? 'let B = ptObjs[obj]; if ((B.info2.x & PT_OF_TSHADOW) != 0u) { ptFilterShadow(B, t, det > 0.0, abs(det) / max(length(cross(e1, e2)) * length(d), 1e-30)); } else { h.t = t; h.obj = obj; return h; }' : 'h.t = t; h.obj = obj; return h;'} }
          else { h.t = t; h.obj = obj; h.tri = k; h.uv = vec2f(u, v); } }
        if (k == e) { break; } k++;
      }
    } else {
      let i = cur & 0x0FFFFFFFu; let B = ptObjs[i]; let fl = B.info2.x;
      if (!((mode & PT_CAMERA) != 0u && (fl & PT_OF_HIDDEN) != 0u) && !((mode & PT_ANY) != 0u && (fl & PT_OF_NOSHADOW) != 0u)) {
        let oo = ptToObj(B, o0); let od = ptDirToObj(B, d0);
        if (B.info.x == 0u) { if (sp < PT_STACK) { ptStack[sp][lane] = PT_POP; sp++; } o = oo; d = od; inv = ptInv(d); obj = i; cur = B.info.z; continue; }
        let t = ptShape(B.info.x, oo, od, h.t);
        if (t > 0.0) { ${F.tshadow ? `if ((mode & PT_ANY) != 0u && (fl & PT_OF_TSHADOW) != 0u) { // both crossings of a closed shape
            ptFilterShadow(B, t, true, 0.8); if (B.info.x == 1u || B.info.x == 2u || B.info.x == 5u) { let p2 = oo + od * (t * 1.0001 + 1e-6); let t2 = ptShape(B.info.x, p2, od, h.t - t); if (t2 > 0.0) { ptFilterShadow(B, t + t2, false, 0.8); } } } else {` : '{'} h.t = t; h.obj = i; if ((mode & PT_ANY) != 0u) { return h; } } }
      }
    }
    sp--; cur = ptStack[sp][lane];
  }
  return h;
}

${F.tshadow ? /* wgsl */`fn ptFilterShadow(b: PtObj, t: f32, front: bool, cosI: f32) { let m = ptMats[b.info.y]; let thin = (bitcast<u32>(m.b.w) & PT_THIN) != 0u; let f = ptFresnel(cosI, m.f.x); ptShadowT *= m.a.xyz * (1.0 - select(f, 2.0 * f / (1.0 + f), thin)); if (!thin) { ptShadowOD += select(t, -t, front) * m.g.xyz; } }` : ''}
// Everything a material can know about the hit point.
struct PtPoint { p: vec3f, t: f32, op: vec3f, mat: u32, n: vec3f, obj: u32, uv: vec2f, front: bool, light: u32, ns: vec3f, tangent: vec3f, shadowP: vec3f }
fn ptOct(v: u32) -> vec3f { let f = unpack2x16unorm(v) * 2.0 - 1.0; var n = vec3f(f, 1.0 - abs(f.x) - abs(f.y)); let t = max(-n.z, 0.0); n.x += select(t, -t, n.x >= 0.0); n.y += select(t, -t, n.y >= 0.0); return normalize(n); }
fn ptPoint(h: PtHit, o: vec3f, d: vec3f) -> PtPoint {
  let B = ptObjs[h.obj]; var r: PtPoint; r.t = h.t; r.obj = h.obj; r.mat = B.info.y; r.light = B.info.w; var no: vec3f; var nso: vec3f; var tg = vec3f(0.0);
  if (B.info.x == 0u) {
    let a = ptTris[h.tri * 3u]; let b = ptTris[h.tri * 3u + 1u]; let c = ptTris[h.tri * 3u + 2u]; let x = ptTriX[h.tri]; let w = 1.0 - h.uv.x - h.uv.y;
    r.op = a.xyz + h.uv.x * b.xyz + h.uv.y * c.xyz; no = normalize(cross(b.xyz, c.xyz)); nso = no; r.p = ptToWorld(B, r.op); r.shadowP = r.p;
    let u0 = unpack2x16float(x.x); let u1 = unpack2x16float(x.y); let u2 = unpack2x16float(x.z); r.uv = u0 * w + u1 * h.uv.x + u2 * h.uv.y;
    let da = u1 - u0; let db = u2 - u0; let det = da.x * db.y - da.y * db.x; if (abs(det) > 1e-14) { tg = (b.xyz * db.y - c.xyz * da.y) / det; }
    if (bitcast<u32>(a.w) != 0u) { let na = ptOct(bitcast<u32>(a.w)); let nb = ptOct(bitcast<u32>(b.w)); let nc = ptOct(bitcast<u32>(c.w)); nso = na * w + nb * h.uv.x + nc * h.uv.y; if (dot(nso, nso) < 1e-8) { nso = no; } if (dot(nso, no) < 0.0) { no = -no; }
      // Hanika 2021, shadow terminator: lift the shadow origin to the tangent planes of the vertex normals
      let sp = r.op - w * min(0.0, dot(r.op - a.xyz, na)) * na - h.uv.x * min(0.0, dot(r.op - a.xyz - b.xyz, nb)) * nb - h.uv.y * min(0.0, dot(r.op - a.xyz - c.xyz, nc)) * nc; r.shadowP = ptToWorld(B, sp); }
    let m = x.w >> 24u; if (m != 0u) { r.mat = m - 1u; }
  } else {
    var q = ptToObj(B, o + d * h.t); let s = B.info.x; no = vec3f(0.0, 1.0, 0.0);
    if (s == 1u) { q = normalize(q); no = q; r.uv = vec2f(atan2(q.z, q.x) * 0.15915494 + 0.5, acos(clamp(q.y, -1.0, 1.0)) * 0.31830989); tg = vec3f(-q.z, 0.0, q.x); }
    else if (s == 2u) { let a = abs(q); if (a.x > a.y && a.x > a.z) { no = vec3f(sign(q.x), 0.0, 0.0); q.x = no.x; r.uv = q.zy * 0.5 + 0.5; tg = vec3f(0.0, 0.0, 1.0); } else if (a.y > a.z) { no = vec3f(0.0, sign(q.y), 0.0); q.y = no.y; r.uv = q.xz * 0.5 + 0.5; tg = vec3f(1.0, 0.0, 0.0); } else { no = vec3f(0.0, 0.0, sign(q.z)); q.z = no.z; r.uv = q.xy * 0.5 + 0.5; tg = vec3f(1.0, 0.0, 0.0); } }
    else if (s == 5u) { if (abs(q.y) > 0.99999 && dot(q.xz, q.xz) < 0.99999) { no = vec3f(0.0, sign(q.y), 0.0); q.y = no.y; r.uv = vec2f(atan2(q.z, q.x) * 0.15915494 + 0.5, length(q.xz)); tg = vec3f(-q.z, 0.0, q.x); } else { let l = 1.0 / max(length(q.xz), 1e-9); q = vec3f(q.x * l, q.y, q.z * l); no = vec3f(q.x, 0.0, q.z); r.uv = vec2f(atan2(q.z, q.x) * 0.15915494 + 0.5, q.y * 0.5 + 0.5); tg = vec3f(-q.z, 0.0, q.x); } }
    else { q.y = 0.0; if (s == 4u) { r.uv = vec2f(atan2(q.z, q.x) * 0.15915494 + 0.5, length(q.xz)); tg = vec3f(-q.z, 0.0, q.x); } else { r.uv = select(q.xz * 0.5 + 0.5, q.xz, s == 6u); tg = vec3f(1.0, 0.0, 0.0); } }
    r.op = q; nso = no; r.p = ptToWorld(B, q); r.shadowP = r.p;
  }
  r.n = ptNrmToWorld(B, no); r.ns = ptNrmToWorld(B, nso); r.tangent = ptDirToWorld(B, tg); r.front = dot(r.n, d) < 0.0; return r;
}
// Origin offset that scales with floating point precision (Waechter & Binder 2019)
fn ptOffset(p: vec3f, n: vec3f) -> vec3f { let k = vec3i(512.0 * n); let q = bitcast<vec3f>(bitcast<vec3i>(p) + select(k, -k, p < vec3f(0.0))); return select(q, p + n * ptu.eps, abs(p) < vec3f(0.03125)); }
`;
