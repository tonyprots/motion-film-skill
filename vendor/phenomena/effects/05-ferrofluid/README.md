# 05 Ferrofluid in a Magnetic Field
A shallow dish of black magnetic oil in front of one enormous red sun. The still pool mirrors the disc; as the field ramps up the surface becomes unstable and erupts into a hexagonal crown of spikes (the Rosensweig, or normal-field, instability). No spike is modelled or keyframed: they appear because magnetic traction beats gravity and surface tension. The surface is then ray traced as a nearly black mirror, so form is read through silhouettes, reflections of the sun and two slim strip lights.

**Run it**: `npm run dev`, then open `/effects/05-ferrofluid/`. **Render it**: `node tools/render.mjs 05 video`.

## How it works
**Surface.** The liquid is a layer of thickness `h` on a solid heightfield: `X(p) = (p.x, b(p), p.y) + h(p) D(p)`. `D` follows the applied field lines, so spikes splay outward as they do over a real magnet. All geometry (curvature, areas, distances) is measured on the embedded 3D surface.

**Pressure** (CGS units, just below the surface):

    p = rho g X.y  +  sigma kappa  -  M H_pv  -  (magnetic head from the applied field)  -  (thin-film term)

- `kappa` is the exact mean curvature from the first and second fundamental forms.
- `H_pv = ∫ M(x') (n'·D') (X - X')·D / |X - X'|^3 dA'` is the principal-value field of the magnetic surface charges, evaluated at the displaced surface. For small ripples it reduces to `2 pi M k h`, the destabilising term of Cowley and Rosensweig. The parameter `field` is `2 pi M^2 / (2 sqrt(rho g sigma))`, so 1 is the linear threshold where the applied field is at reference strength.
- The integral is a **multilevel summation**: eight mip levels of (position, charge), each contributing an annulus through a smooth partition of unity. That is several hundred texture taps per point, with no FFT periodicity and no flat-surface assumption.

**Motion.** Thickness follows `h_t = -(1/J) div Q`, and the flux follows a damped, inertial lubrication law `Q_t = -(h/rho) K grad p - (damping + 3 nu / h^2) Q`. `K` and `J` carry the metric of the sloped substrate. Capillarity is stiff (`k^4`), so every step solves a constant-coefficient implicit correction with a 2D FFT. A reduction pass then restores the volume.

**Order.** A pole plate with pins on a hexagonal grid modulates the applied field by a few percent (`order`, `pitch`). It decides where spikes nucleate, so the lattice grows without defects, and turning the plate makes the whole lattice follow. With `order` at 0 the pattern organises itself and is less regular.

**Rendering.** A cubic B-spline (C2) evaluates the surface on a render grid. A quadtree of bounding boxes over that grid is refitted every sub-frame and traversed per ray. The liquid is a smooth dielectric (`n = 1.75`, exact Fresnel) with up to five bounces; steel and slate use GGX visible-normal sampling.

**What is physical and what is not**
- Physical: the force balance, the instability and its wavelength, merging and splitting, self-reflection, Fresnel.
- Approximate: magnetisation points along `D` and its strength is a local fit (`chi`) instead of a solved magnetostatic problem. The charge on the dish floor is ignored. Momentum advection is ignored. The flow is depth averaged, so timing is plausible, not exact.
- Art-directed: the shape of the applied field, the pole plate, the strong tip gain `chi` that sharpens the spikes, the field ramps and the lights.

References: Cowley and Rosensweig (1967), *The interfacial stability of a ferromagnetic fluid*; Gollwitzer et al. (2009), [*The normal field instability under side-wall effects*](https://arxiv.org/abs/0904.3864); Huang and Michels (2020), [*Surface-Only Ferrofluids*](https://history.siggraph.org/?p=213846) (the inspiration for working on the surface only; that paper uses a boundary element method, this one does not); Heitz (2018), *Sampling the GGX Distribution of Visible Normals*.

## Shots
`crown` (5 s): the mirror breaks, the crown rises, the camera sinks until it stands against the sun. `lattice` (5 s): from above, hexagons punch through the reflected disc, then the lattice turns by about 29 degrees. `tip` (4 s): slow motion on the first spike.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `rosensweig.js` | Ferrofluid solver on any heightfield substrate | Yes (`core/gpu.js`, `core/wgsl/`, `fft2d.js`) |
| `fft2d.js` | 2D complex FFT on a storage buffer, N = 64 to 1024 | Yes (`core/gpu.js`) |
| `quadtree-surface.js` | Ray tracing of a dynamic grid surface with an implicit quadtree | Yes (`core/gpu.js`) |
| `scene.js` | Dish, magnets, pole plate, field direction | Scene specific |
| `effect.js` | Shots, lights, materials, composition | No |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `field` | Multiplies the directed field ramp | 0 to 1.8 | More, taller, denser spikes. No cost |
| `sigma` | Surface tension, dyn/cm | 12 to 60 | Low is finer and sharper, high is broad and round |
| `chi` | Extra magnetisation at tips | 0 to 4 | Pointed or blunt spikes |
| `gather` | Pull towards the magnets | 0 to 5 | Piles liquid up, can drain the rim |
| `damping` | Bulk friction, 1/s | 2 to 40 | Jiggle or honey |
| `splay` | How far spikes follow the field lines | 0 to 1.2 | Vertical spikes or a hedgehog |
| `fill` | Pool depth, cm (restarts) | 0.15 to 0.7 | Spike volume |
| `order` | Hexagonal bias of the pole plate | 0 to 0.2 | Regular lattice; 0 is self-organised |
| `pitch` | Pin spacing, cm | 0.8 to 1.5 | Spike spacing |
| `key`, `haze`, `side`, `front` | Sun, red haze, strip lights, front fill | see panel | Look only |

## Use it in your own project
```js
import { Gpu } from './core/gpu.js';
import { Rosensweig } from './effects/05-ferrofluid/rosensweig.js';

const gpu = await Gpu.create();
const uniforms = gpu.uniforms('MyScene', { magnet: 'vec2f' }, { magnet: [0, 0] });
const wgsl = /* wgsl */`
fn substrate(p: vec2f) -> f32 { return 0.0; }
fn wettable(p: vec2f) -> f32 { return select(0.0, 1.0, length(p) < 4.0); }
fn appliedField(X: vec3f, p: vec2f) -> f32 { let d = p - scene.magnet; return 1.6 * exp(-dot(d, d) * 0.15); }
fn growthDir(p: vec2f) -> vec3f { return vec3f(0.0, 1.0, 0.0); }`;
const sim = new Rosensweig(gpu, { N: 512, size: 10, scene: { wgsl, uniforms }, initial: '0.35' });

for (let i = 0; i < 480; i++) {
  uniforms.set({ magnet: [2 * Math.sin(i / 240), 0] });
  sim.step(1 / 240, { field: Math.min(1, i / 240) });
  if (i % 16 === 15) await gpu.sync();
}
// sim.height is an r32float texture with the thickness in centimetres
```
Convergence rule for `growthDir`: neighbouring directions must not converge faster than `1 / h`, otherwise the surface folds.

## Performance
Measured on a Radeon RX 9070 XT at 1920x1080 with `tools/render.mjs` on a shared machine, from a few frames per shot, simulation included.

| Quality | Sub-frames | Grid | Shot | ms/frame |
|---|---|---|---|---|
| preview | 1 | 512 | `crown`, `lattice` | 25 to 26 |
| high | 4 | 1024 | `crown` | 93 |
| cinematic | 16 | 1024 | `crown` | 723 |
| cinematic | 16 | 1024 | `lattice` | 1063 |
| cinematic | 16 | 1024 | `tip` | 362 to 396 |

Estimated GPU memory (computed from resource sizes, not measured): under 0.7 GB at cinematic. Turn down `gloss`, then `cells`, then `hz` and `grid` first.

## Limits and ideas
- One thickness value per point: droplets, pinch-off and overhangs beyond the fan of `D` are impossible.
- Extreme settings (high `field` and `chi` with low `sigma`) stay finite but crowd the spikes into ragged clumps.
- The mirror symmetry of the pole plate is visible from above; real lattices have defects.
- Defocused foreground highlights keep a little grain at 48 lens samples.
- Tips are rounded at about the grid scale (0.0125 cm at 1024).
- Volume is pulled back to its initial value a little each step, measured on the substrate, ignoring the divergence of `D`.
- Next: solve magnetisation self-consistently, add the dish's image charges, and let the plate translate as well as turn.
