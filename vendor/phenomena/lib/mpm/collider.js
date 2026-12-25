/**
 * lib/mpm/collider.js — boundary conditions. A collider is WGSL supplied by the caller:
 *   fn colliderSDF(p: vec3f) -> f32                      signed distance, metres, negative inside
 *   fn colliderBC(p: vec3f, n: vec3f) -> MpmBC           optional: velocity of the surface, friction, mode (MPM_STICKY | MPM_SLIP | MPM_SEPARATE)
 * Both may read `mpm.time` and, when `uniforms` is given, `col.<field>`.
 */
export const colliderCommon = /* wgsl */`
const MPM_STICKY = 0u; const MPM_SLIP = 1u; const MPM_SEPARATE = 2u; const MPM_OPEN = 3u;
struct MpmBC { vel: vec3f, friction: f32, mode: u32 }
// Relative velocity projection with Coulomb friction. n points out of the solid.
fn applyBC(v: vec3f, n: vec3f, bc: MpmBC) -> vec3f {
  if (bc.mode == MPM_STICKY) { return bc.vel; }
  let r = v - bc.vel; let vn = dot(r, n); if (bc.mode == MPM_SEPARATE && vn >= 0.0) { return v; }
  let vt = r - vn * n; let l = length(vt); let k = max(0.0, 1.0 - bc.friction * max(-vn, 0.0) / max(l, 1e-9)); return bc.vel + vt * k;
}
`;
export function colliderWGSL(c) {
  if (!c) return { decl: '', has: false };
  const w = c.wgsl; if (!/fn\s+colliderSDF\s*\(/.test(w)) throw new Error('MPM collider needs fn colliderSDF(p: vec3f) -> f32');
  return { has: true, decl: `${c.uniforms ? c.uniforms.wgsl + `@group(1) @binding(0) var<uniform> col: ${c.uniforms.name};` : ''}
${w}
${/fn\s+colliderBC\s*\(/.test(w) ? '' : `fn colliderBC(p: vec3f, n: vec3f) -> MpmBC { return MpmBC(vec3f(0.0), ${(c.friction ?? 0.5).toFixed(4)}, ${{ sticky: 0, slip: 1, separate: 2 }[c.mode ?? 'separate']}u); }`}
fn colliderNormal(p: vec3f, h: f32) -> vec3f { let k = vec2f(1.0, -1.0); return normalize(k.xyy * colliderSDF(p + k.xyy * h) + k.yyx * colliderSDF(p + k.yyx * h) + k.yxy * colliderSDF(p + k.yxy * h) + k.xxx * colliderSDF(p + k.xxx * h) + vec3f(1e-12)); }
` };
}
