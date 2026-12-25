/** Scene for the dam break: a sunlit stone channel with pillars. Pure WGSL, no liquid logic. */
export const PILLARS = [[2.75, 0.85, 0.19], [3.75, 2.05, 0.19], [4.75, 0.95, 0.19]];
export const solid = /* wgsl */`
fn solidSDF(p: vec3f, t: f32) -> f32 { var d = 1e6; ${PILLARS.map((c) => `d = min(d, length(p.xz - vec2f(${c[0]}, ${c[1]})) - ${c[2]});`).join(' ')}
  ${PILLARS.map((c) => `d = min(d, sdBox(p - vec3f(${c[0]}, 0.05, ${c[1]}), vec3f(0.27, 0.05, 0.27)));`).join(' ')} return d; }`;
export const scene = /* wgsl */`
#include <noise>
#include <intersect>
fn liquidCaster(p: vec3f) -> f32 { var d = min(p.y, solidSDF(p, 0.0)); d = min(d, max(min(p.z, 3.0 - p.z), p.y - 2.5)); d = min(d, sdBox(p - vec3f(-0.175, 0.0, 1.5), vec3f(0.175, 1.78, 1.8)));
  for (var i = 0; i < 3; i++) { d = min(d, length(p.xz - vec2f(-1.1, 0.35 + 1.15 * f32(i))) - 0.2); } return d; }
fn liquidEnv(d: vec3f) -> vec3f { let s = max(dot(d, rn.sunDir), 0.0); let y = max(d.y, 0.0); let hz = exp(-y * 5.0); let sw = 0.5 + 0.5 * dot(normalize(d.xz + 1e-5), normalize(rn.sunDir.xz));
  var c = mix(vec3f(0.10, 0.19, 0.36), vec3f(0.62, 0.60, 0.58), hz) * 0.75; c += vec3f(1.0, 0.72, 0.42) * (hz * 0.9 * sw * sw + 1.6 * pow(s, 24.0) + 0.35 * pow(s, 4.0));
  let q = d.xz / (y + 0.16); let cl = smoothstep(0.05, 0.7, 0.5 + 0.9 * fbm(vec3f(q * 0.9, 3.0), 4)); c = mix(c, vec3f(0.95, 0.86, 0.78) * (0.55 + 0.9 * pow(s, 3.0)), cl * 0.65 * smoothstep(0.0, 0.25, y)); return mix(vec3f(0.05, 0.045, 0.04), c, smoothstep(-0.05, 0.02, d.y)); }
fn hallCyl(o: vec3f, d: vec3f, c: vec3f, top: f32) -> f32 { let oc = o.xz - c.xy; let a = dot(d.xz, d.xz); let b = dot(oc, d.xz); let q = b * b - a * (dot(oc, oc) - c.z * c.z); if (q < 0.0) { return -1.0; } let t = (-b - sqrt(q)) / a; let y = o.y + d.y * t; return select(-1.0, t, t > 1e-3 && y > -1.0 && y < top); }
fn hallBox(o: vec3f, d: vec3f, lo: vec3f, hi: vec3f) -> f32 { let h = hitBox(o, d, lo, hi); return select(-1.0, h.x, h.x < h.y && h.x > 1e-3); }
fn stone(p: vec3f, n: vec3f, v: vec3f, lod: i32, kind: i32) -> vec3f { var nn = n; let q = p * 3.1; var blk = p; var sz = vec2f(0.62, 0.31); var uv = p.xy; if (abs(n.x) > 0.7) { uv = p.zy; } if (kind == 0) { uv = p.xz; sz = vec2f(0.75, 0.75); }
  let row = floor(uv.y / sz.y); let u2 = vec2f(uv.x / sz.x + 0.5 * (row - 2.0 * floor(row * 0.5)), uv.y / sz.y); let id = floor(u2); let f = abs(fract(u2) - 0.5); let e = min((0.5 - f.x) * sz.x, (0.5 - f.y) * sz.y); var r = hash22(vec2i(id) + 40 * kind); if (kind == 2) { r = vec2f(0.5); }
  let joint = select(smoothstep(0.004, 0.014, e), 1.0, kind == 2); let g = fbm(q * vec3f(1.0, 1.7, 1.0) + r.x * 9.0, select(5, 3, lod > 0)); let big = fbm(p * 0.9 + 5.0, 3); var a = mix(vec3f(0.34, 0.295, 0.24), vec3f(0.52, 0.46, 0.375), clamp(0.5 + 0.7 * g + 0.5 * (r.x - 0.5), 0.0, 1.0)); a *= 0.8 + 0.5 * big;
  let damp = smoothstep(1.6, 0.3, p.y + 0.5 * big) * 0.75; a *= mix(1.0, 0.5, damp); a *= mix(0.32, 1.0, joint);
  if (lod == 0) { let b = gnoised(p * 26.0).xyz * 0.05 + gnoised(p * 75.0).xyz * 0.03; nn = normalize(n - (b - n * dot(b, n))); }
  let sun = liquidSun(p, n); let nl = max(dot(nn, rn.sunDir), 0.0); let rough = mix(0.75, 0.36, damp) + 0.2 * abs(g); let ao = (0.35 + 0.65 * smoothstep(0.0, 0.9, p.y)) * liquidAmbientAt(p + n * 0.05); let sky = 0.5 + 0.5 * nn.y;
  var c = rn.sunColor * sun * (a / PI * nl); if (any(sun > vec3f(0.0)) && nl > 0.0) { let h = normalize(v + rn.sunDir); let al = rough * rough; c += rn.sunColor * sun * nl * 0.04 * dGGX(max(dot(nn, h), 0.0), al) * vSmith(max(dot(nn, v), 0.02), nl, al); }
  c += a * rn.sunColor * 0.016 * max(dot(nn, vec3f(0.35, -0.1, 0.93)), 0.0) * ao; c += a * rn.ambient * sky * ao * 0.9; let rv = reflect(-v, nn); let F = 0.03 + 0.97 * pow(1.0 - max(dot(nn, v), 0.0), 5.0); if (rv.y > 0.0 && damp > 0.05) { c += F * damp * (1.0 - rough) * mix(rn.ambient, liquidEnv(normalize(rv + vec3f(0.0, 0.1, 0.0))), 0.6) * ao * smoothstep(0.0, 0.5, rv.y + 0.2); } return c; }
fn liquidScene(o: vec3f, d: vec3f, tmax: f32, lod: i32) -> LqHit { var t = 1e9; var n = vec3f(0.0); var k = 0; var h = 0.0;
  if (d.y < 0.0) { h = -o.y / d.y; let q = o + d * h; if (h > 1e-3 && q.x < 6.6 && q.x > -4.0) { t = h; n = vec3f(0.0, 1.0, 0.0); } }
  if (d.z < 0.0) { h = -o.z / d.z; let y = o.y + d.y * h; let x = o.x + d.x * h; if (h > 1e-3 && h < t && y < 2.5 && x < 8.0 && x > -0.4) { t = h; n = vec3f(0.0, 0.0, 1.0); k = 1; } } else { h = (3.0 - o.z) / d.z; let y = o.y + d.y * h; let x = o.x + d.x * h; if (h > 1e-3 && h < t && y < 2.5 && x < 8.0 && x > -0.4) { t = h; n = vec3f(0.0, 0.0, -1.0); k = 1; } }
  h = hallBox(o, d, vec3f(-0.35, -1.0, -0.3), vec3f(0.0, 1.78, 3.3)); if (h > 0.0 && h < t) { t = h; let q = o + d * h; n = select(vec3f(sign(q.x + 0.17), 0.0, 0.0), vec3f(0.0, 1.0, 0.0), q.y > 1.7799); k = 1; }
  let cs = array<vec4f, 7>(${[...PILLARS.map((c) => [...c, 5]), [-1.1, 0.35, 0.2, 5], [-1.1, 1.5, 0.2, 5], [-1.1, 2.65, 0.2, 5], [-2.8, 0.9, 0.2, 5]].map((c) => `vec4f(${c.map((x) => x.toFixed(3)).join(',')})`).join(', ')});
  for (var i = 0; i < 7; i++) { h = hallCyl(o, d, cs[i].xyz, cs[i].w); if (h > 0.0 && h < t) { t = h; let q = o + d * h; n = vec3f((q.x - cs[i].x) / cs[i].z, 0.0, (q.z - cs[i].y) / cs[i].z); let a = atan2(n.z, n.x) * 10.0; n = normalize(n + 0.22 * vec3f(-n.z, 0.0, n.x) * sin(a * 2.0)); k = 2; }
    if (i < 3) { h = hallBox(o, d, vec3f(cs[i].x - 0.27, 0.0, cs[i].y - 0.27), vec3f(cs[i].x + 0.27, 0.1, cs[i].y + 0.27)); if (h > 0.0 && h < t) { t = h; let q = (o + d * h - vec3f(cs[i].x, 0.05, cs[i].y)) / vec3f(0.27, 0.05, 0.27); let aq = abs(q); n = select(select(vec3f(0.0, 0.0, sign(q.z)), vec3f(sign(q.x), 0.0, 0.0), aq.x > aq.z), vec3f(0.0, 1.0, 0.0), aq.y > max(aq.x, aq.z)); k = 2; } } }
  if (t >= tmax || t > 1e8) { return LqHit(-1.0, vec3f(0.0)); } return LqHit(t, stone(o + d * t, n, -d, lod, k)); }
`;
