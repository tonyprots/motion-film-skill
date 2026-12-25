# 49 Silk Threads
A rope of crimson and gold silk draws itself into a knot; then the lay springs open and shows the golden core running through it. Every fibre is real geometry, 42,000 of them in the hero shot, laid into yarns, cords and rope around a simulated centreline. The interesting part is that the knot is not keyframed: two ends are pulled, and an elastic rod in contact with itself does the rest.

**Run it**: `npm run dev`, then open `/effects/49-silk-threads/`. **Render it**: `node tools/render.mjs 49 video`.

## How it works
**Rope (simulated).** The centreline is a position-based rod of 220 nodes on the CPU. It starts as Shastri's polynomial trefoil `(t^3 - 3t, t^4 - 4t^2, t^5 - 10t)` with its arms bent into straight tails. Each 1/60 s step runs 40 iterations of three constraints: fixed segment length, bending (a node is drawn towards the midpoint of its neighbours) and self-contact (two parts of the rope stay two radii apart). Contacting nodes then lose part of their relative sliding, a simple friction. The ends move outwards until the measured stretch reaches the tension limit, so the knot stops by itself when it is tight. A normal is parallel transported along the line, so it carries no twist of its own.

**Fibres (procedural).** A compute pass lays every fibre in the material coordinate `s` of the rope: fibre in yarn (19 per cord), yarn in cord, cord in rope (6 around 1), with the cords twisted against the rope. Fibres are attached to the material and travel with it through the knot. Where two parts of the rope press together, fibres are compressed up to the plane halfway between the centrelines, which gives flattened contacts without interpenetration. About 2 % are flyaways that arch out of the rope and settle as it tightens.

**Opening (art-directed).** The second shot is not a simulation. A Gaussian bulge lifts the cords off the core, removes part of their twist and fans each one out; a slow wave runs along them while the core slides through.

**Light.** Shading blends a resolved cylinder with a tinted anisotropic GGX lustre and a far-field Marschner lobe set (R, TT, TRT) that lets the backlight through. Four deep opacity maps from `lib/particles` give soft self-shadowing: key, rim and two moving samples of the room.

**Lens.** Blurring sixteen sheared cameras shows sixteen ghost copies of a thin fibre. Here every fibre gets its own lens sample per sub-frame and widens to the gap between its samples, losing the same amount of coverage.

References: Müller, Heidelberger, Hennix, Ratcliff (2007) *Position Based Dynamics*; Marschner et al. (2003) *Light Scattering from Human Hair Fibers*; Karis (2016) *Physically Based Hair Shading in Unreal*; Yuksel and Keyser (2008) *Deep Opacity Maps*; Shastri (1992) *Polynomial Representations of Knots*.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `rope-rod.js` | elastic rod with self-contact, overhand knot start shape | yes, no dependencies |
| `silk-rope.js` | GPU fibre generator around any centreline | yes, `core/gpu.js`, `core/wgsl/` |
| `silk-renderer.js` | silk shading, shadows, per-fibre lens | yes, with `lib/particles` |
| `backdrop.js` | out-of-focus dye house | yes, `core/` |
| `effect.js` | shots, light, palette | scene |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `key`, `rim`, `fill` | front light, backlight, room | 0 - 4 | mood; free |
| `thread` | filament thickness | 0.4 - 3 | fine silk to coarse yarn |
| `sheen` | strength of the lustre | 0 - 12 | matte cotton to satin |
| `rough` | width of the lustre | 0.12 - 0.8 | sharp to soft bands |
| `lay` | twist, radians per unit length | 0 - 7 | parallel hank to hard-laid rope |
| `loosen` | loose fibres and flyaways | 0 - 4 | clean to frayed |
| `pull` | speed at which the ends are drawn | 0 - 2 | 0 keeps the loop open |
| `bloom` | how far the lay opens (second shot) | 0 - 2 | closed rope to wide cage |

## Use it in your own project
```js
import { LightRig } from '../../lib/particles/index.js';
import { RopeRod, overhand } from './rope-rod.js';
import { SilkRope } from './silk-rope.js';
import { SilkRenderer } from './silk-renderer.js';
const rod = new RopeRod({ radius: 0.24, path: overhand({ size: 0.9, tail: 4 }) }), strands = 42000, points = 72;
const rope = new SilkRope(gpu, { strands, points, nodes: rod.n }), rig = new LightRig(gpu, { size: 2048, layers: 8, lights: 1 });
const silk = new SilkRenderer(gpu, { width, height, points, rig, material: `
fn silkMaterial(s: u32, u: f32) -> Fibre { return Fibre(vec3f(0.55, 0.02, 0.015), 0.3, 5.0, 0.65, 0.8, 0.0, vec3f(0.0)); }` }).set({ pts: rope.pts, strands });
rig.set({ radius: 2.6, span: 1.4, contact: 0.006, lights: [{ position: [4.6, 3.6, 2.6], color: [11, 8.8, 6.4], size: 0.45 }] });
// every step
rod.step(1 / 60, { pull: 0.8 });
// every frame; `view` is the host's View uniform, `target` an rgba16float texture that is composited over
rope.setLine(rod.pack(), rod.contacts());
rope.update({ time, seg: rod.seg, start: rod.length / 2 - 8, end: rod.length / 2 + 8, reach: 2.2, radius: 0.0011, cord: 0.08, lay: 3.2, turn: 0, loosen: 1.5, slack: 0.5, bloom: 0, bloomAt: 0, bloomWidth: 1, unwind: 0, draw: 0 });
rig.update({ view, casters: [silk] }); silk.render({ target, view });
```
`setLine` submits pending work first, because buffer writes land before recorded commands. Do not set `lens: 'global'` in the host: the renderer has its own lens.

## Performance
Measured with `tools/render.mjs` on a Radeon RX 9070 XT that other jobs were also using; one frame including simulation.

| Quality | Resolution | `knot` ms/frame | `open` ms/frame |
|---|---|---|---|
| cinematic (16 sub-frames) | 1920x1080 | 1110 - 1280 | 350 - 490 |
| high (6 sub-frames) | 1920x1080 | 440 | not measured |
| preview (1 sub-frame, 16,000 fibres) | 1280x720 | 35 | 26 |

GPU memory, estimated from buffer sizes: about 0.6 GB, more than half of it opacity maps. Turn down first: `strands`, then `subframes`, then `shadow`.

## Limits and ideas
- Fibres follow the rod kinematically; they do not collide with each other, and flyaways can pass through a neighbouring cord.
- The rod has no torsion, so pulling does not make the rope spin or kink, and friction is a damping rule, not a Coulomb solver.
- The opening of the lay is animated, not simulated.
- Very strong defocus still shows faint streaks at 16 sub-frames.
- Ideas: torsion with a Cosserat rod, cords as separate rods, snapping fibres at high tension.
