# 56 Golden Sky
Towering cumulus at sunset: a time-lapse over a mirror-still mountain lake that runs from gold through crimson to a blue, starlit night, and a flight down a canyon of cloud towers into the sun. The clouds are not thresholded noise. Each tower is grown from a hierarchy of rising thermals, turned into a signed-distance volume on the GPU, and relit from the current sun every sub-frame, so towers shade themselves, each other, the haze between them and the land below.

**Run it**: `npm run dev`, then open `/effects/56-golden-sky/`. **Render it**: `node tools/render.mjs 56 video`.

| Shot | What happens |
|---|---|
| `sunset` (5 s) | About an hour in five seconds. The sun slides out from behind the big tower, passes under the cloud base and sets; the last light climbs the tower, goes red and leaves; stars come out and the cabin's window is lit. |
| `canyon` (5 s) | A banking flight at 3.3 km, between towers, over a closed cloud deck, towards a 3.6 degree sun. |

## How it works
1. **Shape.** `growCumulus()` places a crowd of turrets, tallest in the middle; each is a stack of spheres that bud smaller spheres on their outside, twice. Thermals buried in others are dropped. A compute pass evaluates the smooth union `d = -k log(sum exp(-d_i / k))` in every voxel, with a per-tile bit mask of the thermals that can matter, clips it at a flat condensation level, and displaces it with 1300, 650 and 325 m billows.
2. **Detail.** The view ray sphere-traces the volume through clear air. Near the surface it adds billows from a tiling volume of round bumps (`1 - r^2` to the nearest cell point) at cell sizes from 280 m down to about 4 m, each fading out below the pixel footprint. A low-frequency mask turns part of the surface wispy.
3. **Light.** At half resolution, every voxel cone-marches the mipmapped density towards the sun (40 steps, to about 40 km) and towards five sky directions. Four more taps along the sun ray in the view march resolve self-shadowing of the small billows. Scattering uses octaves of ever more diffuse, less absorbed orders (Wrenninge et al.), a narrow forward lobe for the silver lining, a diffuse term for thick cloud and one bounce from neighbouring lit cloud, read from a blurred lit-density volume.
4. **Air.** The sky, the sun colour at each altitude and the aerial perspective come from `lib/env` (Hillaire's atmosphere). A second march through thin haze multiplies sunlight by the cloud volume's shadow and the terrain's shadow surface. That is what draws the shafts.
5. **Lake.** A 4096 x 4096 heightfield, a per-frame shadow surface, a distance-field islet with spruces and a cabin, and a water plane whose reflection ray runs the whole scene again. Ripples smaller than a pixel become roughness.

**Physical:** sky and sun colour, the reddening and the order in which altitudes lose the sun, cloud and terrain shadows, water Fresnel.
**Art-directed:** cloud growth is an animated shape, not a fluid simulation; phase weights are tuned by eye; the silver lining is doubled; the sun disc is 1.5 to 2.4 times its real size; exposure follows the sun; the blue fill at night stands in for moonlight, and a weaker blue fill cools the shaded side of the canyon.

References: S. Hillaire, *A Scalable and Production Ready Sky and Atmosphere Rendering Technique* (2020). A. Schneider, *The Real-time Volumetric Cloudscapes of Horizon: Zero Dawn* (2015). M. Wrenninge, C. Kulla, V. Lundqvist, *Oz: The Great and Volumetric* (2013). They were used from memory, not re-read for this piece.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `cloudscape.js` | Thermals, distance volume, light volumes, WGSL chunk `<cloudscape>` (`csMarch`, `csHaze`, `csSunShadow`) | Yes: `core/gpu.js`, `core/wgsl/`, `lib/env/atmosphere.js` |
| `lake.js` | Terrain, terrain shadow, islet, water normal | Partly: needs `<sky>`, `<materials>`, `<cloudscape>` and a `lake` uniform |
| `effect.js` | Casting of the clouds, cameras, sun path, grade | No |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `sunShift` | Degrees added to the shot's sun path | -8 to 25 | Whole mood |
| `sigma` | Extinction, 1/km | 8 to 120 | Low is slower and milky, high is crisp |
| `detail` | Size of the fine billows | 0 to 1.5 | Higher costs more steps |
| `wisps` | Share of soft, torn surface | 0 to 1 | Low looks like cauliflower |
| `silver` | Forward lobe | 0 to 4 | Rims near the sun |
| `ambient` | Sky fill in the clouds | 0 to 2 | Contrast |
| `haze` | Aerosol density multiplier | 0 to 4 | Shafts and depth |
| `turbidity` | Aerosol in the sky model | 0.3 to 6 | Warmth of the horizon |
| `cirrus` | High ice cloud | 0 to 1 | |
| `ripple` | Water slope | 0 to 1 | 0 is a perfect mirror |
| `snow` | Snow line, m | 0 to 3000 | |

## Use it in your own project
```js
import { Atmosphere, skyExposure } from '../../lib/env/index.js';
import { Cloudscape, growCumulus, thermals } from '../../effects/56-golden-sky/cloudscape.js';
import { rng } from '../../core/math.js';

const sky = new Atmosphere(gpu, { sunElevation: 9, sunAzimuth: 120 }).update();
const cs = new Cloudscape(gpu, { lo: [-9000, 0, -20000], hi: [9000, 8000, 0], size: [288, 128, 320] });
cs.setThermals(thermals(growCumulus(rng(4), { x: 0, z: -11000, base: 1500, top: 6500, radius: 2600 }))).bake().relight(sky.sunDir);
const draw = gpu.screen({ code: /* wgsl */`
  #include <view>
  #include <cloudscape>
  @group(0) @binding(0) var<uniform> view: View;
  fn csOccluder(p: vec3f) -> f32 { return 1.0; }   // sun visibility past your own geometry, p in metres
  @fragment fn fs(in: FsIn) -> @location(0) vec4f {
    var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, vec2f(0.5));
    let h = csMarch(r.o, r.d, 1e9, rand(&s), 2.0 * view.tanHalfFov / view.resolution.y, 1.0);
    let air = csHaze(r.o, r.d, mix(40000.0, min(h.dist, 40000.0), 1.0 - h.transmittance), rand(&s), 24);
    let c = (skyColor(r.o, r.d) * h.transmittance + h.radiance) * air.transmittance + air.inscatter;
    return vec4f(min(c * ${(2 ** skyExposure(9)).toFixed(3)}, vec3f(400.0)), 1.0);
  }` });
draw.full({ view, ...sky.binds, ...cs.binds }, target);   // every frame; bake() and relight() again only when shape or sun changes
```
The chunk uses bind groups 2 (sky) and 3 (clouds). At most 16384 thermals.

## Performance
Radeon RX 9070 XT, wall time from the render tool while other jobs shared the GPU.

| Quality | Resolution | Sub-frames | `sunset` | `canyon` |
|---|---|---|---|---|
| preview | 1280 x 720 | 1 | 29 ms | 25 ms |
| cinematic | 1920 x 1080 | 16 | 340-550 ms | 220-490 ms (1195 ms once, with the GPU busy) |

Estimated GPU memory for the largest textures and buffers: `sunset` about 250 MB (122 MB distance volume, 64 MB heightfield, about 32 MB light volumes, about 30 MB noise and sky tables), `canyon` about the same (166 MB distance volume). Turn down first: `size` of the cloud volume, `steps`, then `hazeSteps`. `sunset` rebuilds the volume every sub-frame, `canyon` once.

## Limits and ideas
- Growth and drift are kinematic. Close to a tower for more than a few seconds of time-lapse you would miss real overturning.
- One bounce between clouds, and a tuned multiple-scattering model: the deep shaded interiors are plausible, not measured.
- The cloud volume ends at its box. The canyon hides its far edge in haze; a higher camera would see it.
- The islet's trees are symmetrical distance fields that hold as silhouettes at about 145 m, not as close-ups.
- The night fill is a constant sky radiance without direction. A real moon as a second light volume would add shape.
