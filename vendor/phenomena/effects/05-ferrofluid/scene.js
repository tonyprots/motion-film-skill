/** Scene description: a shallow steel dish, two magnets under it, and a pole plate whose pins sit on a hexagonal grid. Shared by solver, mesh builder and renderer. Units: cm. */
export const SCENE_FIELDS = { magA: 'vec4f', magB: 'vec4f', coil: 'f32', depth: 'f32', splay: 'f32', order: 'f32', pitch: 'f32', turn: 'f32' };
export const DISH = { radius: 5.0, rim: 0.6, table: -0.42 };
export const sceneWGSL = /* wgsl */`
fn substrate(p: vec2f) -> f32 { let r = length(p); return ${DISH.rim} * smoothstep(4.95, 5.42, r) - 1.6 * smoothstep(5.50, 5.82, r); }
fn wettable(p: vec2f) -> f32 { return select(0.0, 1.0, length(p) < 5.36); }
fn magnetH(X: vec3f) -> vec3f { let a = X - vec3f(scene.magA.x, -scene.depth, scene.magA.y); let b = X - vec3f(scene.magB.x, -scene.depth, scene.magB.y); let d2 = scene.depth * scene.depth;
  let la = dot(a, a); let lb = dot(b, b); return scene.magA.z * d2 * a / (la * sqrt(la)) + scene.magB.z * d2 * b / (lb * sqrt(lb)) + vec3f(0.0, scene.coil, 0.0); }
// Pole plate: +1 above each pin of a hexagonal grid with the given pitch, -0.5 between them. It only biases where spikes nucleate.
fn pins(p0: vec2f) -> f32 { let c = cos(scene.turn); let s = sin(scene.turn); let p = vec2f(c * p0.x + s * p0.y, c * p0.y - s * p0.x) * 7.2551974 / scene.pitch;
  return (cos(p.x) + cos(0.5 * p.x + 0.8660254 * p.y) + cos(0.5 * p.x - 0.8660254 * p.y)) / 3.0; }
fn appliedField(X: vec3f, p: vec2f) -> f32 { return (1.0 + scene.order * pins(p)) * length(magnetH(X)); }
// Field lines fan out of the magnets. The fan must never converge faster than 1/thickness, hence the slow falloff.
fn growthDir(p: vec2f) -> vec3f { let H = magnetH(vec3f(p.x, 0.0, p.y)); let t = H.xz / H.y * scene.splay * (1.0 - smoothstep(2.6, 4.9, length(p))); return normalize(vec3f(t.x, 1.0, t.y)); }
`;
