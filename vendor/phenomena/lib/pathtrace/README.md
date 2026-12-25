# lib/pathtrace
A compute-shader path tracer with triangle meshes, measured metals, glass with dispersion, environment lighting and a denoiser.

| Export | What it is |
|---|---|
| `PathTracer`, `TRACER_DEFAULTS` | the renderer (`tracer.js`) |
| `Scene`, `Mesh`, `Instance`, `Light` | scene description (`scene.js`) |
| `Material`, `METALS`, `GLASSES`, `absorption` | materials (`materials.js`) |
| `Environment`, `EnvTables`, `waveTable` | sky and studio lighting (`environment.js`) |
| `Denoiser` | noise filter (`denoise.js`) |
| `buildBVH2`, `collapseBVH4`, `GeometryBuilder`, `Lbvh` | acceleration structures (`bvh.js`, `builders.js`) |
| `geometry` | mesh generators (`geometry.js`) |

Working example: `demo/` in this folder. Options are documented in the source of each class.
