# lib/env: lighting environments
Physical sky, volumetric clouds, a studio/HDRI generator with 15 presets, complete image-based lighting (GGX mips, SH9, importance sampling) and ten footprint-filtered procedural materials. Everything is generated on the GPU, no assets.

**See it**: `node tools/render.mjs lib/env/demo still --shot vista --quality cinematic` (shots: `vista`, `daycycle`, `presets`, `turntable`, `materials`, `macro`, `validate`). `lib/env/demo/snippet/` is the quick start below as a runnable effect.

## Quick start
```js
import { createEnvironment, keyLight } from '../../lib/env/index.js';   // importing registers the WGSL chunks

const env = createEnvironment(gpu, 'windowLoft', { rotation: 20 });      // prefiltered map + SH + CDF, ready to bind
const draw = gpu.screen({ code: /* wgsl */`
  #include <view>
  #include <surface>
  #include <intersect>
  @group(0) @binding(0) var<uniform> view: View;                         // your own bindings stay in group 0
  @fragment fn fs(in: FsIn) -> @location(0) vec4f {
    let r = cameraRay(view, in.uv, vec2f(0.5)); let pixel = 2.0 * view.tanHalfFov / view.resolution.y;
    let hp = -r.o.y / r.d.y; let v = -r.d;                               // ground plane y = 0
    if (hp > 0.0 && hp < 30.0) {
      let p = r.o + r.d * hp;
      let s = matAsphalt(p, vec3f(0.0, 1.0, 0.0), matFootprint(hp, pixel, v.y), 0.7);
      return vec4f(surfaceEnv(s, v), 1.0);
    }
    return vec4f(envSample(r.d, 1.5), 1.0);                              // slightly defocused background
  }` });
draw.full({ view, ...env.binds }, target);
```
Conventions: metres, +Y up, linear HDR. Azimuth in degrees: 0 = +Z, 90 = +X, 180 = -Z (same as `orbit()`); for a camera at +Z looking to -Z, az 0 is behind the camera and az 180 is a rim light. Rotation adds to azimuth.

## Chunks and binding slots
| Chunk | Contains | Bindings (default) | Bind with |
|---|---|---|---|
| `<env>` | image-based lighting (includes `<sampling>`, `<pbr>`, `<color>`) | group 1, 0-4 | `...env.binds` |
| `<sky>` | atmosphere | group 2, 0-5 | `...atmosphere.binds` |
| `<clouds>` | clouds, includes `<sky>`, `<phase>` | group 2, 8-12 | `...atmosphere.binds, ...clouds.binds` |
| `<materials>` | `Surface`, `mat*()`, `surfaceDirect` (includes `<noise>`, `<pbr>`, `<color>`) | none | |
| `<surface>` | `<env>` + `<materials>` + `surfaceEnv` | as `<env>` | `...env.binds` |

Other slots: insert `${envWGSL(group, firstBinding)}`, `${skyWGSL(group, firstBinding)}` or `${cloudsWGSL(group, firstBinding)}` in the shader **instead of** the `#include` (do not combine with an include that pulls in the same chunk: `<surface>` contains `<env>`, `cloudsWGSL()` includes `<sky>` at group 2). One EnvMap and one Atmosphere per shader. For compute kernels the same chunks work unchanged.

## API: environments
```js
createEnvironment(gpu, preset, { rotation=0, intensity=1, tint=[1,1,1], exposure=0 /*stops, baked*/, size=[2048,1024], sun=true, atmosphere, clouds, ...EnvMap options }) -> EnvMap
keyLight(preset, { rotation=0, exposure=0 }) -> { dir:[x,y,z], irradiance:[r,g,b], angle /*radians, angular radius*/ }   // CPU, approximate: the strongest emitter, for shadow rays or caustics
PRESETS          // name -> plain data; copy and edit: createEnvironment(gpu, { ...PRESETS.softboxKey, gain: 2 })
```
The key light returned by `keyLight` is **already in the map**. If you add it analytically as well, either accept the doubled highlight, or use a map without it: `sun: false` for sky presets, or a rig whose `lights` omit it.

Presets (studio): `softboxKey clamshell rimStrips overheadSilk windowLoft noirBlinds gradientCyc forestGobo tungstenStage nightCity industrialHall`. Presets (sky): `clearNoon goldenHour overcast blueHour`. All are balanced so a camera exposure of 0 to +1 stop works; `rimStrips`, `industrialHall` and `blueHour` are low-key by design.

### EnvMap
```js
const env = new EnvMap(gpu, tex /* any equirect Tex, or null */, { width=2048, mips=7, samples=512, importance=512, rotation=0, intensity=1, tint=[1,1,1], shWindow=-1 /* -1 = automatic deringing, 0 = none */ });
env.update(tex, { samples, importance: true, sh: true });   // rebuild; only records commands, so it can run every frame
env.set({ rotation, intensity, tint });                     // free, any time
env.binds; env.tex /* prefiltered Tex, project convention */; await env.readSH(); env.destroy();
EnvMap.mipRoughness(m, mips)                                // perceptual roughness of mip m: 1 - sqrt(1 - m/(mips-1))
bakeEquirect(gpu, { code: 'fn radiance(d: vec3f) -> vec3f {...}', binds, size=[2048,1024], samples=2 /* n x n */, max=6e4, tex }) -> Tex   // your bindings: group 0, binding >= 1 (or other groups)
```
`rotation`, `intensity` and `tint` are applied by the WGSL functions, not stored in the texture.
```wgsl
envSample(d, lod) -> vec3f            // lod 0 sharp, envLod(roughness) prefiltered (bicubic from mip 3)
envLod(rough) -> f32                  // perceptual roughness 0..1
envRadiance(d) -> vec3f               // = envSample(d, 0.0)
envIrradiance(n) / envDiffuse(n)      // SH9 E(n), and E/pi: Lambert = albedo * envDiffuse(n)
envSpecular(n, v, f0, rough)          // split sum + energy compensation; v points to the viewer
envShade(n, v, albedo, metal, rough, ao)   // full ambient
envSpecOcc(nv, ao, rough)             // specular occlusion factor
let e = envImportance(rand2(&s));     // EnvPick { dir, radiance, pdf }: solid-angle pdf, luminance proportional
envPdf(d) -> f32;  envMis(pa, pb) -> f32   // power heuristic weight of strategy a
```
```wgsl
// next-event estimation with MIS against your BSDF pdf
let k = envImportance(rand2(&s));
if (dot(k.dir, n) > 0.0 && !occluded(p, k.dir)) { L += thr * brdf(n, v, k.dir, albedo, metal, rough) * k.radiance / k.pdf * envMis(k.pdf, bsdfPdf(k.dir)); }
// a BSDF ray that misses: L += thr * envRadiance(d) * envMis(pdfBsdf, envPdf(d));
```

### Studio rigs
`bakeStudio(gpu, rig, { size=[2048,1024], samples=3, tex }) -> Tex`; `createEnvironment(gpu, rig)` does this and builds the EnvMap.
```js
const rig = { gain: 1, seed: 0,
  base: { zenith:[r,g,b], horizon:[r,g,b], nadir:[r,g,b], power: 0.6, bounce: 1, glow: { color:[r,g,b], az, el, power: 8 } },
  room: { size:[w,h,d], center:[x,y,z], wall:[r,g,b], floor:[r,g,b], ceiling:[r,g,b], ambient: 0.02, detail: 0.5, bay: 0 /* column spacing m */, tile: 0 /* floor joints m */ }, // optional, replaces base; walls are lit by the first 48 lights
  city: false,                                                      // skyline + mirrored wet street
  lights: [ { az: -45, el: 40, dist: 2.4,                           // or pos:[x,y,z]; faces the origin unless normal:[..] is given
      size: [1.7, 1.2],                                             // metres, or angle: degrees for a round source
      kelvin: 5200 /* or color:[r,g,b] */, intensity: 11,           // radiance
      round: 0.1 /* 1 = disk */, feather: 0.08, hot: 0.35 /* centre hotspot */, hotPos:[0,0], roll: 0, twoSided: false,
      gobo: { type: 'window'|'blinds'|'leaves'|'grid'|'clouds', nx: 3, ny: 4, width: 0.08, seed } } ] };   // up to 512 lights; negative colour = black flag
```
Also exported: `kelvin(T)`, `resolveLight(light)`, `lightAtOrigin(light)`.

## API: sky and clouds
```js
const sky = new Atmosphere(gpu, { sunElevation: 4, sunAzimuth: 190, turbidity: 1.5 }).update();   // update(params?) records the LUTs: call again after changes
const clouds = new CloudLayer(gpu, { coverage: 0.45 });  clouds.set({ coverage: 0.5 }, timeSeconds);
sky.sunLight(heightMetres) -> { dir, irradiance };  sky.sunDir;  Atmosphere.sunLightOf(params, height) /* no GPU */;  skyExposure(sunElevation) -> stops
bakeSky(gpu, sky, clouds /* or null */, { size=[2048,1024], sun=true, sunAngle=0.6, eye=[0,2,0], gain=1, samples=2, tex }) -> Tex
```
`ATMOSPHERE_DEFAULTS`: sunElevation 30, sunAzimuth 0, sunIrradiance [10,10,10], sunAngle 0.268 (deg), altitude 0 (m above sea level of y=0), eyeHeight 2 (m, camera height; drives the LUTs), turbidity 1, rayleigh 1, ozone 1, mieG 0.8, mieAbsorption 0.11, mieHeight 1.2 (km), groundAlbedo, aerialDistance 120000 (m), skyGain 1.
`CLOUD_DEFAULTS`: bottom 1400, top 3600 (m), coverage 0.45 (0..1, 1 = closed deck), density 60 (1/km), type 0.6 (0 flat, 1 towering), detail 1, scale 1, cirrus 0.5, cirrusAltitude 8500, steps 96, maxDistance 90000, ambient 1, silver 1, windSpeed [8,3] (m/s), evolveSpeed 0.6, offset [0,0] (km; use it to choose a composition).
```wgsl
skyColor(p, d)            // sky + sun disk: complete clear background. p = ray origin in metres
skyRadiance(d)            // sky and lit ground, no disk
skySunDisk(p, d)  skySunDir()  skySunLight(p)   // skySunLight = irradiance facing the sun at p, includes sunset colour and earth shadow
skyTransmittance(p, d)    skyAltitude(p)
let a = skyAerial(d, dist);  c = c * a.transmittance + a.inscatter;      // aerial perspective, any direction (reflections too)
cloudSky(p, d, jitter)    // sky + sun + cirrus + clouds. jitter: rand(&s), averages out over sub-frames
let k = cloudMarch(p, d, tMaxMetres, jitter);  c = c * k.transmittance + k.radiance;     // CloudHit { radiance, transmittance, dist }, aerial perspective included; 1e9 for background
cloudCirrus(p, d)  cloudShadow(p) -> f32        // sun visibility through the layer at p
```
```js
// Outdoor scene: sky as background, sun as a separate light, everything else from the map
const sky = new Atmosphere(gpu, { sunElevation: 12, sunAzimuth: 140, turbidity: 1.4 }).update();
const raw = bakeSky(gpu, sky, null, { sun: false, size: [512, 256], samples: 1 });
const env = new EnvMap(gpu, raw, { width: 512, mips: 5, samples: 64, importance: 256 });
// WGSL: #include <sky> + #include <surface>
//   c = surfaceEnv(s, v) + surfaceDirect(s, v, skySunDir()) * skySunLight(p) * shadow;   miss: skyColor(r.o, r.d)
// bind { view, ...sky.binds, ...env.binds };  post exposure ~ skyExposure(12)
```

## API: materials
`mat*(p, n, fp, k) -> Surface`. `p` world position (metres), `n` unit geometric normal, `fp` pixel footprint in metres, `k` 0..1. Solid functions: no UVs, any geometry. Add an offset to `p` to choose a region.

| Function | k | Notes |
|---|---|---|
| `matAsphalt` | wetness | 0 dry, 0.5 damp, 0.6-0.7 patchy puddles, 1 flooded. Puddles form where n.y > 0.75 |
| `matConcrete` | wear | bug holes, 2.4 x 1.2 m formwork joints, tie holes, streaks on walls, cracks |
| `matDarkStone` | polish | 0 cleft slate, 1 honed |
| `matSand` | ripple | 10 cm wind ripples along X, 1 mm grains |
| `matBrushedMetal(p, n, fp, dir, base)` | | `dir` brushing direction, `base` metal colour. Anisotropic |
| `matRustedSteel` | rust | 0.35-0.55 shows both; runs streak down walls |
| `matWood` | varnish | 14 cm planks along X (floors) or horizontal (walls), growth rings, knots |
| `matMarble` | polish | white with grey-gold veins |
| `matPlaster` | age | trowel relief, cracks, flaking coat |
| `matSoilMoss` | moss | clods, pebbles, moss cushions |

```wgsl
struct Surface { albedo: vec3f, rough: f32, normal: vec3f, metal: f32, tangent: vec3f, aniso: f32, height: f32 /* m */, ao: f32, f0: f32 /* dielectric */, fuzz: f32 }
matFootprint(t, pixelAngle, nDotV) -> f32        // pixelAngle = 2.0 * view.tanHalfFov / view.resolution.y
surfaceDirect(s, v, l) -> vec3f                  // BRDF * n.l; multiply by irradiance of the light
surfaceEnv(s, v) -> vec3f                        // ambient, needs #include <surface>
matF0(s) -> vec3f;  matEval(id, p, n, fp, k)     // id = MAT_ASPHALT .. MAT_SOIL_MOSS (u32); compiles all ten, prefer direct calls
```
`height` is suited to relief marching (see `demo/macro.js`); pass a larger `fp` while marching to skip fine octaves. Custom materials can use the same helpers: `mtFbm(p, freq, amp, gain, octaves, fp, isHeight)` returns `vec4f(gradient, value)`, `mtCell`, `mtStep`, `mtMix`, `mtDone(n, heightDual, albedo, rough, metal, ao)`; set `mtLost = 0.0` first.

## How it works
- **Atmosphere** (Hillaire, *A Scalable and Production Ready Sky and Atmosphere Rendering Technique*, EGSR 2020): transmittance 256x64 (Bruneton & Neyret 2008 mapping), isotropic multiple scattering 32x32 with the 1/(1-f) series, sky view 256x256, aerial perspective. Differences: the aerial volume (48x64x32) is indexed by direction and distance, not by screen froxel; altitudes are computed without subtracting planet radii, so a 2 m eye height is exact in f32; coefficients sit near 635/540/455 nm instead of 680/550/440, because with the usual triple ozone barely absorbs red and twilight turns purple. These RGB values are an art-directed compromise, not a spectral fit.
- **Clouds**: Perlin-Worley base plus Worley erosion (Schneider, *Real-time Volumetric Cloudscapes*, 2015), energy-conserving integration (Hillaire 2016), multi-scattering octaves (Wrenninge 2013) plus a two-stream diffuse term so thick bases go grey, not black. Sun colour is read from the transmittance LUT at each altitude, which gives sunset under-lighting and earth shadow.
- **Prefilter**: GGX with n = v = r and filtered importance sampling (Karis 2013; Krivanek & Colbert 2008). lod = (mips-1) r (2-r).
- **Irradiance**: SH9 (Ramamoorthi & Hanrahan 2001) from every texel, with a Laplacian window (Sloan 2008) raised only until E(n) is non-negative.
- **Materials**: noise is evaluated as dual numbers, so one call yields height and exact gradient. Octaves above the footprint's Nyquist limit fade out and their slope variance is added to GGX alpha squared (Toksvig 2005; Olano & Baker 2010).

## Measured (`--shot validate`)
- Furnace: all mips and E/pi within 0.05% of 1; pdf integrates to 0.9998.
- Importance-sampled irradiance vs quadrature: within 1.2% on three rigs (64k samples).
- SH9 vs quadrature: 2-10% on softboxes, up to 25% (worst channel, dim side) on golden hour with the sun in the map. This is the SH9 limit: trace the sun separately when it matters.
- GGX mips vs Monte Carlo: typically 0-5%; up to 14% (golden hour) and 20% (night city, looking at the dark zenith) at roughness 0.29.
- Direct sun, LUT vs CPU integral: within 0.5% (sun at 5 to 60 degrees).
- Mean reflectance of materials, supersampled vs one filtered call at a 2 cm footprint: within 10% for eight of ten; sand +12%, brushed metal +20%.
- `keyLight` vs the irradiance measured in the key cone: within about 35% (long strips differ more, because the cone cuts them off).

Performance, Radeon RX 9070 XT, wall time including submission while other jobs shared the GPU, so treat as upper bounds: atmosphere LUTs 2.6 ms; `EnvMap.update` at 2048 15 ms; `bakeStudio` 0.5 ms (3 lights) to 25 ms (213 lights); `bakeSky` 8 ms, with clouds 21 ms; per-frame dynamic sky (LUTs + 512 bake + prefilter + SH) 10 ms.

| Demo shot | preview 1280x720, 1 sample | cinematic 1920x1080, 12 sub-frames |
|---|---|---|
| vista (terrain, water, clouds) | 37 ms | 355 ms |
| macro (relief-marched material) | 44 ms | 833 ms |
| turntable (path traced, 6 spp x 12) | 18 ms | 96 ms at 960x540 |

Memory: EnvMap 2048 about 45 MB (1024: 11 MB), CloudLayer 15 MB, Atmosphere 3 MB. Turn down first: cloud `steps`, then EnvMap `width`/`samples`.

## Limits
- The baked sun disk is widened to 0.6 degrees with energy preserved, to survive texel size and half floats. Use `sun: false` and `skySunLight` for crisp shadows.
- Aerial perspective is not shadowed by terrain or clouds (`demo/vista.js` shows a cheap correction). The LUTs assume the camera stays near `eyeHeight`; call `update()` when it climbs.
- No moon, stars or city glow: below about -8 degrees the sky is essentially black. Clouds do not cast shadows on each other beyond the 1.7 km light march.
- At 2048 texels a map used directly as a sharp background looks soft at narrow fields of view: use lod 1-2 as defocus, or draw `skyColor` / `cloudSky` directly.
- Rooms are lit by a one-bounce point approximation, without shadows. Materials lose precision beyond roughly 500 m from the origin.
- Each material pipeline takes one to a few seconds to compile the first time. Call the specific `mat*` function from as few call sites as possible.
