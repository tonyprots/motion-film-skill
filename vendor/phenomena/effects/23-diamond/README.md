# 23 Diamond
A round brilliant lies on black slate, resting on its point and its girdle, and rolls slowly through a beam of light narrower than itself. All the light on the slate and on the far wall has passed through the stone: white facets close by, spectra further out where dispersion has had room to open. The second shot glides over the crown until the stone faces the lens. The inside of the stone is not sampled at random: because a brilliant is convex, its whole tree of reflections is one loop, summed directly.

**Run it**: `npm run dev`, then open `/effects/23-diamond/`. **Render it**: `node tools/render.mjs 23 video`.

## How it works
**1. The cut.** `brilliant()` builds 57 facet planes plus a small culet from the angles a cutter uses (crown 34.5°, pavilion 40.75°, table 57 %, star 52 %, lower halves 78 %), and closes them with a cylindrical girdle. Each facet is off by about 0.12°, as in a real stone, so flashes do not all fire together.

**2. The exact light tree.** At a wall a ray splits into a reflected and a refracted part. In a convex solid the refracted part can never come back in, so only one interior ray survives and the sum is a loop:

    L = Σ_j T_j (1 − F_j) · L_room(x_j, refract(v_j)),   T_{j+1} = T_j F_j

with exact dielectric Fresnel terms, up to 14 bounces, stopping when less than 0.8 % of the energy is left. There is no Russian roulette and no random choice of branch; the only things sampled are pixel, lens, shutter and wavelength (R₅ low-discrepancy sequence, 3 evenly spaced wavelengths per ray).

**3. Dispersion.** The index comes from the Sellmeier equation of diamond (n = 2.417 in yellow, about 0.044 between the B and G lines), evaluated per wavelength and turned into colour with the CIE matching functions. `fire = 1` is the real material.

**4. Caustics.** `GemCaustics` shoots about a million photons per sub-frame down the beam. Each has one wavelength, walks the same loop, and leaves its share of energy at every exit in one of two irradiance maps (floor and wall; fixed-point atomics, 1024²). The first 65 536 also store their flight as line segments, drawn additively with the 1/(w sin θ) weight of photon beams, which gives the faint fans in the haze.

**5. Slate and lens.** The slate is a dark diffuse layer under a rough dielectric coat (GGX visible normals); its reflections trace the stone again. Depth of field is ray traced. Where the lens blurs, more rays are spent, and a kernel a third of the blur circle wide removes the last of the sampling noise.

**6. The roll.** Resting on culet and girdle, the stone is a cone on a plane. Rolling without slipping about its apex, the spin is −Ω / cos(lie) for a lean travelling at Ω, which is what the pose uses.

**Physical**: geometry, refraction, Fresnel, dispersion, caustics, rolling. **Art-directed**: the arrangement of lamps and soft boxes, lamp glare on the outside of facets is removed and soft-box glare cut to 28 %, very bright samples are clamped, polarisation is ignored, haze and caustic strength are chosen by eye. Only the key beam casts caustics; the small lamps do not.

References: M. Tolkowsky, *Diamond Design* (1919); W. Jarosz et al., *Progressive Photon Beams* (2011); E. Heitz, *Sampling the GGX Distribution of Visible Normals* (2018); C. Wyman et al., *Simple Analytic Approximations to the CIE XYZ Color Matching Functions* (2013).

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `brilliant.js` | Facet planes from cutting angles; WGSL for entering, crossing and leaving the stone | Yes (`core/math.js`, `core/wgsl`) |
| `caustics.js` | Spectral photon tracing to floor and wall maps, light beams in haze | Yes (`core/gpu.js`, `brilliant.js`) |
| `effect.js` | Room, lamps, slate, lens, shots | No |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `fire` | Dispersion, 1 = diamond | 0 to 4 | Look only |
| `spin` | Roll speed of the lean, deg/s | −60 to 60 | Faster flashes |
| `crown`, `pavilion` | Cutting angles (rebuilds the stone) | 25 to 42, 36 to 46 | A shallow or deep pavilion leaks light and goes dark |
| `beamAz`, `beamEl` | Direction of the key beam | 0 to 360, 5 to 85 | Moves every caustic |
| `key`, `small` | Beam and lamp strength | 0 to 4 | Look only |
| `caustics` | Strength of light thrown by the stone | 0 to 4 | Look only |
| `haze` | Visibility of beams in air (off in `macro`) | 0 to 5 | Look only |
| `rough` | Slate roughness | 0.03 to 0.6 | High values need more rays |
| `bevel` | Width of the polished edge, in girdle radii | 0 to 0.03 | Look only |

## Use it in your own project
```js
import { Gpu } from './core/gpu.js';
import { Q } from './core/math.js';
import { brilliant, gemPose, GEM_FIELDS } from './effects/23-diamond/brilliant.js';
import { GemCaustics } from './effects/23-diamond/caustics.js';

const gpu = await Gpu.create();
const cut = brilliant({ pavilion: 40.75 });
const gem = gpu.uniforms('Gem', GEM_FIELDS, { planes: cut.planes });
const light = new GemCaustics(gpu, { gem, floor: [0, 0, 6] });       // floor at y = 0, 12 girdle radii wide

gem.set({ ...gemPose(Q, Q.axis([1, 0, 0], 0.6), [0, 1.5, 0]), fire: 1, bevel: 0.001, bounces: 14 });
light.update([{ dir: [0.3, -0.95, 0], angle: 0.008, color: [40, 38, 35] }]);
// light.map is an rgba16float 2-layer array: layer 0 = floor irradiance, layer 1 = wall.
// For the stone itself, include gemWgsl in a shader and follow `inside()` in effect.js, replacing `room()` with your scene.
gpu.flush();
```

## Performance
Radeon RX 9070 XT, 1920×1080 unless noted, measured with `tools/render.mjs`.

| Quality | Rays per pixel | hero | macro |
|---|---|---|---|
| preview, 1280×720 | 2 | 16 ms | 15 ms |
| cinematic | 112 to 192 | 720 to 1590 ms (shared GPU; lowest is the least contended) | 1120 to 1270 ms |

GPU memory is roughly 150 MB at 1080p for this effect's own buffers, targets and maps (estimate). No pre-roll. Turn down `spp` first, then `photons`.

## Limits and ideas
- One convex stone. Concave cuts, inclusions or two stones lighting each other need a general path tracer (`lib/pathtrace`).
- Reflections of the stone in the slate use fewer bounces and stay slightly grainy at preview quality.
- The smallest violet and red facets keep a trace of grain at 100 % zoom.
- Ideas: fluorescence, coloured stones (absorption along `g.t`), a setting that masks part of the pavilion.
