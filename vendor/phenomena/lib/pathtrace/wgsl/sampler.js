/** Owen-scrambled Sobol (0,2)-sequence, padded per dimension pair with shuffled indices (Burley 2020; hash constants after Vegdahl). */
export const sampler = /* wgsl */`
#include <hash>
var<private> ptIdx: u32; var<private> ptSeed: u32; var<private> ptDim: u32;
fn ptLK(x0: u32, seed: u32) -> u32 { var x = x0; x ^= x * 0x3d20adeau; x += seed; x *= (seed >> 16u) | 1u; x ^= x * 0x05526c56u; x ^= x * 0x53a22864u; return x; }
fn ptBegin(pixelSeed: u32, index: u32) { ptSeed = pixelSeed; ptIdx = reverseBits(index); ptDim = 0u; }
fn ptRand2() -> vec2f {
  let h = pcg(ptSeed ^ (ptDim * 0x9E3779B9u)); ptDim++;
  let i = reverseBits(ptLK(ptIdx, h));
  var y = i; y ^= (y >> 16u) & 0xFFFFu; y ^= (y >> 8u) & 0x00FF00FFu; y ^= (y >> 4u) & 0x0F0F0F0Fu; y ^= (y >> 2u) & 0x33333333u; y ^= (y >> 1u) & 0x55555555u;
  let a = reverseBits(ptLK(i, h * 0x2C1B3C6Du + 0x297A2D39u)); let b = reverseBits(ptLK(y, h * 0x1B56C4E9u + 0x6F1D4C2Bu));
  return vec2f(f32(a >> 8u), f32(b >> 8u)) * (1.0 / 16777216.0);
}
`;
