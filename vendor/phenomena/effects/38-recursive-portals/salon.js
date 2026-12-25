/**
 * salon.js: a baroque salon as a signed distance field with footprint-filtered procedural materials. Origin on the floor in the middle of the room,
 * tall windows in the -x wall. Metres. Needs `P` with SALON_FIELDS and the portals chunk (the carved frames follow the portals).
 * map(p) = vec2(distance, material). surface(...) = material parameters.
 */
export const SALON_FIELDS = { chair: 'vec4f' };
export const ROOM = { w: 4.1, h: 6.4, d: 6.15, bay: 2.05, glass: -4.55, window: { half: 0.74, lo: 0.3, hi: 5.0, z: [-4.1, 0, 4.1] } };
export const salon = /* wgsl */`
#include <noise>
#include <sampling>
#include <sdf>
const RW = 4.1; const RH = 6.4; const RD = 6.15; const BAY = 2.05; const GLASS = -4.55; const WHALF = 0.74; const WLO = 0.3; const WHI = 5.0;
const M_FLOOR = 0.0; const M_PLASTER = 1.0; const M_WALNUT = 2.0; const M_DAMASK = 3.0; const M_GOLD = 4.0; const M_GLASS = 5.0; const M_DRAPE = 6.0; const M_SEAT = 7.0; const M_PAINT = 8.0; const M_LACQUER = 9.0; const M_BACKING = 10.0;
fn bump(x: f32, c: f32, w: f32) -> f32 { let t = clamp(1.0 - abs(x - c) / w, 0.0, 1.0); return sqrt(t * (2.0 - t)); }
fn ramp(a: f32, b: f32, x: f32) -> f32 { return clamp((x - a) / (b - a), 0.0, 1.0); }
// Joinery: q = signed distance to a panel outline (negative inside). Raised bolection moulding, sunk field.
fn moulding(q: f32) -> f32 { return 0.030 * bump(q, -0.022, 0.020) + 0.014 * bump(q, -0.052, 0.011) - 0.010 * ramp(-0.040, -0.075, q); }
// Wall relief in metres and its material. a = along the wall (a bay is centred on 0), y = height.
fn wallRelief(a: f32, y: f32) -> vec2f {
  let ab = abs(a - BAY * round(a / BAY));
  if (y < 1.40) {
    let q = max(ab - (BAY * 0.5 - 0.15), abs(y - 0.76) - 0.36); var h = 0.045 + moulding(q);
    h += 0.030 * ramp(0.26, 0.22, y) + 0.018 * bump(y, 0.235, 0.022); h += 0.034 * bump(y, 1.345, 0.032) + 0.018 * bump(y, 1.285, 0.02); return vec2f(h, M_WALNUT);
  }
  let q = max(ab - (BAY * 0.5 - 0.13), abs(y - 3.42) - 1.86);
  let m = select(select(M_PAINT, M_GOLD, q > -0.066 && q < 0.0), M_DAMASK, q <= -0.066);
  return vec2f(0.022 + moulding(q) + 0.004 * ramp(-0.066, -0.12, q), m);
}
fn cornice(w: f32, c: f32, along: f32) -> f32 { // w = distance to the wall, c = to the ceiling
  let cove = max(max(w - 0.52, c - 0.52), 0.46 - length(vec2f(w - 0.56, c - 0.56)));
  let step1 = max(w - 0.15, c - 0.66); let bead = length(vec2f(w - 0.13, c - 0.68)) - 0.028; let lip = max(w - 0.60, c - 0.055);
  let u = (fract(along / 0.17) - 0.5) * 0.17; let dentil = max(max(abs(u) - 0.052, w - 0.20), abs(c - 0.575) - 0.05);
  return min(min(min(cove, step1), min(bead, lip)), dentil);
}
fn windowZ(z: f32) -> f32 { return z - 4.1 * clamp(round(z / 4.1), -1.0, 1.0); }
fn drape(p: vec3f) -> f32 {
  let wz = windowZ(p.z); let s = abs(wz); let side = select(-1.0, 1.0, wz > 0.0); let y = p.y; if (y > 5.24) { return length(vec2f(y - 5.2, max(s - 1.3, 0.0))); }
  // tied back at 1.7 m: the cloth gathers there and falls free below
  let tie = exp(-pow((y - 1.75) / select(1.35, 0.55, y < 1.75), 2.0)); let c = mix(0.86, 1.0, tie) + 0.02 * sin(y * 2.0 + p.z); let hw = mix(0.27, 0.085, tie); let e = (s - c) / hw;
  let b = max(abs(s - c) - hw, abs(p.x + 3.93) - 0.12); if (b > 0.10) { return b; }
  let id = round(p.z / 4.1) * 7.0 + side * 3.0; let ph = e * 9.5 + 0.9 * sin(e * 2.3 + id) + 0.35 * sin(y * 1.7 + id * 2.0) * (1.0 - tie); let fold = sin(ph) + 0.28 * sin(2.0 * ph + 1.0 + y * 0.6);
  let amp = 0.062 * mix(1.0, 0.34, tie); let steep = amp * 13.0 / hw; let x = -3.93 + amp * fold + 0.03 * tie; let slab = abs(p.x - x) - 0.012 - 0.012 * tie; // height field: distance = offset over slope
  return max(slab * 0.8 / sqrt(1.0 + steep * steep), max(b - 0.02, 0.012 - y));
}
fn chairSDF(p0: vec3f) -> vec2f {
  let ca = cos(P.chair.w); let sa = sin(P.chair.w); let r = p0 - P.chair.xyz; var p = vec3f(ca * r.x - sa * r.z, r.y, sa * r.x + ca * r.z);
  let bd = sdBox(p - vec3f(0.0, 0.62, -0.02), vec3f(0.32, 0.66, 0.36)); if (bd > 0.12) { return vec2f(bd, M_WALNUT); } p.x = abs(p.x);
  let legF = sdCapsule(p, vec3f(0.23, 0.42, 0.22), vec3f(0.245 + 0.012 * sin(p.y * 14.0), 0.02, 0.245), 0.020 + 0.012 * smoothstep(0.1, 0.45, p.y));
  let legB = sdCapsule(p, vec3f(0.20, 0.44, -0.21), vec3f(0.215, 0.02, -0.30), 0.021); let stile = sdCapsule(p, vec3f(0.20, 0.44, -0.21), vec3f(0.225, 1.18, -0.33), 0.020);
  let rail = sdRoundBox(p - vec3f(0.0, 0.435, 0.0), vec3f(0.245, 0.035, 0.235), 0.012); let ty = 1.17 + 0.05 * cos(p.x * 9.0) - 0.0; let top = sdRoundBox(p - vec3f(0.0, ty, -0.33), vec3f(0.245, 0.032, 0.018), 0.014) * 0.85;
  let str1 = sdCapsule(p, vec3f(0.0, 0.20, 0.0), vec3f(0.23, 0.20, 0.0), 0.012); let str2 = sdCapsule(p, vec3f(0.236, 0.18, 0.235), vec3f(0.212, 0.2, -0.27), 0.012);
  let wood = min(min(min(legF, legB), min(stile, rail)), min(top, min(str1, str2)));
  let puff = 0.028 * (1.0 - clamp(dot(p.xz, p.xz) / 0.075, 0.0, 1.0)); let seat = sdRoundBox(p - vec3f(0.0, 0.485 + puff * 0.5, 0.0), vec3f(0.235, 0.035 + puff * 0.5, 0.225), 0.03);
  let bz = -0.21 - (p.y - 0.44) * 0.162; let back = sdRoundBox(vec3f(p.x, p.y - 0.86, p.z - bz - 0.01), vec3f(0.175, 0.22, 0.026), 0.024); let soft = min(seat, back);
  return select(vec2f(wood, M_WALNUT), vec2f(soft, M_SEAT), soft < wood);
}
// Carved, gilded picture frame around portal i. Profile across the trim, ornament along it, a shell in every corner.
fn frameSDF(p: vec3f, i: i32) -> f32 {
  let r = p - P.pc[i].xyz; let w = P.pc[i].w; let h = vec2f(P.pu[i].w, P.pv[i].w); let l = vec3f(dot(r, P.pu[i].xyz), dot(r, P.pv[i].xyz), dot(r, P.pn[i].xyz));
  let a = abs(l); let box = sdBox(a, vec3f(h + w * 1.12, w * 0.55)); let hole = min(h.x - a.x, h.y - a.y); if (max(box, hole) > w * 0.12) { return max(box, hole); }
  let q = (a.xy - h) / w; let x = max(q.x, q.y); let along = select(l.x, l.y, q.x > q.y) / w; let len = select(h.x, h.y, q.x > q.y) / w;
  var t = 0.10 + 0.05 * bump(x, 0.07, 0.06) + 0.10 * ramp(0.13, 0.17, x); let u = clamp((x - 0.17) / 0.40, 0.0, 1.0); t += 0.20 * (1.0 - sqrt(max(1.0 - u * u, 0.0))); t += 0.07 * bump(x, 0.76, 0.19) * step(0.57, x); t -= 0.22 * ramp(0.94, 1.0, x);
  // egg beads on the sight edge
  let n1 = max(round(len / 0.11), 1.0) / len; let b1 = along * n1 * 1.0; t += 0.028 * bump(x, 0.07, 0.05) * cos(b1 * 6.2831853);
  // acanthus leaves in the cove: a raised rib and rounded lobes that sweep up from it, which also notch the outline; a bud between two leaves
  let per = len / max(round(len / 0.62), 1.0); let c = (fract(along / per) - 0.5) * per; let v = (x - 0.17) / 0.42;
  if (v > 0.0 && v < 1.1) {
    let ac = abs(c); let spread = 0.30 * sqrt(max(sin(3.1416 * pow(clamp(v * 0.93 + 0.05, 0.0, 1.0), 0.8)), 0.0)); let lp = (v - 0.9 * ac / 0.30 - 0.6 * ac * ac) * 4.6; let f = 2.0 * fract(lp) - 1.0; let lobe = sqrt(max(1.0 - f * f, 0.0));
    let e = ac / max(spread * (0.80 + 0.20 * lobe), 0.01); let body = smoothstep(1.06, 0.86, e) * smoothstep(0.0, 0.08, v) * smoothstep(1.08, 0.96, v);
    t += body * (0.035 + 0.055 * lobe * smoothstep(0.02, 0.09, ac) * (1.0 - 0.45 * e) + 0.055 * bump(ac, 0.0, 0.035) * (1.0 - 0.6 * v));
    let bud = length(vec2f((0.5 * per - ac) * 1.7, (v - 0.72) * 0.42)); t += 0.075 * sqrt(max(1.0 - bud * bud / 0.0072, 0.0));
  }
  // twisted rope on the crown
  if (x > 0.60 && x < 0.92) { let r1 = bump(x, 0.76, 0.16); let turns = 2.0 * max(round(len / 0.30), 1.0) / len; let f = 2.0 * fract(along * turns * 0.5 + 1.25 * (x - 0.76)) - 1.0; t += 0.05 * r1 * sqrt(max(1.0 - f * f, 0.0)); }
  // corner cartouche
  let k = a.xy - (h + w * 0.58); let kr = length(k) / w; if (kr < 0.62) { let th = atan2(k.y, k.x) - 0.7853982; let dome = sqrt(max(1.0 - pow(kr / 0.62, 2.0), 0.0)); let shell = 0.30 + 0.20 * dome + 0.026 * cos(th * 11.0) * smoothstep(0.10, 0.3, kr) + 0.05 * smoothstep(0.15, 0.08, kr); t = max(t, shell * smoothstep(0.62, 0.5, kr + 0.03 * cos(th * 11.0))); }
  let edge = max(-x, min(x - 1.0, kr - 0.62)); return max(a.z - t * w, edge * w) * 0.55;
}
fn map(p: vec3f) -> vec2f {
  // ceiling with coffers
  let cx = abs(p.x - BAY * (floor(p.x / BAY) + 0.5)); let cz = abs(p.z - BAY * round(p.z / BAY)); let cq = BAY * 0.5 - max(cx, cz); // distance from the beam axis
  let beam = 0.20 * ramp(0.27, 0.16, cq) + 0.028 * bump(cq, 0.30, 0.035) + 0.02 * bump(cq, 0.12, 0.03); let up = RH + 0.2 - p.y;
  var r = vec2f(p.y, M_FLOOR); var c = up; if (up < 0.35) { c = (up - beam) * 0.55; } else { c = up - 0.24; } if (c < r.x) { r = vec2f(c, M_PLASTER); }
  // walls
  let ex = RD - abs(p.z); var we = ex; var me = M_DAMASK; if (ex < 0.2) { let h = wallRelief(p.x - BAY * 0.5, p.y); we = (ex - h.x) * 0.55; me = h.y; } else { we = ex - 0.1; }
  let rx = RW - p.x; var wr = rx; var mr = M_DAMASK; if (rx < 0.2) { let h = wallRelief(p.z, p.y); wr = (rx - h.x) * 0.55; mr = h.y; } else { wr = rx - 0.1; }
  let wz = windowZ(p.z); let sq = vec2f(abs(wz) - WHALF, abs(p.y - (WLO + WHI) * 0.5) - (WHI - WLO) * 0.5); let lx = p.x + RW; let jamb = max(sq.x, sq.y);
  var wl = lx; var ml = M_DAMASK;
  if (lx < 0.2) {
    let h = wallRelief(p.z, p.y); wl = (lx - h.x) * 0.55; ml = h.y;
    // window case: architrave on the wall, splayed reveal, sashes with glazing bars in front of the glass
    let arch = 0.05 + 0.03 * bump(jamb, 0.035, 0.03) + 0.022 * bump(jamb, 0.13, 0.025); if (jamb < 0.16) { wl = (lx - arch) * 0.55; ml = M_PAINT; }
    if (jamb < 0.0) { let g = p.x - GLASS; let bar = glazing(wz, p.y); let gd = (g - bar.x) * 0.6; let side = -jamb; wl = max(wl, min(gd, side)); ml = select(M_PAINT, M_GLASS, gd < side && bar.y > 0.5); }
  } else { wl = lx - select(0.1, 0.36, lx > 0.8); } // stay clear of the curtains
  if (wl < r.x) { r = vec2f(wl, ml); } if (we < r.x) { r = vec2f(we, me); } if (wr < r.x) { r = vec2f(wr, mr); }
  if (p.y > 5.6) { let cw = min(ex, min(rx, lx)); let al = select(p.z, p.x, ex < min(rx, lx)); let k = cornice(cw, RH + 0.0 - p.y + 0.0, al); if (k < r.x) { r = vec2f(k, M_PLASTER); } }
  else { r.x = min(r.x, max(5.68 - p.y, min(ex, min(rx, lx)) - 0.61)); }
  if (lx < 0.8) { let d = drape(p); if (d < r.x) { r = vec2f(d, M_DRAPE); } let pole = max(length(vec2f(p.x + 3.93, p.y - 5.27)) - 0.026, abs(wz) - 1.32); let knob = length(vec3f(p.x + 3.93, p.y - 5.27, abs(wz) - 1.35)) - 0.055; let k = min(pole, knob); if (k < r.x) { r = vec2f(k, M_GOLD); } }
  if (P.chair.y > -0.5) { let d = chairSDF(p); if (d.x < r.x) { r = d; } }
  for (var i = 0; i < P.pN; i++) { let d = frameSDF(p, i); if (d < r.x) { r = vec2f(d, M_GOLD); } }
  return r;
}
// Glazing bars: height above the glass, and 1 where there is glass.
fn glazing(z: f32, y: f32) -> vec2f {
  let az = abs(z); let cell = (WHI - WLO) / 6.0; let yy = abs(y - WLO - cell * round((y - WLO) / cell)); let mid = abs(az - WHALF * 0.5); let bar = min(mid, yy) - 0.017; let stile = min(min(az - 0.05, WHALF - 0.055 - az), min(y - WLO - 0.07, WHI - 0.06 - y));
  let s = min(bar, stile); return vec2f(0.05 * ramp(0.012, -0.004, s) + 0.02 * ramp(0.0, -0.02, stile), select(0.0, 1.0, s > 0.008));
}
fn mapNormal(p: vec3f, e: f32) -> vec3f { let k = vec2f(1.0, -1.0); return normalize(k.xyy * map(p + k.xyy * e).x + k.yyx * map(p + k.yyx * e).x + k.yxy * map(p + k.yxy * e).x + k.xxx * map(p + k.xxx * e).x); }

struct Mat { albedo: vec3f, rough: f32, metal: f32, spec: f32, sheen: f32, bump: vec3f }
fn keep(f: f32, fw: f32) -> f32 { return 1.0 - smoothstep(0.2, 0.7, f * fw); }
fn nz(p: vec3f, f: f32, fw: f32) -> f32 { let k = keep(f, fw); if (k <= 0.0) { return 0.0; } return gnoise(p * f) * k; }
fn veins(p: vec3f, f: f32, fw: f32) -> f32 { let w = p * f + 0.55 * vec3f(gnoise(p * f * 0.9), gnoise(p * f * 0.9 + 7.0), gnoise(p * f * 0.9 + 13.0)); let a = abs(gnoise(w)); let b = abs(gnoise(w * 2.3 + 5.0)); return keep(f, fw) * (smoothstep(0.11, 0.0, a) * 0.75 + 0.35 * smoothstep(0.07, 0.0, b) * keep(f * 2.3, fw)); }
fn damask(q0: vec2f) -> f32 { // ogee lattice with a palmette in every mesh: >0 = satin figure
  let q = q0 / vec2f(0.41, 0.64); let r = fract(q.y * 0.5) * 2.0; let c = 0.25 * cos(q.y * 3.1415927); let x = abs(fract(q.x) - 0.5); let ogee = abs(x - 0.25 - c * 0.92) - 0.035;
  let cellY = floor(q.y + 0.5); let off = select(0.0, 0.5, (i32(cellY) & 1) != 0); let g = vec2f((fract(q.x + off) - 0.5) * 0.41, (q.y - cellY) * 0.64) ; let rr = length(g * vec2f(1.35, 1.0)); let th = atan2(abs(g.x), g.y);
  let palm = rr - 0.125 * (0.55 + 0.45 * abs(cos(th * 3.5))) * (0.8 + 0.35 * cos(th)); let ring = abs(rr - 0.045) - 0.008; let stem = max(palm, -ring); return -min(ogee * 0.4, stem);
}
fn surface(p: vec3f, n: vec3f, id: f32, fw: f32) -> Mat {
  var m = Mat(vec3f(0.7), 0.8, 0.0, 1.0, 0.0, vec3f(0.0));
  if (id == M_FLOOR) {
    let T = BAY / 3.0; let q = p.xz / T; let c = floor(q); let f = abs(fract(q) - 0.5); let e = (0.5 - max(f.x, f.y)) * T; let dark = (i32(c.x + c.y) & 1) != 0; let h = hash33(vec3i(vec2i(c), 5)); let sp = p + (h - 0.5) * 9.0;
    if (dark) { let v = veins(sp, 1.7, fw); m.albedo = mix(vec3f(0.010, 0.020, 0.016), vec3f(0.12, 0.17, 0.14), v * 0.55) * (1.0 + 0.5 * nz(sp, 7.0, fw)); } else { let v = veins(sp, 1.15, fw); m.albedo = mix(vec3f(0.74, 0.72, 0.68), vec3f(0.34, 0.35, 0.36), clamp(v * 0.55 + 0.16 * nz(sp, 2.1, fw), 0.0, 1.0)) * (0.93 + 0.1 * h.x); }
    let grout = smoothstep(0.0035 + fw * 0.5, 0.0012, e) * min(0.0035 / max(fw, 0.0035), 1.0); m.albedo = mix(m.albedo, vec3f(0.06, 0.055, 0.05), grout);
    let wear = 0.5 + 0.5 * fbm(p * 1.3, 3); m.rough = 0.085 + 0.13 * wear * wear + 0.4 * grout; m.bump = vec3f((h.x - 0.5) * 0.0045, 0.0, (h.y - 0.5) * 0.0045) + 0.0022 * vec3f(gnoise(p * 2.3), 0.0, gnoise(p * 2.3 + 9.0));
  } else if (id == M_PLASTER || id == M_PAINT) {
    let dirt = 0.5 + 0.5 * fbm(p * 0.9, 3); let g = nz(p, 9.0, fw); m.albedo = vec3f(0.74, 0.72, 0.66) * (0.86 + 0.14 * dirt + 0.03 * g); m.rough = 0.72; m.spec = 0.5;
    if (id == M_PAINT) { m.albedo = vec3f(0.045, 0.085, 0.066) * (0.85 + 0.3 * dirt); m.rough = 0.34 + 0.1 * dirt; if (p.x < -4.0 && abs(p.z - 4.1 * round(p.z / 4.1)) < WHALF + 0.17) { m.albedo = vec3f(0.62, 0.61, 0.56) * (0.88 + 0.12 * dirt); m.rough = 0.4; } }
    m.bump = 0.03 * vec3f(g, nz(p + 3.0, 9.0, fw), nz(p + 6.0, 9.0, fw));
  } else if (id == M_WALNUT) {
    // flat-sawn boards: growth rings cut lengthways, along the rails and up the panels
    let chair = P.chair.y > -0.5 && distance(p, P.chair.xyz + vec3f(0.0, 0.6, 0.0)) < 0.9; let rail = !chair && abs(p.y - 0.76) > 0.36; let a = select(p.z, p.x - BAY * 0.5, abs(n.z) > abs(n.x)); let dep = select(p.x, p.z, abs(n.z) > abs(n.x));
    var q = select(vec3f(a, p.y, dep), vec3f(p.y, a, dep), rail); if (chair) { q = vec3f(p.x, p.y, p.z) * 1.7; } else if (!rail) { q += vec3f(0.0, 3.7, 1.9) * round(a / BAY); }
    let w = q * vec3f(1.0, 0.16, 1.0); let warp = gnoise(w * 2.1); let rings = 0.5 + 0.5 * sin(w.x * 21.0 + warp * 9.0 + gnoise(w * 6.0) * 1.6); let fine = nz(q * vec3f(1.0, 0.03, 1.0), 130.0, fw);
    m.albedo = mix(vec3f(0.070, 0.029, 0.013), vec3f(0.185, 0.086, 0.040), clamp(rings * 0.45 + 0.35 * warp + 0.2, 0.0, 1.0)) * (1.0 + 0.4 * fine); m.rough = 0.26 + 0.08 * rings; m.bump = 0.015 * vec3f(fine);
  } else if (id == M_DAMASK) {
    let a = select(p.z, p.x - BAY * 0.5, abs(n.z) > 0.5); let f = smoothstep(-0.003 - fw, 0.003 + fw, damask(vec2f(a + BAY * 0.5, p.y))); let k = 1.0 - smoothstep(0.02, 0.12, fw); let fig = mix(0.42, f, k); let mott = 0.5 + 0.5 * fbm(p * 1.1, 3);
    m.albedo = mix(vec3f(0.010, 0.040, 0.026), vec3f(0.030, 0.105, 0.068), fig) * (0.8 + 0.4 * mott); m.rough = mix(0.85, 0.42, fig); m.spec = mix(0.25, 0.9, fig); m.sheen = mix(0.9, 0.2, fig); let th = keep(420.0, fw); m.bump = 0.05 * th * vec3f(sin(p.x * 2600.0), sin(p.y * 2600.0), sin(p.z * 2600.0));
  } else if (id == M_DRAPE || id == M_SEAT) {
    let crush = fbm(p * vec3f(7.0, 2.6, 7.0), 3); m.albedo = vec3f(0.014, 0.072, 0.044) * (1.0 + 0.7 * crush); m.rough = 0.8; m.spec = 0.2; m.sheen = 1.6; m.bump = 0.12 * vec3f(crush, 0.0, gnoise(p * 9.0));
  } else if (id == M_GOLD) {
    let wear = fbm(p * 11.0, 3); let bole = smoothstep(0.30, 0.52, wear + 0.25 * nz(p, 60.0, fw)); m.albedo = mix(vec3f(0.93, 0.66, 0.31), vec3f(0.26, 0.07, 0.035), bole * 0.5) * (0.92 + 0.12 * nz(p, 25.0, fw)); m.metal = mix(1.0, 0.25, bole); m.rough = 0.27 + 0.16 * (0.5 + 0.5 * wear) + 0.2 * bole; m.bump = 0.06 * vec3f(nz(p, 42.0, fw), nz(p + 5.0, 42.0, fw), nz(p + 9.0, 42.0, fw));
  } else if (id == M_LACQUER) { m.albedo = vec3f(0.62, 0.030, 0.012); m.rough = 0.07; }
  else if (id == M_BACKING) { m.albedo = vec3f(0.05, 0.035, 0.022); m.rough = 0.8; m.spec = 0.3; }
  return m;
}
fn meanAlbedo(id: f32, p: vec3f) -> vec3f { if (id == M_FLOOR) { let c = floor(p.xz / (BAY / 3.0)); return select(vec3f(0.66, 0.645, 0.615), vec3f(0.025, 0.036, 0.03), (i32(c.x + c.y) & 1) != 0); } switch i32(id) { case 1: { return vec3f(0.68, 0.66, 0.60); } case 2: { return vec3f(0.12, 0.055, 0.026); } case 3: { return vec3f(0.022, 0.066, 0.043); } case 4: { return vec3f(0.6, 0.40, 0.19); } case 8: { return vec3f(0.06, 0.09, 0.075); } case 9: { return vec3f(0.6, 0.03, 0.012); } default: { return vec3f(0.018, 0.07, 0.045); } } }
`;
