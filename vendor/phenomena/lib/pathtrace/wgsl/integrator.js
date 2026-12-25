/** The path loop. One invocation renders ptu.spp samples of one pixel, regenerating paths in place so SIMD lanes stay busy. */
export const PT_UNIFORMS = { width: 'u32', height: 'u32', tileY: 'u32', spp: 'u32', base: 'u32', seed: 'u32', bounces: 'u32', specBounces: 'u32', sssSteps: 'u32', maxIter: 'u32', planes: 'u32', root: 'u32', nLights: 'u32', cameraList: 'u32', clampI: 'f32', regularize: 'f32', envGain: 'f32', envYaw: 'f32', envWeight: 'f32', eps: 'f32', background: 'vec4f', fogA: 'vec3f', fogG: 'f32', fogS: 'vec3f', fogOn: 'f32', fogLo: 'vec3f', time: 'f32', fogHi: 'vec3f', blades: 'f32', filterWidth: 'f32', rrStart: 'u32', tileX: 'u32', debug: 'u32' };
export const TABLES = { WAVE: 16, WAVES: 64, ENV: 1024, EW: 512, EH: 256 };
const T = TABLES;
export const lights = (F) => /* wgsl */`
struct PtLight { p: vec4f, u: vec4f, v: vec4f, n: vec4f, e: vec4f, x: vec4f } // p.w type 0 rect 1 disk 2 sphere | u.w area | v.w feather | n.w two-sided | e.w luma | x radius, gradient, spread, -
@group(0) @binding(8) var<uniform> ptL: PtLights;
@group(0) @binding(9) var<storage, read> ptTables: array<f32>;
@group(0) @binding(10) var ptEnvTex: texture_2d<f32>;
@group(0) @binding(11) var ptEnvSmp: sampler;
struct PtLS { wi: vec3f, dist: f32, e: vec3f, pdf: f32 }
fn ptWave(u: f32) -> vec4f { let x = u * ${T.WAVES}.0; let i = min(u32(x), ${T.WAVES - 1}u); let f = x - f32(i); let a = ${T.WAVE}u + i * 4u; return mix(vec4f(ptTables[a], ptTables[a + 1u], ptTables[a + 2u], ptTables[a + 3u]), vec4f(ptTables[a + 4u], ptTables[a + 5u], ptTables[a + 6u], ptTables[a + 7u]), f); }
fn ptLightGet(i: u32) -> PtLight { let k = i * 6u; return PtLight(ptL.v[k], ptL.v[k + 1u], ptL.v[k + 2u], ptL.v[k + 3u], ptL.v[k + 4u], ptL.v[k + 5u]); }
fn ptLightLe(l: PtLight, st: vec2f, c0: f32) -> vec3f { if (l.p.w > 1.5) { return l.e.xyz; } var c = c0; if (l.n.w > 0.5) { c = abs(c); } if (c <= 0.0) { return vec3f(0.0); } var k = 1.0;
  if (l.v.w > 0.0) { if (l.p.w > 0.5) { k = smoothstep(1.0, 1.0 - l.v.w, length(st)); } else { let q = smoothstep(vec2f(1.0), vec2f(1.0 - l.v.w), abs(st)); k = q.x * q.y; } } k *= max(1.0 + l.x.y * st.y, 0.0) * mix(1.0, exp(-1.5 * dot(st, st)) * 1.8, l.x.w); if (l.x.z > 0.0) { k *= pow(c, l.x.z); } return l.e.xyz * k; }
// Expected unshadowed contribution of a light at p: luma * solid angle
fn ptLightWeight(l: PtLight, p: vec3f) -> f32 { let d = l.p.xyz - p; let d2 = dot(d, d);
  if (l.p.w > 1.5) { let r2 = l.x.x * l.x.x; if (d2 <= r2 * 1.0001) { return 0.0; } return l.e.w * 6.2831853 * (1.0 - sqrt(max(0.0, 1.0 - r2 / d2))); }
  var c = -dot(d, l.n.xyz); let ext = sqrt(l.u.w); if (l.n.w > 0.5) { c = abs(c); } if (c <= 0.0) { return 0.0; } let cc = c / sqrt(d2 + 1e-12); return l.e.w * l.u.w * (0.1 + 0.9 * cc) / (d2 + 0.25 * ext * ext + 1e-12) * mix(1.0, pow(cc, l.x.z), step(0.01, l.x.z)); }
fn ptLightTotal(p: vec3f) -> f32 { var s = ptu.envWeight; for (var i = 0u; i < ptu.nLights; i++) { s += ptLightWeight(ptLightGet(i), p); } return s; }
fn ptLightPdfGeom(l: PtLight, p: vec3f, d: vec3f, t: f32) -> f32 { if (l.p.w > 1.5) { let e = l.p.xyz - p; return 1.0 / max(6.2831853 * (1.0 - sqrt(max(0.0, 1.0 - l.x.x * l.x.x / dot(e, e)))), 1e-9); } return t * t / max(abs(dot(d, l.n.xyz)) * l.u.w, 1e-12); }
fn ptYaw(d: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(c * d.x - s * d.z, d.y, s * d.x + c * d.z); }
fn ptEnvLe(d0: vec3f) -> vec3f { let d = ptYaw(d0, ptu.envYaw); return textureSampleLevel(ptEnvTex, ptEnvSmp, vec2f(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989), 0.0).rgb * ptu.envGain; }
const PT_CDF = ${T.ENV + T.EH + 1}u;
fn ptEnvPdf(d0: vec3f) -> f32 { let d = ptYaw(d0, ptu.envYaw); let y = clamp(acos(clamp(d.y, -1.0, 1.0)) * 0.31830989, 0.0, 0.999999); let x = fract(atan2(d.z, d.x) * 0.15915494 + 0.5); let j = u32(y * ${T.EH}.0); let i = min(u32(x * ${T.EW}.0), ${T.EW - 1}u); let r = PT_CDF + j * ${T.EW + 1}u + i;
  let sy = sqrt(max(1.0 - d.y * d.y, 1e-8)); return (ptTables[${T.ENV}u + j + 1u] - ptTables[${T.ENV}u + j]) * (ptTables[r + 1u] - ptTables[r]) * ${T.EW * T.EH}.0 / (19.7392088 * sy); }
fn ptFind(base: u32, n: u32, u: f32) -> u32 { var lo = 0u; var hi = n; while (hi - lo > 1u) { let m = (lo + hi) >> 1u; if (ptTables[base + m] <= u) { lo = m; } else { hi = m; } } return lo; }
fn ptEnvSample(u: vec2f) -> vec3f { let j = ptFind(${T.ENV}u, ${T.EH}u, u.y); let a = ptTables[${T.ENV}u + j]; let b = ptTables[${T.ENV}u + j + 1u]; let y = (f32(j) + clamp((u.y - a) / max(b - a, 1e-12), 0.0, 1.0)) / ${T.EH}.0; let r = PT_CDF + j * ${T.EW + 1}u; let i = ptFind(r, ${T.EW}u, u.x); let c = ptTables[r + i]; let e = ptTables[r + i + 1u]; let x = (f32(i) + clamp((u.x - c) / max(e - c, 1e-12), 0.0, 1.0)) / ${T.EW}.0;
  let th = y * 3.14159265; let ph = (x - 0.5) * 6.2831853; return ptYaw(vec3f(sin(th) * cos(ph), cos(th), sin(th) * sin(ph)), -ptu.envYaw); }
fn ptLightSample(p: vec3f, ul: f32, u: vec2f) -> PtLS {
  var r: PtLS; let total = ptLightTotal(p); if (total <= 0.0) { return r; } var x = ul * total; if (x < ptu.envWeight) { r.wi = ptEnvSample(u); r.dist = 1e30; r.e = ptEnvLe(r.wi); r.pdf = ptEnvPdf(r.wi) * ptu.envWeight / total; return r; } x -= ptu.envWeight;
  var l: PtLight; var w = 0.0; for (var i = 0u; i < ptu.nLights; i++) { let c = ptLightGet(i); let cw = ptLightWeight(c, p); if (cw > 0.0) { l = c; w = cw; if (x < cw) { break; } } x -= cw; } if (w <= 0.0) { return r; }
  if (l.p.w > 1.5) { let e = l.p.xyz - p; let d2 = dot(e, e); let d = sqrt(d2); let cm = sqrt(max(0.0, 1.0 - l.x.x * l.x.x / d2)); r.wi = coneDir(e / d, cm, u); let b = dot(e, r.wi); r.dist = b - sqrt(max(0.0, l.x.x * l.x.x - (d2 - b * b))); r.e = l.e.xyz; r.pdf = w / total / max(6.2831853 * (1.0 - cm), 1e-9); return r; }
  var st = u * 2.0 - 1.0; if (l.p.w > 0.5) { st = diskSample(u); } let e = l.p.xyz + l.u.xyz * st.x + l.v.xyz * st.y - p; r.dist = length(e); r.wi = e / r.dist; let c = -dot(r.wi, l.n.xyz); r.e = ptLightLe(l, st, c); r.pdf = w / total * r.dist * r.dist / max(abs(c) * l.u.w, 1e-12); return r;
}
`;
export const integrator = (F) => { const MED = F.sss || F.media; return /* wgsl */`
@group(0) @binding(0) var<uniform> ptu: PtU;
@group(0) @binding(12) var<uniform> view: View;
@group(0) @binding(13) var<storage, read_write> ptAccum: array<vec4f>; // 4 per pixel: rgb+count | albedo+coverage | normal+depth | luma^2, object id, -, -
// interior list: four 8-bit slots of material id + 1; the highest priority one is the medium we are in
fn ptTop(l: u32) -> u32 { if (l <= 0xFFu) { return l; } var best = 0u; var bp = -1e9; for (var i = 0u; i < 32u; i += 8u) { let m = (l >> i) & 0xFFu; if (m != 0u) { let p = ptMats[m - 1u].h.w; if (p > bp) { bp = p; best = m; } } } return best; }
fn ptPush(l: u32, m: u32) -> u32 { return (l << 8u) | m; }
fn ptPull(l: u32, m: u32) -> u32 { for (var i = 0u; i < 32u; i += 8u) { if (((l >> i) & 0xFFu) == m) { let lo = l & ((1u << i) - 1u); return lo | (((l >> i) >> 8u) << i); } } return l; }
fn ptIor(m: u32, lam: f32) -> f32 { if (m == 0u) { return 1.0; } let q = ptMats[m - 1u].f; if (lam <= 0.0 || q.y == 0.0) { return q.x; } let l = lam * 1e-3; return q.x + q.y * (1.0 / (l * l) - 2.8796); }
fn ptFogSeg(o: vec3f, d: vec3f, tmax: f32) -> vec2f { let inv = ptInv(d); let a = (ptu.fogLo - o) * inv; let b = (ptu.fogHi - o) * inv; let mn = min(a, b); let mx = max(a, b); return vec2f(max(max(mn.x, max(mn.y, mn.z)), 0.0), min(min(mx.x, min(mx.y, mx.z)), tmax)); }
struct PtMed { sT: vec3f, t0: f32, sS: vec3f, t1: f32, g: f32, on: bool }
// The medium around a ray: a subsurface walk (albedo inversion of Chiang, Kutz & Burley 2016), the interior of a solid, or the fog box
fn ptMedium(walk: u32, wA: u32, wM: u32, inside: u32, o: vec3f, d: vec3f) -> PtMed { var r: PtMed; r.t1 = 1e30;
  ${F.sss ? 'if (walk != PT_NONE) { let q = unpack4x8unorm(wA).xyz; let A = q * q; r.sT = 1.0 / max(ptMats[wM].i.xyz * (1.9 - A + 3.5 * (A - 0.8) * (A - 0.8)), vec3f(1e-6)); r.sS = r.sT * (1.0 - exp(A * (-5.09406 + A * (2.61188 - A * 4.31805)))) / 0.998887; r.on = true; return r; }' : ''}
  ${F.media ? 'if (inside != 0u) { r.sS = ptMats[inside - 1u].h.xyz; r.sT = ptMats[inside - 1u].g.xyz + r.sS; r.g = ptMats[inside - 1u].g.w; r.on = ptMax3(r.sS) > 0.0; } else if (ptu.fogOn > 0.0) { r.sS = ptu.fogS; r.sT = ptu.fogA + r.sS; r.g = ptu.fogG; let q = ptFogSeg(o, d, 1e30); if (q.y > q.x) { r.t0 = q.x; r.t1 = q.y; r.on = ptMax3(r.sT) > 0.0; } }' : ''} return r; }
fn ptHG(c: f32, g: f32) -> f32 { let k = 1.0 + g * g - 2.0 * g * c; return 0.0795774715 * (1.0 - g * g) / max(k * sqrt(max(k, 1e-6)), 1e-6); }
fn ptHGSample(d: vec3f, g: f32, u: vec2f) -> vec3f { var c = 1.0 - 2.0 * u.x; if (abs(g) > 1e-3) { let s = (1.0 - g * g) / (1.0 - g + 2.0 * g * u.x); c = (1.0 + g * g - s * s) / (2.0 * g); } let s = sqrt(max(0.0, 1.0 - c * c)); let a = 6.2831853 * u.y; return onb(d) * vec3f(s * cos(a), s * sin(a), c); }
fn ptLens(u: vec2f) -> vec2f { if (ptu.blades < 3.0) { return diskSample(u); } let k = u.x * ptu.blades; let i = floor(k); let a0 = 6.2831853 * i / ptu.blades + 0.3; let a1 = a0 + 6.2831853 / ptu.blades; var b = vec2f(sqrt(u.y), fract(k)); return b.x * mix(vec2f(cos(a0), sin(a0)), vec2f(cos(a1), sin(a1)), b.y); }

@compute @workgroup_size(${F.wg}, ${F.wg}) fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let px = gid.xy + vec2u(ptu.tileX, ptu.tileY); if (px.x >= ptu.width || px.y >= ptu.height) { return; } ptLane = lid;
  let pseed = pcg(px.x + pcg(px.y + pcg(ptu.seed)));
  let ai = (px.y * ptu.width + px.x) * 4u; var n = 0u; var alive = false;
  var o = vec3f(0.0); var d = vec3f(0.0); var tp = vec3f(1.0); var L = vec3f(0.0); var nd = 0u; var spec = 0u; var list = 0u; var lam = 0.0; var prevPdf = -1.0; var prevP = vec3f(0.0); var ghost = false; var aov = false;
  var walk = PT_NONE; var wA = 0u; var wM = 0u; var wN = 0u;
  var shadow = false; var shC = vec3f(0.0); var shD = vec3f(0.0); var shO = vec3f(0.0); var shT = 0.0; var shOpen = false; var shClamp = false;
  // Every iteration traces exactly one ray, either the path segment or a pending shadow ray, through a single inlined traversal.
  for (var it = 0u; it < ptu.maxIter; it++) {
    if (!alive && !shadow) {
      if (n > 0u) { let y = luma(L); if (y < 1e18 && y > -1e18) { ptAccum[ai] += vec4f(L, 1.0); ptAccum[ai + 3u].x += y * y; } else { ptAccum[ai].w += 1.0; } }
      if (n >= ptu.spp) { break; }
      ptBegin(pseed, ptu.base + n); n++; alive = true;
      let uf = ptRand2(); let rr = sqrt(-2.0 * log(1.0 - uf.x * 0.98)) * ptu.filterWidth; let uv = (vec2f(px) + 0.5 + rr * vec2f(cos(6.2831853 * uf.y), sin(6.2831853 * uf.y))) / vec2f(f32(ptu.width), f32(ptu.height));
      let ndc = (uv * 2.0 - 1.0) * vec2f(1.0, -1.0); let dir = view.fwd + view.right * (ndc.x * view.aspect * view.tanHalfFov) + view.up * (ndc.y * view.tanHalfFov); let ul = ptLens(ptRand2()) * view.aperture;
      o = view.eye + view.right * ul.x + view.up * ul.y; d = normalize(view.eye + dir * view.focus - o);
      tp = vec3f(1.0); L = vec3f(0.0); nd = 0u; spec = 0u; list = ptu.cameraList; lam = 0.0; prevPdf = -1.0; ghost = false; aov = false; walk = PT_NONE; wN = 0u; 
    }
    // ---- distance sampling in whatever medium surrounds the ray (only the sampled distance stays live across the traversal)
    let inside = ptTop(list); var tS = 1e30;
    ${MED ? 'if (!shadow) { let md = ptMedium(walk, wA, wM, inside, o, d); if (md.on) { let a = abs(tp); let u = ptRand2(); let x = u.x * (a.x + a.y + a.z); tS = md.t0 - log(1.0 - u.y) / max(select(select(md.sT.z, md.sT.y, x < a.x + a.y), md.sT.x, x < a.x), 1e-9); } }' : ''}
    ${F.tshadow ? 'ptShadowT = vec3f(1.0); ptShadowOD = vec3f(0.0);' : ''}
    var hit = ptTrace(select(o, shO, shadow), select(d, shD, shadow), select(tS, shT * 0.9995, shadow), select(select(0u, PT_CAMERA, nd + spec == 0u), PT_ANY, shadow), select(walk, PT_NONE, shadow));
    if (shadow) { shadow = false;
      if (hit.obj == PT_NONE) {
        ${F.tshadow ? 'shC *= ptShadowT * exp(-max(ptShadowOD, vec3f(0.0)));' : ''} ${F.media ? 'if (ptu.fogOn > 0.0 && shOpen) { let q = ptFogSeg(shO, shD, shT); shC *= exp(-(ptu.fogA + ptu.fogS) * max(q.y - q.x, 0.0)); }' : ''}
        if (shClamp) { shC *= min(1.0, ptu.clampI / max(ptMax3(abs(shC)), 1e-9)); } L += shC; }
      continue; }
    var vk = 0u; // next-event vertex: 1 opaque, 2 glass, 3 phase function, 4 diffuse exit of a random walk
${MED ? /* wgsl */`    let md = ptMedium(walk, wA, wM, inside, o, d);
    if (md.on) {
      let a = abs(tp); let pc = a / max(a.x + a.y + a.z, 1e-20); let end = min(select(hit.t, 1e30, hit.obj == PT_NONE), md.t1);
      if (tS < end) { let e = exp(-md.sT * (tS - md.t0)); tp *= md.sS * e / max(dot(pc, md.sT * e), 1e-20); o = o + d * tS; let u = ptRand2();
        // inside a solid there is no next-event estimation (its boundary would block it): scatter until the path leaves, bounded by roulette
        if (walk != PT_NONE || inside != 0u) { if (walk != PT_NONE) { d = sphereDir(u); } else { d = ptHGSample(d, md.g, u); prevPdf = -1.0; } wN++; let q = min(ptMax3(abs(tp)), 1.0); if (wN > ptu.sssSteps || ptRand2().x >= q) { alive = false; } else { tp /= q; } continue; }
        if (nd >= ptu.bounces) { alive = false; continue; } vk = 3u; nd++;
      } else if (end < 1e29 && end > md.t0) { let e = exp(-md.sT * (end - md.t0)); tp *= e / max(dot(pc, e), 1e-20); }
    }
    let inMed = md.on; let g = md.g;` : '    const inMed = false; const g = 0.0;'}
    if (walk != PT_NONE && hit.obj == PT_NONE) { alive = false; continue; } // leaked through a crack
    if (inside != 0u && vk == 0u && hit.obj != PT_NONE) { tp *= exp(-ptMats[inside - 1u].g.xyz * hit.t * select(1.0, 0.0, inMed)); }

    // ---- escaped: environment
    if (vk == 0u && hit.obj == PT_NONE) {
      var e: vec3f; if (nd + spec == 0u && ptu.background.w > 0.5) { e = ptu.background.xyz; } else { e = ptEnvLe(d); }
      if (prevPdf > 0.0) { let q = ptEnvPdf(d) * ptu.envWeight / max(ptLightTotal(prevP), 1e-20); e *= prevPdf * prevPdf / (prevPdf * prevPdf + q * q); }
      if (!ghost) { var c = tp * e; if (nd > 0u) { c *= min(1.0, ptu.clampI / max(ptMax3(abs(c)), 1e-9)); } L += c; }
      if (!aov) { ptAccum[ai + 1u] += vec4f(tp, 0.0); if (nd + spec == 0u) { ptAccum[ai + 2u].w += 1e4; } } alive = false; continue;
    }

    // ---- surface
    var pt: PtPoint; var mi = 0u; var s: PtSurface; var Lb: PtLobes; var fr: mat3x3f; var wo = vec3f(0.0); var ni = 1.0; var nt = 1.0; var thin = false; var ga = 0.0; var after = list; var ns = vec3f(0.0); var P = o; var ts = false; var lamW = vec3f(1.0); let lam0 = lam;
    if (vk == 0u) {
      pt = ptPoint(hit, o, d); P = pt.p; let first = nd + spec == 0u;
      if (first && !aov) { ptAccum[ai + 2u] += vec4f(select(-pt.ns, pt.ns, pt.front), pt.t); ptAccum[ai + 3u].y = f32(pt.obj + 1u); ptAccum[ai + 1u].w += 1.0; }
      ${F.sss ? 'if (walk != PT_NONE) { walk = PT_NONE; ns = select(pt.ns, -pt.ns, pt.front); pt.n = select(pt.n, -pt.n, pt.front); vk = 4u; }' : ''}
      if (vk == 0u && pt.light != 0u) { // area light
        let l = ptLightGet(pt.light - 1u); var e = ptLightLe(l, pt.op.xz, -dot(d, l.n.xyz)); if (prevPdf > 0.0) { let q = ptLightPdfGeom(l, prevP, d, pt.t) * ptLightWeight(l, prevP) / max(ptLightTotal(prevP), 1e-20); e *= prevPdf * prevPdf / (prevPdf * prevPdf + q * q); }
        if (!ghost) { var c = tp * e; if (nd > 0u) { c *= min(1.0, ptu.clampI / max(ptMax3(abs(c)), 1e-9)); } L += c; } if (!aov) { ptAccum[ai + 1u] += vec4f(tp, 0.0); } alive = false; continue; }
      if (vk == 0u) {
        mi = pt.mat; let fl = bitcast<u32>(ptMats[mi].b.w); thin = (fl & PT_THIN) != 0u; ts = (fl & PT_TSHADOW) != 0u; let glass = bitcast<u32>(ptMats[mi].a.w) == 1u;
        if (glass && !thin) { let id = pt.mat + 1u; after = select(ptPull(list, id), ptPush(list, id), pt.front); let b = ptTop(after); if (b == inside) { list = after; o = ptOffset(pt.p, select(pt.n, -pt.n, pt.front)); spec++; if (spec > ptu.specBounces + 8u) { alive = false; } continue; }
          ${F.disperse ? 'if (lam <= 0.0 && ((inside != 0u && ptMats[max(inside, 1u) - 1u].f.y != 0.0) || (b != 0u && ptMats[max(b, 1u) - 1u].f.y != 0.0))) { let e = ptWave(ptRand2().x); lam = e.x; lamW = e.yzw; }' : ''}
          ni = ptIor(inside, lam); nt = ptIor(b, lam); }
        s.albedo = ptMats[mi].a.xyz; s.roughness = ptMats[mi].c.w; s.metal = ptMats[mi].f.w; s.emission = ptMats[mi].b.xyz; s.coat = ptMats[mi].e.x; s.coatRoughness = ptMats[mi].e.y; s.anisotropy = ptMats[mi].d.w; s.film = ptMats[mi].e.w; s.translucency = ptMats[mi].j.x; s.subsurface = ptMats[mi].i.w;
        s.normal = select(-pt.ns, pt.ns, pt.front); s.tangent = pt.tangent;
        ${F.hook ? 'if ((fl & PT_HOOK) != 0u) { ptMaterial(&s, pt); }' : ''}
        if (nd > 0u) { s.roughness = max(s.roughness, ptu.regularize); s.coatRoughness = max(s.coatRoughness, ptu.regularize); }
        if (ptMax3(s.emission) > 0.0) { var c = tp * s.emission; if (nd > 0u) { c *= min(1.0, ptu.clampI / max(ptMax3(c), 1e-9)); } L += c; }
        ns = normalize(s.normal); let gn = select(-pt.n, pt.n, pt.front); let v = dot(ns, -d); if (v < 0.01) { ns = normalize(ns - d * (0.012 - v)); if (dot(ns, -d) <= 0.0) { ns = gn; } }
        fr = ptFrame(ns, s.tangent); wo = -d * fr; wo.z = max(wo.z, 1e-4);
        ${F.film ? 'if (s.film > 0.0) { ptSetFilm(mi, s, pt.front, wo.z); }' : ''}
        if (glass) { vk = 2u; ga = s.roughness * s.roughness; if (!aov) { if (ga >= 0.0009) { ptAccum[ai + 1u] += vec4f(tp * s.albedo, 0.0); aov = true; } } }
        else { vk = 1u; Lb = ptLobesOf(mi, s, wo); let mirror = Lb.pm > 0.98 && Lb.ay < 0.004;
          if (!aov && !mirror) { aov = true; ptAccum[ai + 1u] += vec4f(tp * (Lb.ec + (1.0 - Lb.ec) * (select(vec3f(0.0), s.metal * ptMetalF(mi, s, wo.z), s.metal > 0.0) + (1.0 - s.metal) * s.albedo)), 0.0); } }
      }
    }
    // ---- next event estimation: pick the light and evaluate now; the shadow ray is traced by the next iteration
    shC = vec3f(0.0);
    let nee = nd < ptu.bounces && !(ghost && ts) && !(vk == 2u && (ga < 0.0009 || (ts && nd > 0u)));
    if (nee) { let u1 = ptRand2(); let ls = ptLightSample(P, u1.x, ptRand2());
      if (ls.pdf > 0.0 && ptMax3(ls.e) > 0.0) {
        var f = vec4f(0.0); var no = pt.n; let gs = dot(pt.n, ls.wi);
        if (vk == 1u) { let wi = ls.wi * fr; let up = (gs > 0.0) == pt.front; if (up == (wi.z > 0.0)) { f = ptOpaqueEval(mi, s, Lb, wo, wi); } }
        else if (vk == 2u) { let wi = ls.wi * fr; let up = (gs > 0.0) == pt.front; if (up == (wi.z > 0.0)) { f = ptGlassEval(mi, s, ga, wo, wi, ni, nt, thin); f = vec4f(f.xyz * lamW, f.w); } }
        ${F.media ? 'else if (vk == 3u) { let q = ptHG(dot(d, ls.wi), g); f = vec4f(q, q, q, q); }' : ''}
        ${F.sss ? 'else if (vk == 4u) { let c = max(dot(ns, ls.wi), 0.0) * 0.31830989; if (gs > 0.0) { f = vec4f(c, c, c, c); } }' : ''}
        if (f.w > 0.0) { var c = tp * f.xyz * ls.e * (ls.pdf / (ls.pdf * ls.pdf + f.w * f.w));
          if (ptMax3(abs(c)) > 1e-6) { shC = c; shD = ls.wi; shT = ls.dist; shO = P; shOpen = list == 0u; shClamp = nd > 0u; if (vk != 3u) { shO = ptOffset(select(P, pt.shadowP, (vk == 1u && pt.front && gs > 0.0) || vk == 4u), select(-pt.n, pt.n, gs > 0.0)); } } } } }
    // ---- continue the path
    prevP = P; let ur = ptRand2(); let us = ptRand2();
    if (vk == 3u) { let di = d; d = ptHGSample(d, g, us); prevPdf = ptHG(dot(di, d), g); ghost = false; }
    else if (vk == 4u) { d = cosineDir(ns, us); prevPdf = max(dot(d, ns), 1e-6) * 0.31830989; if (dot(d, pt.n) <= 0.0) { d = d - 2.0 * dot(d, pt.n) * pt.n; } o = ptOffset(P, pt.n); ghost = false; nd++; }
    else {
      var b: PtBounce; if (vk == 2u) { b = ptGlassSample(mi, s, ga, wo, ni, nt, thin, ur.x, us); } else { b = ptOpaqueSample(mi, s, Lb, wo, ur.x, us); }
      if (b.pdf <= 0.0) { alive = false; } tp *= b.w;
      ${F.sss ? `if (b.enter == 2u) { // random walk with albedo inversion (Chiang, Kutz & Burley 2016)
        wA = pack4x8unorm(vec4f(sqrt(clamp(s.albedo, vec3f(0.0), vec3f(1.0))), 0.0)); wM = mi; let gn = select(-pt.n, pt.n, pt.front); d = cosineDir(-ns, us); if (dot(d, gn) >= 0.0) { d = d - 2.0 * dot(d, gn) * gn; } o = ptOffset(P, -gn); walk = pt.obj; wN = 0u; } else {` : '{'}
      d = fr * b.wi; let gn = select(-pt.n, pt.n, pt.front); let side = dot(d, gn); let out = b.enter == 0u; if ((side > 0.0) != out) { d = normalize(d - 2.0 * side * gn); } o = ptOffset(P, select(-gn, gn, out));
      if (vk == 2u) { ${F.disperse ? 'if (lam0 <= 0.0 && lam > 0.0) { if (out && pt.front) { lam = 0.0; } else { tp *= lamW; } }' : ''} if (!out && !thin) { list = after; }
        if (ts && !out && (nd > 0u || ghost)) { ghost = true; } else if (out) { ghost = false; } if (b.delta) { prevPdf = -1.0; spec++; if (spec > ptu.specBounces) { alive = false; } } else { prevPdf = b.pdf; nd++; if (ghost) { prevPdf = -1.0; } } }
      else { prevPdf = b.pdf; nd++; ghost = false; }
      }
    }
    if (nd > ptu.bounces) { alive = false; }
    if (alive && walk == PT_NONE && nd + spec / 3u >= ptu.rrStart) { let q = min(ptMax3(abs(tp)), 0.96); if (ptRand2().y >= q) { alive = false; } else { tp /= q; } }
    shadow = ptMax3(abs(shC)) > 0.0;
  }
}
`; };
