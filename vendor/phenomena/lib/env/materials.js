/**
 * lib/env/materials.js — procedural solid materials in pure WGSL (no bindings, no textures).
 * Every material is a function of world position and works on any geometry. Heights are in metres and carry analytic gradients: all noise is
 * evaluated as dual numbers (xyz = d/dp, w = value), so one evaluation gives height *and* normal.
 * Anti-aliasing: `fp` is the pixel footprint in metres. Octaves finer than the footprint fade out, and the slope variance they
 * would have contributed is added to the GGX roughness (Olano & Baker 2010, Toksvig 2005), so surfaces keep their look at a distance instead of shimmering.
 */
import { registerChunk } from '../../core/wgsl/index.js';

export const MATERIALS = ['asphalt', 'concrete', 'darkStone', 'sand', 'brushedMetal', 'rustedSteel', 'wood', 'marble', 'plaster', 'soilMoss'];

export const materialsWGSL = /* wgsl */`
#include <noise>
#include <pbr>
#include <color>
struct Surface { albedo: vec3f, rough: f32, normal: vec3f, metal: f32, tangent: vec3f, aniso: f32, height: f32, ao: f32, f0: f32, fuzz: f32 }
${MATERIALS.map((m, i) => `const MAT_${m.replace(/([A-Z])/g, '_$1').toUpperCase()} = ${i}u;`).join('\n')}
var<private> mtLost: f32;
// ---- dual numbers: vec4f(gradient, value)
fn mtC(v: f32) -> vec4f { return vec4f(0.0, 0.0, 0.0, v); }
fn mtMul(a: vec4f, b: vec4f) -> vec4f { return vec4f(a.xyz * b.w + b.xyz * a.w, a.w * b.w); }
fn mtStep(a: f32, b: f32, x: vec4f) -> vec4f { let t = clamp((x.w - a) / (b - a), 0.0, 1.0); return vec4f(x.xyz * (6.0 * t * (1.0 - t) / (b - a)), t * t * (3.0 - 2.0 * t)); }
fn mtMax(a: vec4f, b: vec4f) -> vec4f { return select(b, a, a.w > b.w); }
fn mtMin(a: vec4f, b: vec4f) -> vec4f { return select(a, b, a.w > b.w); }
fn mtSmax(a: vec4f, b: vec4f, k: f32) -> vec4f { let h = clamp(0.5 + 0.5 * (a.w - b.w) / k, 0.0, 1.0); var r = mix(b, a, h); r.w += k * h * (1.0 - h); return r; }
fn mtAbs(a: vec4f) -> vec4f { return a * select(-1.0, 1.0, a.w >= 0.0); }
fn mtMix(a: vec4f, b: vec4f, t: vec4f) -> vec4f { var r = mix(a, b, t.w); r += vec4f(t.xyz * (b.w - a.w), 0.0); return r; }
// Gradient noise with derivatives, same statistics as gnoised() but compact (one corner loop): keeps pipeline compile times sane.
fn mtGn(p: vec3f) -> vec4f { let i = vec3i(floor(p)); let f = fract(p); let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); let du = 30.0 * f * f * (f * (f - 2.0) + 1.0); var r = vec4f(0.0);
  for (var k = 0; k < 8; k++) { let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1); let h = vec3f(o); let g = normalize(hash33(i + o) * 2.0 - 1.0 + 1e-5); let v = dot(g, f - h); let w = mix(1.0 - u, u, h); let s = (h * 2.0 - 1.0) * du * v; let a = w.x * w.y * w.z; r += vec4f(g * a + vec3f(s.x * w.y * w.z, w.x * s.y * w.z, w.x * w.y * s.z), v * a); } return r * 1.5; }
fn mtG1(p: vec3f) -> f32 { return mtGn(p).w; }
// ---- footprint filtering. f = spatial frequency in cycles per metre
fn mtKeep(f: f32, fp: f32) -> f32 { return 1.0 - smoothstep(0.22, 0.75, f * fp); }
fn mtN(p: vec3f, f: f32, a: f32, fp: f32) -> vec4f { let k = mtKeep(f, fp); if (k <= 0.0) { return vec4f(0.0); } let g = mtGn(p * f); return vec4f(g.xyz * f, g.w) * (a * k); }
// Height octaves: like mtN but books the slope variance that filtering removed.
fn mtH(p: vec3f, f: f32, a: f32, fp: f32) -> vec4f { let k = mtKeep(f, fp); let s = a * f; mtLost += (1.0 - k * k) * s * s * 0.55; if (k <= 0.0) { return vec4f(0.0); } let g = mtGn(p * f); return vec4f(g.xyz * f, g.w) * (a * k); }
fn mtRot(p: vec3f) -> vec3f { return vec3f(0.36 * p.x + 0.48 * p.y - 0.8 * p.z, -0.8 * p.x + 0.6 * p.y, 0.48 * p.x + 0.64 * p.y + 0.6 * p.z); }
fn mtRotT(g: vec3f) -> vec3f { return vec3f(0.36 * g.x - 0.8 * g.y + 0.48 * g.z, 0.48 * g.x + 0.6 * g.y + 0.64 * g.z, -0.8 * g.x + 0.6 * g.z); }
fn mtFbm(p0: vec3f, f0: f32, a0: f32, gain: f32, oct: i32, fp: f32, height: bool) -> vec4f { let p1 = mtRot(p0); let p2 = mtRot(p1); var f = f0; var a = a0; var r = vec4f(0.0); // rotated octaves: axis-aligned slices of gradient noise would show a woven lattice
  for (var i = 0; i < oct; i++) { let odd = (i & 1) == 1; let p = select(p1, p2, odd) + f32(i) * 3.71; var g: vec4f; if (height) { g = mtH(p, f, a, fp); } else { g = mtN(p, f, a, fp); } var d = mtRotT(g.xyz); if (odd) { d = mtRotT(d); } r += vec4f(d, g.w); f *= 2.13; a *= gain; } return r; }
fn mtF(p: vec3f, f: f32, a: f32, oct: i32, fp: f32) -> f32 { return mtFbm(p, f, a, 0.5, oct, fp, false).w; }
struct MtCell { d: vec4f, edge: f32, id: vec3f, keep: f32 }
// Cellular noise: d = dual distance to the nearest point (cell units, gradient per metre), edge = F2-F1, id = random triple.
fn mtCell(p0: vec3f, f: f32, fp: f32) -> MtCell { var o = MtCell(mtC(0.5), 0.2, vec3f(0.5), mtKeep(f, fp)); if (o.keep <= 0.0) { return o; } let p = p0 * f; let i = vec3i(floor(p)); let q = p - floor(p); var a = 9.0; var b = 9.0; var v = vec3f(0.0); var ci = vec3i(0);
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let c = vec3i(x, y, z); let d = q - vec3f(c) - hash33(i + c) * 0.9; let l = dot(d, d); if (l < a) { b = a; a = l; v = d; ci = i + c; } else if (l < b) { b = l; } } } }
  a = sqrt(a); b = sqrt(b); o.d = vec4f(v / max(a, 1e-3) * f, a); o.edge = b - a; o.id = hash33(ci + 57); return o; }
fn mtSat(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
// Two world axes spanning the dominant plane of n (floor: x,z; wall: horizontal, up).
struct MtFrame { u: vec3f, v: vec3f, wall: f32 }
fn mtFrame(n: vec3f) -> MtFrame { let a = abs(n); if (a.y >= max(a.x, a.z)) { return MtFrame(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), 0.0); } if (a.x > a.z) { return MtFrame(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), 1.0); } return MtFrame(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), 1.0); }
fn mtDone(n: vec3f, h: vec4f, albedo: vec3f, rough: f32, metal: f32, ao: f32) -> Surface { let g = h.xyz - n * dot(h.xyz, n); let a = rough * rough; let r = pow(min(a * a + 2.0 * min(mtLost, 0.18), 1.0), 0.25); return Surface(max(albedo, vec3f(0.0)), clamp(r, 0.03, 1.0), normalize(n - g), metal, normalize(cross(n, vec3f(n.y, n.z, n.x) + 1e-4)), 0.0, h.w, mtSat(ao), 0.04, 0.0); }

// ---- asphalt. wet: 0 dry, 0.5 damp film, 1 standing puddles
fn matAsphalt(p: vec3f, n: vec3f, fp: f32, wet: f32) -> Surface {
  mtLost = 0.0; let warp = 0.0016 * vec3f(mtG1(p * 210.0), mtG1(p * 210.0 + 7.0), mtG1(p * 210.0 + 13.0)) * mtKeep(210.0, fp); let big = mtCell(p + warp, 78.0, fp); let sml = mtCell(p * 1.03 + 3.1, 190.0, fp);
  let macro_ = mtFbm(p, 0.8, 0.0105, 0.5, 4, fp, true); let wear = mtSat(0.5 + mtF(p + 9.0, 0.8, 0.9, 4, fp)); let dk = mix(0.75, 1.0, big.id.y); let bs = mtStep(0.72, 0.12, big.d) * big.keep; let ss = mtStep(0.66, 0.15, sml.d) * sml.keep; mtLost += (1.0 - big.keep) * 0.05 + (1.0 - sml.keep) * 0.03;
  let stones = mtSmax(bs * (0.0026 * (0.55 + 0.45 * big.id.x)), ss * 0.0014, 0.0004); let grit = mtFbm(p, 700.0, 0.00016, 0.6, 3, fp, true); let ck = mtAbs(mtFbm(p + 21.0, 0.9, 1.0, 0.55, 6, fp, false)); let crack = mtStep(0.010, 0.0022, ck) * mtSat(mtF(p + 40.0, 0.35, 2.2, 2, fp) + 0.15); var h = macro_ + stones + grit - crack * 0.004;
  let seen = max(smoothstep(0.15, 0.75, bs.w) * step(0.22, big.id.z), 0.7 * smoothstep(0.3, 0.8, ss.w) * step(0.45, sml.id.z)) * mix(0.35, 1.0, wear); let tone = mix(vec3f(0.075, 0.073, 0.070), vec3f(0.215, 0.205, 0.19), big.id.x * big.id.x) * mix(vec3f(1.0), vec3f(1.12, 0.98, 0.86), big.id.z);
  var al = mix(vec3f(0.017, 0.017, 0.018) * (0.8 + 0.5 * wear), tone * dk, mix(0.42, seen, big.keep)); al *= 1.0 + 0.25 * mtF(p, 5.0, 1.0, 3, fp); al *= 1.0 - 0.75 * crack.w; var ro = mix(0.78, 0.92, 1.0 - seen); var ao = mix(1.0, 0.45 + 0.55 * mtSat(stones.w / 0.0022), max(big.keep, sml.keep)) * (1.0 - 0.6 * crack.w); var f0 = 0.04;
  if (wet > 0.0) { let up = smoothstep(0.75, 0.95, n.y); let lvl = mix(-0.012, 0.0052, wet) ; let depth = lvl - h.w; let damp = mtSat(wet * 1.7 + 0.25 * mtF(p + 3.0, 0.9, 1.2, 3, fp)); al *= mix(1.0, 0.42, damp); ro = mix(ro, 0.30, damp * 0.9); let film = smoothstep(-0.0012, 0.0004, depth) * up; mtLost *= mix(1.0, 0.6, damp);
    let wv = mtFbm(p + 5.0, 3.0, 0.00003, 0.5, 2, fp, false); let men = vec4f(h.xyz * (1.0 - film) + wv.xyz * film, mix(h.w, max(h.w, lvl), film)); al *= mix(vec3f(1.0), exp(-vec3f(26.0, 30.0, 40.0) * max(depth, 0.0) * 4.0), film); ro = mix(ro, 0.035, film); mtLost *= 1.0 - film; ao = mix(ao, 1.0, film); f0 = mix(f0, 0.02, film); h = men; }
  var s = mtDone(n, h, al, ro, 0.0, ao); s.f0 = f0; return s; }

// ---- cast concrete. wear: 0 fresh, 1 stained and cracked. Formwork joints follow a 2.4 x 1.2 m panel grid on the dominant plane.
fn matConcrete(p: vec3f, n: vec3f, fp: f32, wear: f32) -> Surface {
  mtLost = 0.0; let fr = mtFrame(n); let uv = vec2f(dot(p, fr.u), dot(p, fr.v)); let cl = mtFbm(p, 0.7, 0.5, 0.55, 6, fp, false).w; let mot = mtF(p + 11.0, 6.0, 0.5, 4, fp); let grain = mtFbm(p, 420.0, 0.00011, 0.62, 3, fp, true); let und = mtFbm(p + 5.0, 2.2, 0.0011, 0.42, 4, fp, true);
  // bug holes: rare, size varies; two scales
  let c1 = mtCell(p + 2.0, 34.0, fp); let r1 = 0.05 + 0.24 * c1.id.y * c1.id.y; let on1 = step(0.80 - 0.1 * cl, c1.id.x) * c1.keep; let h1 = mtStep(r1 + 0.03, r1 * 0.45, c1.d) * on1; let c2 = mtCell(p * 1.07, 110.0, fp); let r2 = 0.10 + 0.20 * c2.id.y; let h2 = mtStep(r2 + 0.05, r2 * 0.4, c2.d) * (step(0.80, c2.id.x) * c2.keep);
  let ck = mtAbs(mtFbm(p + 31.0, 0.75, 1.0, 0.58, 7, fp, false)); let cm = mtSat(mtF(p + 60.0, 0.5, 2.0, 2, fp) - 0.05 + 0.35 * (wear - 0.5)) * wear; let crack = mtStep(0.0075, 0.0012, ck) * cm;
  // formwork seams with a slight lip, tie holes
  let pn = vec2f(2.4, 1.2); let id = floor(uv / pn); let e = (fract(uv / pn) - 0.5) * pn; let du = vec4f(fr.u * -sign(e.x), pn.x * 0.5 - abs(e.x)); let dv = vec4f(fr.v * -sign(e.y), pn.y * 0.5 - abs(e.y)); let seam = mtMax(mtStep(0.0045, 0.0008, du), mtStep(0.0045, 0.0008, dv)) * mtKeep(90.0, fp); let ti = abs(e) - vec2f(0.8, 0.0); let td = max(length(ti), 1e-4); let tie = mtStep(0.0145, 0.0115, vec4f((fr.u * sign(e.x) * ti.x + fr.v * sign(e.y) * ti.y) / td, td)) * mtKeep(40.0, fp); let lip = (hash21(vec2i(id)) - 0.5) * 0.0016;
  var h = und + grain - h1 * (0.0022 * (0.4 + c1.id.y)) - h2 * 0.0007 - crack * 0.0025 - seam * 0.0016 - tie * 0.012 + mtC(lip); let pt = hash21(vec2i(id) + 9) - 0.5;
  var al = vec3f(0.345, 0.335, 0.315) * (1.0 + 0.52 * cl + 0.34 * mot + 0.18 * pt + 0.16 * mtF(p, 260.0, 1.0, 3, fp) + 0.22 * mtF(p + 8.0, 38.0, 1.0, 3, fp)); al = mix(al, al * vec3f(1.16, 1.10, 1.0), smoothstep(0.05, 0.5, mtF(p + 77.0, 1.1, 0.9, 5, fp)));
  let drip = mtF(vec3f(uv.x * 5.0, uv.y * 0.35, 3.0) + 0.6 * vec3f(mtF(p, 2.0, 0.5, 2, fp)), 1.0, 1.0, 4, fp); let stain = smoothstep(0.05, 0.6, drip + 0.5 * cl) * wear; al *= mix(1.0, mix(0.72, 0.48, fr.wall), stain); al *= 1.0 - 0.62 * h1.w - 0.35 * h2.w - 0.8 * crack.w - 0.45 * seam.w - 0.82 * tie.w; al *= 1.0 - 0.18 * mtStep(0.05, 0.0, mtMin(du, dv)).w * wear;
  return mtDone(n, h, al, mtSat(0.70 + 0.12 * mot - 0.15 * cl + 0.12 * h1.w), 0.0, 1.0 - 0.6 * h1.w - 0.35 * h2.w - 0.6 * crack.w - 0.4 * seam.w - 0.9 * tie.w); }

// ---- dark cleft stone (slate / basalt). polish: 0 split face, 1 honed and polished
fn matDarkStone(p: vec3f, n: vec3f, fp: f32, polish: f32) -> Surface {
  mtLost = 0.0; let raw = 1.0 - polish; let q = mtFbm(p * vec3f(1.0, 1.0, 1.6), 1.15, 1.0, 0.44, 7, fp, false); let qs = vec4f(q.xyz * vec3f(1.0, 1.0, 1.6), q.w); let lv = qs * 3.4 + mtFbm(p + 4.0, 13.0, 0.16, 0.6, 5, fp, false); let k = floor(lv.w); let fr = vec4f(lv.xyz, lv.w - k); let riser = mtStep(0.80, 1.0, fr); let terr = (mtC(k) + riser + fr * 0.22 * (1.0 - riser.w)) * 0.0085;
  let rg = mtFbm(p + 8.0, 11.0, 0.0030, 0.52, 6, fp, true); let sc = mtFbm(p * vec3f(1.0, 1.0, 0.3) + 8.0, 70.0, 0.00065, 0.6, 4, fp, true); let fine = mtFbm(p, 420.0, 0.00016, 0.62, 3, fp, true); var h = (terr + rg + vec4f(sc.xyz * vec3f(1.0, 1.0, 0.3), sc.w) + fine) * raw + mtH(p, 900.0, 0.0000025, fp); mtLost *= raw * raw;
  let v1 = mtAbs(mtFbm(p + 19.0, 1.4, 1.0, 0.55, 6, fp, false)); let vein = mtSat(smoothstep(0.013, 0.002, v1.w) * smoothstep(0.05, 0.4, mtF(p + 70.0, 0.8, 1.4, 2, fp))); let id = hash31(vec3i(i32(k), 3, 9)); let v = mtSat(0.5 + 0.9 * mtF(p + 2.0, 3.0, 0.8, 7, fp));
  var al = mix(vec3f(0.024, 0.028, 0.034), vec3f(0.072, 0.075, 0.078), v) * (0.72 + 0.5 * id * raw); al = mix(al, vec3f(0.115, 0.066, 0.034), 0.6 * raw * smoothstep(0.18, 0.62, mtF(p + 33.0, 2.3, 0.9, 6, fp) + 0.18 * riser.w)); al *= 1.0 + 0.4 * mtF(p, 330.0, 1.0, 2, fp); let mica = mtCell(p, 620.0, fp); let mc = step(0.93, mica.id.x) * mica.keep; al += 0.05 * mc; al = mix(al, vec3f(0.36, 0.36, 0.345), vein * 0.7);
  let dust = raw * 0.35 * mtSat(0.5 - rg.w / 0.004) * (0.6 + 0.4 * v); al = mix(al, vec3f(0.16, 0.15, 0.135), dust * 0.5); let ro = mix(0.46 + 0.16 * v + 0.2 * dust - 0.15 * mc, 0.10 + 0.04 * mtF(p + 5.0, 30.0, 1.0, 3, fp), polish); let edge = smoothstep(0.80, 0.93, fr.w) * (1.0 - smoothstep(0.93, 1.0, fr.w));
  return mtDone(n, h, al * (1.0 - 0.35 * edge * raw), ro, 0.0, 1.0 - raw * (0.55 * smoothstep(0.55, 0.82, fr.w) * (1.0 - smoothstep(0.82, 1.0, fr.w)) + 0.25 * mtSat(-rg.w / 0.0025))); }

// ---- wind-rippled sand. ripple: 0 flat and grainy, 1 strong ripples. Wind blows along +X on the ground plane.
fn matSand(p: vec3f, n: vec3f, fp: f32, ripple: f32) -> Surface {
  mtLost = 0.0; let dune = mtFbm(p, 0.35, 0.05, 0.4, 3, fp, true); let w1 = mtFbm(p * vec3f(1.0, 1.0, 0.55), 1.7, 0.85, 0.5, 3, fp, false); let w1g = vec4f(w1.xyz * vec3f(1.0, 1.0, 0.55), w1.w); let w2 = mtN(p + 9.0, 7.0, 0.16, fp); let kx = 62.8; let ph = vec4f(kx, 0.0, kx * 0.13, dot(p, vec3f(kx, 0.0, kx * 0.13))) + (w1g + w2) * 6.0;
  let am = mtSat(0.72 + mtF(p + 17.0, 0.9, 1.1, 3, fp)) * ripple; let k = mtKeep(10.0, fp); mtLost += (1.0 - k * k) * 0.03 * am * am; let s1 = sin(ph.w); let c1 = cos(ph.w); let s2 = sin(2.0 * ph.w + 0.95); let c2 = cos(2.0 * ph.w + 0.95); let rp = vec4f(ph.xyz * (c1 + 0.56 * c2), s1 + 0.28 * s2) * (0.0046 * am * k); let grain = mtCell(p, 1050.0, fp); let gh = mtStep(0.75, 0.1, grain.d) * grain.keep; mtLost += (1.0 - grain.keep) * 0.035; let cl = mtFbm(p + 3.0, 60.0, 0.0006, 0.6, 4, fp, true);
  let h = dune + rp + cl * (1.0 - 0.4 * am) + gh * 0.00034; let tr = mtSat(0.5 - 0.5 * (s1 + 0.28 * s2)) * am * k; var al = vec3f(0.470, 0.335, 0.205) * (1.0 + 0.16 * mtF(p + 6.0, 1.3, 1.0, 5, fp)); al = mix(al, al * vec3f(0.60, 0.55, 0.52), smoothstep(0.62, 1.0, tr + 0.25 * mtF(p, 24.0, 1.0, 3, fp)) * 0.65);
  let gc = grain.id; let dark = step(0.90, gc.x); let quartz = step(0.90, gc.y); let gt = mix(vec3f(0.72, 0.66, 0.58), vec3f(1.32, 1.22, 1.08), gc.z); al *= mix(vec3f(1.0), gt * mix(vec3f(1.0), vec3f(0.22, 0.2, 0.2), dark), grain.keep); al = mix(al, vec3f(0.62, 0.58, 0.52), quartz * 0.55 * grain.keep); 
  return mtDone(n, h, al, mix(0.88, mix(0.86, 0.32, quartz), grain.keep), 0.0, (1.0 - 0.35 * tr) * mix(1.0, 0.55 + 0.45 * gh.w, grain.keep)); }

// ---- brushed metal. dir: brushing direction (tangent to the surface), base: metal colour, e.g. vec3f(0.56,0.57,0.58) steel, vec3f(0.91,0.92,0.92) aluminium
fn matBrushedMetal(p: vec3f, n: vec3f, fp: f32, dir: vec3f, base: vec3f) -> Surface {
  mtLost = 0.0; let t = normalize(dir - n * dot(dir, n)); let b = cross(n, t); let u = dot(p, t); let v = dot(p, b); let w = dot(p, n); var h = vec4f(0.0); var f = 900.0; var a = 0.0000135; var tone = 0.0;
  for (var i = 0; i < 4; i++) { let g = mtGn(vec3f(u * f * 0.018 + f32(i) * 7.0, v * f, w * f * 0.2 + f32(i) * 3.0)); let k = mtKeep(f, fp); h += vec4f((t * g.x * 0.018 + b * g.y) * f, g.w) * (a * k); tone += g.w * k * (0.5 - 0.09 * f32(i)); mtLost += (1.0 - k * k) * a * a * f * f * 0.12; f *= 1.9; a *= 0.60; }
  // stray scratches, handling marks, faint waviness of rolled sheet
  let sv = vec3f(u * 1.5 + v * 8.0, v * 60.0 - u * 8.0, 1.0); let sc = mtAbs(mtN(sv, 1.0, 1.0, fp * 90.0)); let scr = smoothstep(0.012, 0.0, sc.w) * smoothstep(0.15, 0.5, mtG1(vec3f(u * 9.0, v * 14.0, 4.0))); let sm = mtSat(0.5 + mtF(p + 3.0, 7.0, 0.9, 5, fp)); let smear = 0.3 * smoothstep(0.20, 1.1, sm); let wav = mtFbm(p, 3.1, 0.00009, 0.4, 2, fp, false); h += wav;
  var s = mtDone(n, h, base * (1.0 + 0.16 * tone + 0.10 * mtG1(vec3f(u * 0.9, v * 190.0, w * 20.0)) * mtKeep(190.0, fp) + 0.05 * mtG1(vec3f(u * 0.4, v * 47.0, 3.0))) * (1.0 - 0.10 * smear) * (1.0 + 0.25 * scr), 0.27 + 0.10 * smear + 0.05 * tone + 0.1 * scr, 1.0, 1.0); s.tangent = t; s.aniso = 0.78; return s; }

// ---- steel with mill scale breaking into rust. rust: 0 clean dark steel, 1 fully corroded
fn matRustedSteel(p: vec3f, n: vec3f, fp: f32, rust: f32) -> Surface {
  mtLost = 0.0; let fr = mtFrame(n); let up = vec3f(0.0, 1.0, 0.0); let q = mtFbm(p, 1.5, 0.70, 0.62, 9, fp, false); let run = mtF(vec3f(dot(p, fr.u) * 9.0, p.y * 0.5, dot(p, n)), 1.0, 0.8, 4, fp) * fr.wall; let lvl = mix(0.72, -0.75, rust); let m = mtStep(lvl - 0.05, lvl + 0.07, q + mtC(0.4 * run)); let deep = mtSat((q.w + 0.4 * run - lvl) * 1.6);
  let bl = mtCell(p + 0.004 * vec3f(mtG1(p * 70.0), mtG1(p * 70.0 + 5.0), mtG1(p * 70.0 + 9.0)), 95.0, fp); let blis = mtStep(0.75, 0.1, bl.d) * (bl.keep * bl.id.x); mtLost += (1.0 - bl.keep) * 0.02; let cr = mtFbm(p + 6.0, 26.0, 0.0017, 0.60, 6, fp, true); let grit = mtFbm(p, 620.0, 0.00013, 0.65, 3, fp, true); let fl = mtFbm(p + 15.0, 5.0, 1.0, 0.55, 5, fp, false); let flake = mtStep(0.10, 0.16, fl) * mtSat(deep * 1.6 - 0.2);
  let lostR = mtLost; mtLost = 0.0; let rh = cr + grit + blis * 0.0011 + mtC(0.0009) - flake * 0.0014; let pit = mtCell(p + 5.0, 130.0, fp); let ph = mtStep(0.34, 0.08, pit.d) * (step(0.72, pit.id.x) * pit.keep); let sh = mtFbm(p + 2.0, 40.0, 0.00012, 0.5, 5, fp, true) - ph * 0.0005; mtLost = mix(mtLost, lostR, m.w); let h = mtMix(sh, rh, m);
  let v = mtSat(0.5 + mtF(p + 25.0, 8.0, 0.9, 6, fp)); let v2 = mtSat(0.5 + mtF(p + 45.0, 85.0, 1.0, 5, fp)); var rc = mix(vec3f(0.070, 0.026, 0.013), vec3f(0.225, 0.078, 0.024), smoothstep(0.2, 0.85, v)); rc = mix(rc, vec3f(0.33, 0.145, 0.048), smoothstep(0.64, 0.98, 0.55 * v2 + 0.6 * v) * (1.0 - 0.6 * deep)); rc = mix(rc, vec3f(0.034, 0.018, 0.014), smoothstep(0.30, 0.85, deep + 0.35 * (0.5 - v2)) * 0.85); rc *= 0.62 + 0.76 * mtSat(0.5 + cr.w / 0.0036); rc = mix(rc, vec3f(0.075, 0.034, 0.021), 0.65 * flake.w); rc *= 0.8 + 0.4 * bl.id.y;
  let sc = mix(vec3f(0.15, 0.155, 0.168), vec3f(0.33, 0.33, 0.335), mtSat(0.5 + mtF(p + 12.0, 4.0, 1.0, 6, fp))) * (1.0 - 0.7 * ph.w); let halo = mtStep(lvl - 0.42, lvl, q + mtC(0.4 * run)).w * (1.0 - m.w); let al = mix(mix(sc, vec3f(0.24, 0.125, 0.06), halo * 0.55), rc, m.w); let metal = (1.0 - m.w) * (1.0 - 0.65 * halo) * (1.0 - 0.8 * ph.w);
  return mtDone(n, h, al, mix(0.36 + 0.13 * v2 + 0.2 * halo, 0.90 - 0.1 * v, m.w), metal, 1.0 - 0.5 * ph.w * (1.0 - m.w) - m.w * (0.35 * mtSat(-cr.w / 0.0012) + 0.2 * (1.0 - blis.w))); }

// ---- wood planks running along X on floors (along the horizontal axis on walls), 14 cm wide. varnish: 0 raw weathered, 1 satin lacquer
fn matWood(p: vec3f, n: vec3f, fp: f32, varnish: f32) -> Surface {
  mtLost = 0.0; let fr = mtFrame(n); let L = 1.9; let W = 0.14; let v0 = dot(p, fr.v) / W; let row = floor(v0); let hr = hash22(vec2i(i32(row), 5)); let u0 = dot(p, fr.u) / L + hr.x * 7.0; let col = floor(u0); let id = hash33(vec3i(i32(row), i32(col), 11)); let e = vec2f((fract(u0) - 0.5) * L, (fract(v0) - 0.5) * W); let du = vec4f(fr.u * -sign(e.x), L * 0.5 - abs(e.x)); let dv = vec4f(fr.v * -sign(e.y), W * 0.5 - abs(e.y)); let ed = mtMin(du, dv);
  // solid growth rings around a pith axis tilted relative to the board; distances in metres
  let x = dot(p, fr.u) + id.x * 40.0; let y = e.y + (id.y - 0.5) * 0.16; let zz = 0.035 + 0.09 * id.z + dot(p, n) + (e.x) * 0.018 * (id.x - 0.5); let ax = fr.u; var wob = mtFbm(vec3f(x * 1.3, y * 4.0, zz * 4.0 + id.z * 30.0), 1.0, 0.017, 0.5, 3, fp, false).w; wob += 0.0016 * mtG1(vec3f(x * 7.0, y * 60.0, id.z * 9.0));
  // knots: rings bend around a few points
  let kc = vec2f((hash21(vec2i(i32(row), i32(col) + 71)) - 0.5) * L * 0.8, (id.x - 0.5) * W * 0.5); let kd = (e - kc) * vec2f(0.55, 1.0); let kr = length(kd); let kn = step(0.62, id.y) * exp(-kr * kr / 0.0005); let r = length(vec2f(y, zz)) + wob + kn * 0.020; let ringF = 210.0; let rk = mtKeep(ringF * 0.8, fp); let ph = r * ringF * (0.8 + 0.5 * id.y); let rr = fract(ph); let ringId = hash11(u32(i32(floor(ph)) + 900)); let late = mix(0.42, smoothstep(0.15, 0.86, rr) * smoothstep(1.0, 0.93, rr) * (0.55 + 0.45 * ringId), rk);
  let fibF = 1400.0; let fib = mtG1(vec3f(x * 26.0, e.y * fibF * 0.8, zz * 300.0 + id.x * 9.0)) * mtKeep(fibF * 0.8, fp); let fib2 = mtG1(vec3f(x * 9.0, e.y * 330.0, id.x * 9.0)) * mtKeep(330.0, fp); let pf = vec3f(x * 42.0, e.y * 1500.0, id.y * 17.0); let pore = smoothstep(0.42, 0.72, mtG1(pf)) * mtKeep(1500.0, fp) * (1.0 - 0.6 * late); let fd = mtGn(vec3f(x * 9.0, dot(p, fr.v) * 330.0, id.x * 9.0)); let k3 = mtKeep(330.0, fp); let raw = 1.0 - varnish; mtLost += (1.0 - k3 * k3) * 0.012 * raw;
  var h = vec4f(fr.v * fd.y * 330.0, fd.w) * (0.000055 * k3 * mix(0.28, 1.0, raw)) + vec4f(0.0, 0.0, 0.0, late * 0.00016 * raw - pore * 0.00012); let cup = vec4f(fr.v * (-2.0 * e.y), -e.y * e.y) * 0.10; h += cup + vec4f(fr.v * (id.z - 0.5) * 0.006 + fr.u * (id.y - 0.5) * 0.002, (id.x - 0.5) * 0.0010); let bev = mtStep(0.0, 0.0034, ed); let gk = mtKeep(140.0, fp); h -= (mtC(1.0) - bev) * (0.0032 * gk); let gap = smoothstep(0.0017, 0.0006, ed.w) * gk + (1.0 - gk) * 0.03;
  let early = mix(vec3f(0.47, 0.265, 0.125), vec3f(0.55, 0.36, 0.20), id.x); let lt = mix(vec3f(0.175, 0.070, 0.026), vec3f(0.25, 0.125, 0.055), id.z); var al = mix(early, lt, late * 0.85); al *= (0.72 + 0.55 * id.y) * (1.0 + 0.14 * fib + 0.20 * fib2 + 0.22 * mtF(vec3f(x * 0.7, p.y + p.z * 3.0, id.x * 5.0), 1.0, 1.0, 3, fp)); al *= 1.0 - 0.5 * pore; al = mix(al, vec3f(0.065, 0.026, 0.012), smoothstep(0.35, 0.95, kn)); let gw = luma(al); al = mix(al, vec3f(0.30, 0.285, 0.26) * (0.45 + 1.7 * gw), raw * 0.72); al *= mix(vec3f(1.0), vec3f(0.86, 0.72, 0.55), varnish * 0.7); al *= 1.0 - 0.93 * gap;
  let wearv = mtSat(0.5 + mtF(p + 8.0, 1.6, 0.9, 5, fp)); return mtDone(n, h, al, mix(0.84, 0.24 + 0.20 * wearv + 0.10 * late + 0.2 * pore, varnish), 0.0, 1.0 - 0.85 * gap); }

// ---- white marble with grey-gold veins. polish: 0 honed, 1 mirror polish
fn matMarble(p: vec3f, n: vec3f, fp: f32, polish: f32) -> Surface {
  mtLost = 0.0; let w = vec3f(mtF(p, 1.1, 0.55, 5, fp), mtF(p + 13.0, 1.1, 0.55, 5, fp), mtF(p + 29.0, 1.1, 0.55, 5, fp)); let q = p * vec3f(1.0, 0.8, 1.0) + w * 0.62; let dir = normalize(vec3f(0.8, 0.35, 0.55)); let sheet = q + dir * dot(q, dir) * 0.7;
  let a = abs(mtF(sheet, 0.95, 1.0, 5, fp)); let b = abs(mtF(sheet + 40.0 + 0.2 * w, 2.3, 1.0, 5, fp)); let c = abs(mtF(q + 80.0, 6.5, 1.0, 4, fp)); let am = mtSat(0.55 + mtF(p + 50.0, 0.9, 1.3, 3, fp)); let aw = max(0.006, fp * 1.0); let v1 = (smoothstep(0.030 + aw, 0.0, a) * 0.75 + 0.55 * exp(-a * 13.0)) * am; let v2 = (smoothstep(0.018 + 2.0 * aw, 0.0, b) * 0.55 + 0.22 * exp(-b * 14.0)) * mtSat(0.2 + 1.2 * am * am); let v3 = smoothstep(0.02 + 5.0 * aw, 0.0, c) * 0.20 * am; let cloud = mtF(p + 90.0, 1.7, 0.9, 6, fp);
  var al = mix(vec3f(0.80, 0.79, 0.77), vec3f(0.62, 0.63, 0.645), mtSat(0.35 + 0.9 * cloud)); al = mix(al, vec3f(0.215, 0.225, 0.245), mtSat(v1)); al = mix(al, vec3f(0.34, 0.33, 0.33), mtSat(v2)); al = mix(al, vec3f(0.42, 0.355, 0.27), mtSat(v3 + 0.30 * v1 * smoothstep(0.1, 0.5, cloud))); let cr = mtCell(p, 700.0, fp); al *= mix(1.0, 0.955 + 0.09 * cr.id.x, cr.keep);
  let und = mtFbm(p, 2.0, 0.00006, 0.4, 2, fp, false); let gr = mtFbm(p, 500.0, 0.00006, 0.6, 3, fp, true) * (1.0 - polish); mtLost *= 1.0 - polish; let et = mtSat(v1 + 0.6 * v2); return mtDone(n, und + gr - mtC(0.00005 * et), al, mix(0.46, 0.075 + 0.09 * et + 0.03 * cr.id.y * cr.keep, polish), 0.0, 1.0); }

// ---- trowelled lime plaster. age: 0 fresh, 1 stained, cracked, with coats flaking off
fn matPlaster(p: vec3f, n: vec3f, fp: f32, age: f32) -> Surface {
  mtLost = 0.0; let tw = p + 0.05 * vec3f(mtG1(p * 3.0), mtG1(p * 3.0 + 4.0), mtG1(p * 3.0 + 8.0)); let s1 = mtFbm(tw * vec3f(1.0, 1.7, 1.0), 3.4, 0.0030, 0.5, 5, fp, true); let rd = mtFbm(tw + 12.0, 5.5, 1.0, 0.5, 4, fp, false); let rk = mtFbm(tw + 24.0, 4.0, 1.0, 0.45, 3, fp, false); let ridge = mtMul(mtStep(0.20, 0.0, mtAbs(rd)), mtStep(0.0, 0.5, rk)); let gr = mtFbm(p, 330.0, 0.00013, 0.62, 4, fp, true);
  let ck = mtAbs(mtFbm(p + 44.0, 1.25, 1.0, 0.58, 7, fp, false)); let crack = mtStep(0.0065, 0.0010, ck) * (age * mtSat(mtF(p + 66.0, 0.8, 1.8, 2, fp) + 0.35)); let pq = mtFbm(p + 91.0, 1.05, 0.95, 0.56, 7, fp, false); let lim = mix(1.6, 0.24, age); let peel = mtStep(lim, lim + 0.022, pq); let lift = mtStep(lim - 0.10, lim, pq).w * (1.0 - peel.w); let under = mtFbm(p + 7.0, 55.0, 0.0011, 0.6, 5, fp, true);
  let top = s1 + ridge * 0.0009 + gr - crack * 0.0016 + mtC(0.0036 + 0.0006 * lift); let h = mtMix(top, under, peel); let cl = mtF(p + 3.0, 0.9, 0.8, 6, fp); let fr = mtFrame(n); let drip = mtF(vec3f(dot(p, fr.u) * 6.0, p.y * 0.45, 2.0), 1.0, 0.9, 4, fp) * fr.wall; var al = vec3f(0.66, 0.605, 0.515) * (1.0 + 0.10 * cl + 0.06 * mtF(p, 9.0, 1.0, 4, fp) + 14.0 * s1.w); al = mix(al, al * vec3f(0.66, 0.55, 0.42), age * smoothstep(0.02, 0.75, 0.6 * cl + drip)); al *= 1.0 - 0.75 * crack.w; al = mix(al, al * 1.10, lift * age);
  let us = vec3f(0.33, 0.285, 0.235) * (1.0 + 0.45 * mtF(p + 5.0, 18.0, 1.0, 5, fp)); al = mix(al, us, peel.w); let shadow = mtStep(lim, lim + 0.07, pq).w; return mtDone(n, h, al, mix(0.74 - 6.0 * abs(s1.w), 0.93, peel.w), 0.0, (1.0 - 0.6 * crack.w) * (1.0 - 0.45 * peel.w * (1.0 - shadow)) * (1.0 - 0.15 * peel.w)); }

// ---- forest soil with moss cushions, pebbles and litter. moss: 0 bare earth, 1 mostly covered
fn matSoilMoss(p: vec3f, n: vec3f, fp: f32, moss: f32) -> Surface {
  mtLost = 0.0; let mac = mtFbm(p, 1.7, 0.026, 0.46, 4, fp, true); let cl = mtCell(p + 0.012 * vec3f(mtG1(p * 28.0), mtG1(p * 28.0 + 3.0), mtG1(p * 28.0 + 6.0)), 46.0, fp); let clod = mtStep(0.85, 0.1, cl.d) * (cl.keep * (0.25 + 0.75 * cl.id.x)); mtLost += (1.0 - cl.keep) * 0.05; let cr = mtFbm(p + 4.0, 120.0, 0.0011, 0.6, 5, fp, true);
  let pb = mtCell(p * vec3f(1.0, 1.35, 1.0) + 9.0 + 0.011 * vec3f(mtG1(p * 31.0 + 1.0), 0.0, mtG1(p * 31.0 + 15.0)), 27.0, fp); let pr = 0.16 + 0.30 * pb.id.y; let on = step(0.66, pb.id.x) * pb.keep; let ps = mtStep(pr + 0.10, 0.0, pb.d) * on; var soil = mac + clod * 0.0060 + cr; let pebble = mac + ps * (0.0065 + 0.014 * pr) - mtC(0.0015) + mtFbm(p, 300.0, 0.0001, 0.5, 2, fp, true); let isP = on * smoothstep(-0.0002, 0.0005, pebble.w - soil.w); soil = select(soil, pebble, isP > 0.5);
  let mq = mtFbm(p + 51.0, 2.1, 0.8, 0.55, 5, fp, false) + mac * 9.0; let ml = mix(0.95, -0.55, moss); let mm = mtStep(ml, ml + 0.26, mq); let cu = mtCell(p + 0.008 * vec3f(mtG1(p * 40.0 + 2.0), 0.0, mtG1(p * 40.0 + 11.0)), 24.0, fp); let cush = mtStep(0.95, 0.0, cu.d) * (cu.keep * (0.5 + 0.5 * cu.id.x)); let t1 = mtCell((p + 0.0022 * vec3f(mtG1(p * 150.0), 0.0, mtG1(p * 150.0 + 6.0)) * mtKeep(150.0, fp)) * vec3f(1.0, 0.55, 1.0), 480.0, fp); let tuft = mtStep(0.70, 0.05, t1.d) * t1.keep; let t2 = mtFbm(p * vec3f(1.0, 0.6, 1.0) + 2.0, 700.0, 0.0006, 0.6, 2, fp, true); mtLost += (1.0 - t1.keep) * 0.12 * mm.w;
  let mh = mac + mtMul(cush * 0.010 + mtFbm(p + 31.0, 17.0, 0.0058, 0.55, 4, fp, true) + tuft * 0.0026 + t2 + mtC(0.005), mm); let covered = smoothstep(0.25, 0.7, mm.w + 0.3 * (tuft.w - 0.5)); let h = mtMix(soil, mh, mtC(covered)); let v = mtSat(0.5 + mtF(p + 14.0, 4.0, 0.9, 6, fp)); var sc = mix(vec3f(0.026, 0.0175, 0.0115), vec3f(0.092, 0.063, 0.042), v) * (0.6 + 0.7 * cl.id.y) * (1.0 + 0.5 * mtF(p, 420.0, 1.0, 2, fp)); sc = mix(sc, mix(mix(vec3f(0.060, 0.056, 0.050), vec3f(0.20, 0.18, 0.155), pb.id.z * pb.id.z) * (0.85 + 0.5 * mtF(p, 160.0, 1.0, 4, fp)), sc, 0.55 * smoothstep(0.75, 0.25, ps.w) + 0.15), isP);
  let mv = mtSat(0.5 + mtF(p + 71.0, 6.0, 0.8, 5, fp)); let tip = mix(0.5, tuft.w, t1.keep); var mc = mix(vec3f(0.012, 0.019, 0.005), vec3f(0.078, 0.082, 0.028), mtSat(tip * 0.8 + 0.25 * cush.w + 0.5 * (mv - 0.5))); mc = mix(mc, mc * vec3f(1.75, 1.12, 0.85), smoothstep(0.5, 0.95, mv) * 0.8); mc *= 0.7 + 0.6 * t1.id.x * t1.keep + 0.3 * (1.0 - t1.keep); let cav = mix(1.0, 0.35 + 0.65 * mtSat(clod.w + 0.4), cl.keep);
  var s = mtDone(n, h, mix(sc, mc, covered), mix(mix(0.94, 0.62, isP), 0.96, covered), 0.0, mix(cav * mix(1.0, 0.8, isP), mix(1.0, 0.30 + 0.70 * tip, t1.keep) * (0.55 + 0.45 * cush.w), covered)); s.fuzz = 0.55 * covered; return s; }

// Generic entry: every material with one 0..1 knob k (wet, wear, polish, ripple, -, rust, varnish, polish, age, moss).
fn matEval(id: u32, p: vec3f, n: vec3f, fp: f32, k: f32) -> Surface { switch id { case 0u: { return matAsphalt(p, n, fp, k); } case 1u: { return matConcrete(p, n, fp, k); } case 2u: { return matDarkStone(p, n, fp, k); } case 3u: { return matSand(p, n, fp, k); } case 4u: { return matBrushedMetal(p, n, fp, vec3f(1.0, 0.0, 0.02), mix(vec3f(0.56, 0.57, 0.58), vec3f(0.91, 0.92, 0.92), k)); } case 5u: { return matRustedSteel(p, n, fp, k); } case 6u: { return matWood(p, n, fp, k); } case 7u: { return matMarble(p, n, fp, k); } case 8u: { return matPlaster(p, n, fp, k); } default: { return matSoilMoss(p, n, fp, k); } } }
// Pixel footprint in metres for a primary ray hit at distance t. pixelAngle = 2*tanHalfFov/resolution.y
fn matFootprint(t: f32, pixelAngle: f32, nDotV: f32) -> f32 { return t * pixelAngle / sqrt(clamp(nDotV, 0.06, 1.0)); }
// Materials on moving objects: evaluate at the object-space position and normal, then rotate the result to world space (r = rotation, object to world).
fn matRotate(s: Surface, r: mat3x3f) -> Surface { var o = s; o.normal = normalize(r * s.normal); o.tangent = normalize(r * s.tangent); return o; }
fn matF0(s: Surface) -> vec3f { return mix(vec3f(s.f0), s.albedo, s.metal); }
// Reflected radiance for unit irradiance arriving from l (includes n.l). Anisotropic GGX (Burley 2012) + Lambert + fuzz (Estevez & Kulla 2017 style).
fn surfaceDirect(s: Surface, v: vec3f, l: vec3f) -> vec3f {
  let n = s.normal; let nl = dot(n, l); if (nl <= 0.0) { return vec3f(0.0); } let nv = max(dot(n, v), 1e-3); let h = normalize(v + l); let nh = max(dot(n, h), 0.0); let a = max(s.rough * s.rough, 0.002); let t = normalize(s.tangent - n * dot(s.tangent, n)); let b = cross(n, t); let asp = sqrt(1.0 - 0.9 * s.aniso); let ax = max(a * asp, 0.002); let ay = max(a / asp, 0.002);
  let th = dot(t, h) / ax; let bh = dot(b, h) / ay; let q = th * th + bh * bh + nh * nh; let D = 1.0 / (PI * ax * ay * q * q); let F = fresnelSchlick(max(dot(v, h), 0.0), matF0(s)); let gv = nl * length(vec3f(ax * dot(t, v), ay * dot(b, v), nv)); let gl = nv * length(vec3f(ax * dot(t, l), ay * dot(b, l), nl)); let V = 0.5 / max(gv + gl, 1e-5);
  let fz = s.fuzz * pow(1.0 - nv, 2.0) * 0.8; return (F * D * V + (1.0 - F) * (1.0 - s.metal) * s.albedo / PI * (1.0 + fz * 2.0)) * nl; }
`;
registerChunk('materials', materialsWGSL);

/** Ambient lighting of a Surface by an EnvMap: needs both <env> and <materials>. */
export const surfaceEnvWGSL = /* wgsl */`
#include <env>
#include <materials>
// Environment-lit radiance. v points to the viewer. Anisotropy bends the reflection vector and takes several taps along the brushing cross-direction.
fn surfaceEnv(s: Surface, v: vec3f) -> vec3f {
  let n = s.normal; let nv = clamp(dot(n, v), 0.0, 1.0); let f0 = matF0(s); let F = envBRDF(f0, s.rough, nv); let dif = envDiffuse(n) * s.albedo * (1.0 - s.metal) * (1.0 - F) * s.ao * (1.0 + 1.6 * s.fuzz * pow(1.0 - nv, 2.0)); let occ = envSpecOcc(nv, s.ao, s.rough);
  if (s.aniso <= 0.01) { return dif + envSpecular(n, v, f0, s.rough) * occ; }
  let t = normalize(s.tangent - n * dot(s.tangent, n)); let b = cross(n, t); let a = s.rough * s.rough; let asp = sqrt(1.0 - 0.9 * s.aniso); let ay = a / asp; var L = vec3f(0.0); var w = 0.0; let r0 = s.rough * sqrt(asp); for (var i = -4; i <= 4; i++) { let x = f32(i) * 0.5; let g = 1.0 / pow(1.0 + x * x, 2.0) * (1.0 + abs(x)); let m = normalize(n + b * (x * ay)); let r = reflect(-v, m); L += envSample(r, envLod(max(r0, sqrt(ay * 0.35)))) * g * smoothstep(-0.1, 0.1, dot(r, n)); w += g; }
  return dif + L / w * F * occ; }
`;
registerChunk('surface', surfaceEnvWGSL);
