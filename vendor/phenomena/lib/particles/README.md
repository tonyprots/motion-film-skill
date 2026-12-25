# lib/particles

Sorting, neighbour search and four particle renderers for raw WebGPU. No dependencies, no subgroups, no f16.

| Need | Use |
| --- | --- |
| scan / sort / neighbours on the GPU | `PrefixSum`, `RadixSort`, `NeighborGrid` |
| millions of glowing points, sparks, stars, bokeh | `PointRenderer` |
| lit opaque grains, beads, droplets, pebbles | `SphereRenderer` |
| smoke, dust, steam that shadows itself | `PuffRenderer` |
| hair, silk, thread, grass, wires | `StrandRenderer` |
| lights and shadows shared by the last three | `LightRig` |

```js
import { PrefixSum, RadixSort, NeighborGrid, PointRenderer, LightRig, StrandRenderer, SphereRenderer, PuffRenderer } from '../../lib/particles/index.js';
```

All classes take `gpu` first, record into the current encoder, and have `.destroy()`. `view` is the host's View uniform. `target` is always `rgba16float` and is added to or composited over, never cleared. Depth is `depth32float`, 0 near, 1 far. Your WGSL hooks put their bindings in `@group(1)`; `binds` maps binding names to resources. `<hash>` is already included in every hook, `<view>` too in point hooks: do not include them again.

## Primitives

```js
const scan = new PrefixSum(gpu, capacity);  scan.run(buffer, n);          // exclusive, in place, u32
const sort = new RadixSort(gpu, capacity);  sort.run(keys, values, n, { bits: 32, shift: 0 }); // stable, ascending, in place
```

For a total, scan `n + 1` elements with element n set to 0. `bits` must be a multiple of 4; fewer bits is proportionally faster.

```js
const grid = new NeighborGrid(gpu, { capacity: 1e6, radius: 0.02, min: [-1, 0, -1], max: [1, 2, 1] }); // dense
const hash = new NeighborGrid(gpu, { capacity: 1e6, radius: 0.02 });                                    // unbounded, optional tableBits
grid.build(positions, count, { stride: 4, offset: 0 });   // floats; xyz at offset, a 4th float is carried along
grid.reorder(velocity, velocitySorted, 16);               // dst[k] = src[order[k]], bytes per element

const density = gpu.kernel({ code: `
${grid.wgsl(1)}
@group(0) @binding(0) var<storage, read_write> rho: array<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= gridU.count) { return; }
  var sum = 0.0;
  ${grid.loop('gridPos[g.x].xyz', `let w = gridU.r2 - r2; sum += w * w * w;`)}
  rho[gridOrder[g.x]] = sum;
}` });
density.over({ rho, ...grid.binds }, count);
```

Inside a loop body: `j` original index, `k` sorted index, `q` neighbour (vec4f), `d = x - q.xyz`, `r2`. The particle itself is visited (`j == self`). `continue` works. Iterate in sorted order, as above, for cache coherence. Buffers: `.order`, `.sorted`, `.starts`. `.setRadius(r)`: a hash grid takes any radius, a dense grid only one that needs no more cells than it was built with. Particles outside a dense box are clamped into border cells.

## PointRenderer

```js
const dust = new PointRenderer(gpu, { width, height, heroCapacity: 131072, code: `
@group(1) @binding(0) var<storage, read> p: array<vec4f>;
fn point(i: u32) -> Point { var o: Point; o.pos = p[i].xyz; o.color = vec3f(1.0, 0.6, 0.2) * 0.05; return o; }` });
dust.render({ target, view, depth, binds: { p }, count: 8e6, blades: 7, catEye: 0.4 });
```

`struct Point { pos: vec3f, radius: f32, color: vec3f, vel: vec3f }`. `color` is the point's **total flux**, as the pixel sum at 1080p; it is rescaled so brightness does not depend on resolution. `radius` (m) enlarges the disc, `vel` (m/s) is used by `shutter`. Zero colour skips a point.

| option | default | |
| --- | --- | --- |
| `gain` | 1 | flux multiplier |
| `refDistance` | 0 | > 0: 1/d² falloff, flux as given at this distance |
| `aperture`, `focus` | from view | lens radius and focus distance, m |
| `shutter` | 0 | seconds of streak along `vel`; use the length of **one sub-frame** |
| `taps`, `maxTaps` | 12, 48 | lens samples per dim blurred point |
| `detail` | 5 | minimum blur radius in pyramid pixels; higher is crisper and slower |
| `heroThreshold` | 0.02 | discs with more radiance than this are drawn analytically |
| `maxCoc` | 0.12 | blur clamp, fraction of height |
| `filter` | `'bilinear'` | or `'bspline'` (3x3, steadier without sub-frames) |
| `blades`, `bladeAngle`, `bladeRound` | 0, 0, 0.15 | aperture polygon, 0 = circle |
| `rim` | 0 | -1..1, bright or soft disc edge |
| `catEye` | 0 | 0..1 mechanical vignetting |
| `squeeze` | 1 | > 1 anamorphic ovals |
| `first`, `chunk` | 0, 8388608 | range start, points per dispatch |

`await dust.heroCount()` reports how many discs were analytic. If it exceeds `heroCapacity`, the rest are sampled: raise one or the threshold.

**Do not combine with `lens: 'global'`**: there the host moves the lens and sets `view.aperture` to 0. Render points in an effect without it, or pass `aperture` yourself knowing both blurs add.

## LightRig

One deep opacity map per light. Everything that casts, casts into the same maps, so threads shadow smoke and grains.

```js
const rig = new LightRig(gpu, { size: 2048, layers: 8, lights: 3 });  // layers 8 or 16, up to 6 lights
rig.set({ center: [0, 0, 0], radius: 2, span: 1.6, contact: 0.006, soft: 1.2, lights: [
  { position: [-4, 4, 1], color: [13, 11, 8], size: 0.5 },       // irradiance at `center` (or at refDistance), source radius
  { dir: [0.3, 1, 0.2], color: [2, 2, 2.4], angle: 0.01 },       // dir points toward the light
  { dome: (d) => [0.05, 0.07, 0.1 + 0.1 * d[1]] },               // radiance from direction d, one direction per sub-frame
] });
strands.set({ ... }); grains.set({ ... });                       // what to draw, before update
rig.update({ view, casters: [strands, grains, smoke] });         // once per sub-frame
```

`radius` must bound all casters. Positional lights must lie outside that sphere. Several dome entries each carry the full sky: divide by their number. `span` is the depth resolved behind the first hit, `contact` the first layer's thickness.

Receiving shadows in your own shader (3 bindings):

```js
const floor = gpu.raster({ code: `
#include <view>
@group(0) @binding(0) var<uniform> view: View;
${rig.wgsl(0, 1)}
...
for (var l = 0u; l < rigU.count; l++) { c += albedo / 3.14159 * rigColor(l, p) * max(dot(n, rigDirTo(l, p)), 0.0) * rigTransmittance(l, p, 0.0, rnd); }` });
floor.draw(pass, { view, ...rig.binds }, 3);
```

WGSL: `rigDirTo(l, p)`, `rigColor(l, p)` (unshadowed irradiance), `rigTau(l, p, bias, rnd)`, `rigTransmittance(l, p, bias, rnd)`, `rigProject(l, p)`; `rigU.color[l].w > 0.5` marks a dome. `bias` is in metres.

Custom casters implement `castDepth(pass, rig, B)` and `castTau(pass, rig, B)`, using `rig.casterPipelines(src, label)` with `rigVertex(p)`, `rigStack(fragPos, tau)` or `rigStackSoft(fragPos, tau, halfDepth)`. `strands.js` is the shortest example.

## StrandRenderer

```js
const hair = new StrandRenderer(gpu, { width, height, points: 96, rig, subdivide: 2, shadowSubdivide: 1, code: `
${strandBuffer(96)}
fn strandMaterial(s: u32, u: f32, p: vec3f) -> Fibre { return Fibre(vec3f(0.4, 0.2, 0.08), 0.3, 1.0, 0.0, 0.7, 0.0, vec3f(0.0)); }` });
hair.set({ strands: 40000, binds: { pts } });      // also first, widthScale, opacity, minPx, round
rig.update({ view, casters: [hair] });
hair.render({ target, view, depth });              // tests and writes depth; depthLoad: false ignores old depth
```

Hooks: `strandPoint(s, i) -> vec4f(xyz, radius)`, `strandMaterial(s, u, p) -> Fibre`. A missing hook gets its default: `strandBuffer(points)` (binding 0, `pts`, vec4f per point, strand after strand) and `strandMaterialDefault`. Radius 0 hides a strand.

`struct Fibre { color, rough, sheen, yarn, scatter, ply, emission }`: `yarn` 0 = hair (Marschner), 1 = lit cylinder with anisotropic highlight; `ply` = twist in radians along the strand, 0 = none; `scatter` 0..1 = light scattered by neighbours. `FIBRE_BSDF` exports the reflectance WGSL (`hairBsdf`, `aniso`); it needs `STRAND_STRUCT`.

`subdivide` smooths curves (2 to 6 for close-ups); `shadowSubdivide` does the same for shadow maps.

## SphereRenderer

```js
const beads = new SphereRenderer(gpu, { width, height, rig, code: '' });   // default hook reads `grains`: vec4f(xyz, radius)
beads.set({ count, binds: { grains }, aoRadius: 0.03 });                   // also first, radiusScale, ao, aoSamples
rig.update({ view, casters: [beads] });
beads.render({ target, view, depth });                                     // depth is required
```

Hooks, all optional: `grain(i) -> Grain { pos, radius, axes, rot }` (`axes` scales the ellipsoid, `rot` is a quaternion), `grainMaterial(i, p, n, local) -> Surface { albedo, rough, metal, normal, emission }`, `grainEnv(d, rough) -> vec3f` (specular reflection; dome lights are diffuse only). `aoRadius` 0 means three radii.

## PuffRenderer

```js
const smoke = new PuffRenderer(gpu, { capacity: 90000, rig, octaves: 5, code: `
@group(1) @binding(0) var<storage, read> s: array<vec4f>;
fn puff(i: u32) -> Puff { var o: Puff; o.pos = s[i].xyz; o.radius = s[i].w; o.albedo = vec3f(0.95); o.density = 0.8; o.seed = i; return o; }` });
smoke.set({ count, binds: { s } });
rig.update({ view, casters: [smoke] });
smoke.render({ target, view, depth });     // after opaque things; depth is read, not written
```

`struct Puff { pos, radius, albedo, density, emission, angle, seed }`. `density` is optical depth through the centre. Keep `seed` attached to the particle, not to its slot, or the texture will flicker. `set` options: `g` .45, `back` -.15, `backMix` .35 (two-lobe phase), `softness` 1 (fade at surfaces), `shadow` 1, `detail` 1 (noise erosion), `sortBits` 20, `minAlpha` .002.

## How it works

- **Scan**: reduce-then-scan, blocks of 1024. **Sort**: LSD radix, 4 bits per pass; blocks are pre-sorted locally so scatter writes are coherent (Satish, Harris, Garland 2009).
- **Grid**: count, scan, stable sort (after Green 2008). Order inside a cell comes from the sort, not from atomics, so results repeat exactly. Dense queries walk 9 merged rows, hash queries 27 cells with a check against collisions.
- **Points**: splats go to 64-bit fixed point (two u32 atomics with carry), so nothing saturates and the sum is order independent; rounding is stochastic, so very dim points are unbiased. Blurred dim points take stratified lens samples in a pyramid level matched to the blur. Bright ones, where sampling would show, are rasterised as exact aperture shapes in index order.
- **Shadows**: deep opacity maps (Yuksel, Keyser 2008): depth of the first hit, then optical depth in layers that follow it. Penumbrae and sky occlusion are integrated over the host's sub-frames.
- **Strands**: ribbons never go below about one pixel; missing width becomes stochastic 4x MSAA coverage. Hair uses Karis' 2016 fit of Marschner et al. 2003; yarn uses anisotropic GGX.
- **Spheres**: ray-traced impostors into a visibility buffer, then one lighting pass per visible pixel.
- **Puffs**: lit once per particle, depth sorted, blended back to front, with octave multiple scattering (Wrenninge et al. 2013).

@@NUMBERS@@
