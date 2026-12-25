# 41 Black Hole Accretion Disk
A spinning black hole seen through its own warped light. Every pixel integrates a photon path through the exact Kerr metric, so the shadow, the flattened prograde side, the photon ring, the image of the disk's far side lifted over the top and the Einstein ring drawn out of the Milky Way are all results, not drawings. The gas is not animated noise either: a 3D transport simulation stirs clumps into a differentially rotating disk and lets the orbital shear wind them into filaments and dark lanes.

**Run it**: `npm run dev`, then open `/effects/41-black-hole/`. **Render it**: `node tools/render.mjs 41 video`.

| Shot | Length | What it shows |
|---|---|---|
| `hero` | 5 s | Push-in. A flare on the inner disk is first seen twice (directly, and mirrored under the shadow), then brightens as it swings towards us. |
| `limb` | 4 s | Long lens on the approaching side. The camera rises out of the disk plane and the edge-on line opens into a plain of gas. |
| `descent` | 5 s | From above, falling and turning until the shadow fills the frame. |

## How it works
Units are G = c = M = 1. One time unit is GM/c³.

**1. Photons.** In Cartesian Kerr–Schild coordinates the metric is `g = η + f l⊗l`, regular at the horizon and on the axis. A photon with unit energy at infinity obeys

```
H  = ( p·p − 1 − f L² ) / 2 = 0,      L = 1 + l·p
x' = p − f L l,                       p' = ½ L² ∇f + f L ∇(l·p)
```

Both gradients are analytic. The integrator is RK4, with a step proportional to the distance from the horizon and refined inside the disk. A camera ray is the time reverse of the arriving light, and time reversal flips the spin, so the tracer runs with `−a`. A double-precision JavaScript port of the integrator, with the same step rule outside the disk, was checked against the analytic critical impact parameters in the equatorial plane:

| a | prograde edge: traced / exact | retrograde edge: traced / exact |
|---|---|---|
| 0 | 5.1962 / 5.1962 (√27) | 5.1962 / 5.1962 |
| 0.7 | 3.5568 / 3.5568 | 6.4904 / 6.4903 |
| 0.98 | 2.3602 / 2.3600 | 6.9667 / 6.9666 |

**2. Gas.** `DiskSim` stores density, heat and flare gas on a (φ, ln r, z/H) grid of 2048 × 1024 × 32 cells. Each step:
- builds a solenoidal eddy field and a source of clumps from noise that co-rotates with the gas;
- advects semi-Lagrangian, with Catmull–Rom interpolation in φ and ln r, through `Ω = 1/(r^1.5 + a)` plus the eddies;
- relaxes towards the source over several radians of orbit, and lets gas fall in inside the ISCO.

The disk is pre-evolved for about 1600 time units. A radial sweep then stores how much inner-disk light reaches each cell. Between fixed steps the renderer rotates the lookup by the leftover time, so slow motion stays smooth.

**3. Light from the gas.** Emission and absorption are marched along the curved ray. Temperature follows a Shakura–Sunyaev profile, modulated by the simulated heat. The shift `g = E_obs/E_em` uses the photon's conserved angular momentum λ: `g = 1 / (uᵗ (1 − Ωλ))`. It moves the blackbody temperature and scales radiance as `g⁴`. Light delay is included: each sample is rotated back by the ray's travel time.

**4. Sky.** The diffuse Milky Way is baked once to a map with mips. Stars are analytic points, drawn with a Gaussian whose covariance is the pixel footprint pushed through the lens map (`dpdx`/`dpdy` of the escape direction). They stay sharp, brighten with magnification and stretch into arcs only near the Einstein ring.

**Physical**: geodesics, ISCO, orbital speed, redshift and beaming formula, light delay.
**Art-directed**: Doppler beaming is raised to the power 0.6 (`doppler`; 1 is physical). Temperatures are thousands, not millions, of kelvin so the disk has visible colour. The turbulence is kinematic: there is no pressure, magnetic field or back-reaction. Third and higher disk images are dimmed to 8% because they are thinner than a pixel. A little procedural detail is added below the grid scale for nearby gas. The camera is treated as a flat-space observer in Kerr–Schild coordinates, which is a good approximation at the distances used here but not near the horizon.

References: Bardeen, Press & Teukolsky (1972), *Rotating Black Holes: Locally Nonrotating Frames, Energy Extraction, and Scalar Synchrotron Radiation*. Shakura & Sunyaev (1973), *Black Holes in Binary Systems. Observational Appearance*. Visser (2007), *The Kerr spacetime: A brief introduction*. James, von Tunzelmann, Franklin & Thorne (2015), *Gravitational lensing by spinning black holes in astrophysics, and in the movie Interstellar*.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `kerr.js` | WGSL chunk: Kerr geodesic tracer, redshift, orbital speed. JS: `isco(a)` | Yes, no dependencies |
| `disk-sim.js` | `DiskSim`: sheared turbulent gas transport and light sweep | Yes (`core/gpu.js`, `noise` chunk) |
| `sky.js` | `bakeSky` and `starLayer`: Milky Way and lensing-aware stars | Yes (`core/gpu.js`, `noise` and `color` chunks) |
| `effect.js` | Emission model, shots, parameters | The scene |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `temperature` | Inner disk colour temperature, K. Exposure is normalised to it | 2500–16000 | Ember red to blue-white |
| `brightness` | Disk radiance | 0.1–12 | |
| `density` | Optical density | 0.5–90 | Low values make the disk a transparent veil |
| `spin` | a/M, rebuilds the scene | 0–0.98 | Flattens the shadow, moves the inner edge inwards |
| `opening` | Disk half-thickness H/r | 0.03–0.25 | Thicker disks are softer |
| `turbulence` | Eddy speed relative to the orbit | 0–0.2 | Low: grooves like a record. High: cloud |
| `clumping` | Contrast of the injected gas | 0–2 | |
| `rate` | GM/c³ per second | 0–30 | Each simulation step covers 0.5 units, so cost grows with it |
| `doppler` | Beaming exponent | 0–1 | 1 is physical, strongly one-sided |
| `scatter` | Inner light scattered by outer clouds | 0–4 | |
| `flare` | Hot-spot strength (`hero` only) | 0–4 | |
| `starlight` | Sky brightness | 0–4 | |

## Use it in your own project
```js
import { Gpu } from './core/gpu.js';
import { kerr, isco } from './effects/41-black-hole/kerr.js';

const gpu = await Gpu.create();
// `view` is the camera uniform block, gpu.uniforms('View', VIEW_FIELDS) from core/wgsl/view.js; `target` is an rgba16float Tex
const P = gpu.uniforms('P', { spin: 'f32', rIn: 'f32' }, { spin: 0.9, rIn: isco(0.9) });
const pass = gpu.screen({ targets: ['rgba16float'], code: /* wgsl */`
  #include <view>
  ${P.wgsl}
  @group(0) @binding(0) var<uniform> view: View;
  @group(0) @binding(1) var<uniform> p: P;
  // the medium: a thin slab of glowing gas between the ISCO and r = 20
  fn kerrMaxStep(x: vec3f, r: f32) -> f32 { let d = abs(x.y) - 0.1; if (d > 0.0) { return max(d * 0.7, 0.05); } return -0.05; }
  fn kerrMedium(x: vec3f, r: f32, lambda: f32, ds: f32, delay: f32) -> vec4f {
    if (r < p.rIn || r > 20.0) { return vec4f(0.0); }
    let g = kerrShift(r, p.spin, lambda);
    return vec4f(vec3f(1.0, 0.6, 0.3) * pow(g, 4.0) * 30.0 / (r * r), 8.0 * ds);
  }
  ${kerr}
  @fragment fn fs(in: FsIn) -> @location(0) vec4f {
    let ray = cameraRay(view, in.uv, vec2f(0.5));
    let t = kerrTrace(ray.o, ray.d, p.spin, 1.0, 400, 3000.0);
    return vec4f(t.color + t.transmittance * vec3f(0.01, 0.012, 0.02) * (0.5 + 0.5 * t.dir.y), 1.0); // t.dir: escape direction, look up any sky with it
  }` });
pass.full({ view, p: P }, target);
gpu.flush();
```
`DiskSim` usage is in the header of `disk-sim.js`; `effect.js` shows the lookup with `diskCoord`.

## Performance
Radeon RX 9070 XT, from the render tool while other jobs shared the GPU, so treat these as upper bounds.

| Quality | Resolution | Sub-frames | Disk grid | ms/frame |
|---|---|---|---|---|
| preview | 1280×720 | 1 | 1024×256×16 | 23 (`hero`) |
| high | 1920×1080 | 4 | 2048×512×24 | 87 (`hero`) |
| cinematic | 1920×1080 | 20 | 2048×1024×32 | 325 `hero`, 814 `limb`, 393 `descent` |

GPU memory, estimated from texture sizes: about 1.4 GB cinematic, 0.6 GB high, 0.15 GB preview. Turn down first: `radial` and `layers` (memory), then `stride` upwards (march cost), then `subframes`.

## Limits and ideas
- The turbulence is kinematic. A shallow-water or MHD solve on the same grid would add true spiral shocks.
- The 3D texture limit (2048) caps the azimuthal resolution. Very close to the gas the image leans on procedural detail and looks soft.
- The view of the sky ignores gravitational blueshift and the camera's own motion (aberration).
- The hair-thin second-order ring still shows slight grain where it is narrower than a pixel.
- Ideas: polar jets, a star torn into a tidal stream, polarisation, a proper observer tetrad for a fall through the horizon.
