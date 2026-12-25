/**
 * hall.js: a flooded stone hall as an analytic light field, for metal that needs something to reflect. WGSL only, no bindings; include <hash> or a chunk that contains it first.
 * hall(o, d, soft): radiance arriving at o from direction d, blurred by about `soft` radians. Because it is a room and not an environment map, reflections have parallax.
 */
export const hallWGSL = /* wgsl */`
const HW = vec3f(7.0, 8.0, 8.0);            // half width, height, half depth
fn arch(q: vec2f, w: f32, h: f32) -> f32 { let y = q.y - (h - w); return select(max(abs(q.x) - w, -q.y), length(vec2f(q.x, y)) - w, y > 0.0); }
fn edge(d: f32, s: f32) -> f32 { return smoothstep(s, -s, d); }
// One bay with a tall arched window. q: metres, window centre line at x = 0, sill at y = 0.
fn windowMask(q: vec2f, w: f32, h: f32, s: f32) -> f32 {
  let bar = 0.035; var m = edge(arch(q, w, h), s); let k = bar / (bar + s);
  m *= 1.0 - k * edge(abs(q.x) - bar, s); let r = abs(fract(q.y / 0.9) - 0.5) * 0.9; return m * (1.0 - k * edge(0.45 - r - bar, s)); }
fn pane(q: vec2f, k: f32) -> f32 { return 0.86 + 0.28 * hash31(vec3i(i32(floor(q.x + 50.0)), i32(floor(q.y / 0.9 + 0.5)), i32(k) + 40)); } // old glass: every pane passes a little more or less light
fn hallWall(o: vec3f, d: vec3f, soft: f32) -> vec3f {
  let lo = vec3f(-HW.x, 0.0, -HW.z); let hi = vec3f(HW.x, HW.y, HW.z); let id = 1.0 / select(d, vec3f(1e-5), abs(d) < vec3f(1e-5)); let tt = max((lo - o) * id, (hi - o) * id); let t = min(tt.x, min(tt.y, tt.z)); let p = o + d * t; let s = 0.012 + t * soft;
  let y = p.y / HW.y;
  if (t == tt.y) { // ceiling: a long slot of sky
    let q = abs(p.xz - vec2f(-0.6, 0.0)) - vec2f(0.42, 5.5); let m = edge(max(q.x, q.y), s); return vec3f(0.012, 0.0125, 0.014) + vec3f(0.86, 0.94, 1.08) * 5.0 * m; }
  if (t == tt.z) {
    if (d.z < 0.0) { // far wall: a row of cool windows behind the sculpture
      let c = 2.7; let k = clamp(round((p.x - 0.35) / c), -2.0, 2.0); let q = vec2f(p.x - 0.35 - k * c, p.y - 0.9); let m = windowMask(q, 0.62, 5.6, s); let g = exp(-1.1 * max(arch(q, 0.62, 5.6), 0.0));
      return mix(vec3f(0.010, 0.012, 0.016) * (0.35 + 2.2 * g), vec3f(0.50, 0.68, 0.98) * (0.55 + 1.5 * y * y) * pane(vec2f(q.x, q.y) , k), m); }
    let q = abs(p.xy - vec2f(1.6, 4.2)) - vec2f(2.4, 2.0); let m = edge(length(max(q, vec2f(0.0))) - 0.2, 1.6 + s); return vec3f(0.020, 0.017, 0.014) * (1.3 - y) + vec3f(1.0, 0.90, 0.78) * 2.2 * m * (0.15 + 0.85 * smoothstep(0.15, 0.85, y)); } // behind the camera: a dim reflector
  if (d.x < 0.0) { // key: tall windows on the left with low warm sun outside
    let c = 3.1; let k = clamp(round(p.z / c), -1.0, 1.0); let q = vec2f(p.z - k * c, p.y - 0.8); let m = windowMask(q, 0.9, 5.9, s);
    return mix(vec3f(0.016, 0.014, 0.012), vec3f(1.0, 0.86, 0.68) * 8.5 * (0.55 + 0.6 * y) * pane(q, k + 9.0), m); }
  let k = round(p.z / 2.4); let m = edge(abs(p.z - k * 2.4) - 0.12, 0.3 + s); return vec3f(0.020, 0.017, 0.014) * (1.0 + 1.2 * m) * (1.3 - y) + vec3f(1.0, 0.82, 0.62) * 0.55 * edge(length(vec2f(p.z - 1.0, (p.y - 3.4) * 1.3)) - 1.5, 2.2 + s); // right wall: half light, piers, the glow of the sun it receives
}
fn hall(o: vec3f, d: vec3f, soft: f32) -> vec3f { if (d.y >= 0.0 || o.y <= 0.0) { return hallWall(o, vec3f(d.x, abs(d.y), d.z), soft); }
  let t = -o.y / d.y; let p = o + d * t; if (abs(p.x) > HW.x || abs(p.z) > HW.z) { return hallWall(o, d, soft); }
  return vec3f(0.002, 0.0025, 0.003) + (0.03 + 0.97 * pow(1.0 + d.y, 5.0)) * hallWall(p, vec3f(d.x, -d.y, d.z), soft + 0.02); }
// Low sun through the left windows: parallel beams. sunBeam(p) is 1 inside a beam.
const SUN = vec3f(0.80, -0.36, -0.48); const SUNC = vec3f(1.0, 0.80, 0.56);
fn sunBeam(p: vec3f) -> f32 { if (any(abs(p) > HW)) { return 0.0; } let t = (p.x + HW.x) / SUN.x; let q = p - SUN * t; let c = 3.1; let k = clamp(round(q.z / c), -1.0, 1.0); return windowMask(vec2f(q.z - k * c, q.y - 0.8), 0.9, 5.9, 0.02 + 0.012 * t); }
// Haze between o and o + d * t: sunlit beams, additive. xi in 0..1 shifts the samples (average over sub-frames).
fn haze(o: vec3f, d: vec3f, t: f32, xi: f32) -> vec3f { let m = min(t, 12.0); var s = 0.0; for (var i = 0; i < 12; i++) { let p = o + d * (m * (f32(i) + xi) / 12.0); s += sunBeam(p) * smoothstep(-0.2, 1.5, p.y); } let c = dot(d, -SUN); return SUNC * (s * m / 12.0 * 0.007 * (1.0 + 2.5 * pow(max(c, 0.0), 3.0))); }
// Area lights for diffuse surfaces: position and radiance * area, matching the windows above.
const HALL_LIGHTS = 5;
fn hallLight(i: i32) -> array<vec3f, 3> { // position, power, emission normal
  if (i < 3) { return array(vec3f(-HW.x, 3.9, f32(i - 1) * 3.1), vec3f(1.0, 0.86, 0.68) * 72.0, vec3f(1.0, 0.0, 0.0)); }
  if (i == 3) { return array(vec3f(-0.6, HW.y, 0.0), vec3f(0.86, 0.94, 1.08) * 38.0, vec3f(0.0, -1.0, 0.0)); }
  return array(vec3f(0.3, 3.8, -HW.z), vec3f(0.50, 0.68, 0.98) * 38.0, vec3f(0.0, 0.0, 1.0)); }
`;
