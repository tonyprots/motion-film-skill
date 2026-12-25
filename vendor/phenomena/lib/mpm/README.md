# lib/mpm (experimental)
A GPU material point method (MLS-MPM) for sand, snow, lava and jelly. **This module is unfinished.** The solver runs and has demos, but it has had less testing than the other modules.

| Export | What it is |
|---|---|
| `MPM`, `packRGB` | the solver (`solver.js`) |
| `materials`, `lame`, `waveSpeed`, `MODEL` | material models (`materials.js`) |
| `svdWGSL` | 3x3 singular value decomposition in WGSL (`svd.js`) |
| `PrefixSum` | GPU prefix sum (`scan.js`) |
| `SurfaceVolume` | surface volume from particles (`surface.js`) |
| `GrainRenderer` | draws individual grains (`grains.js`) |

Demo: `demo/` in this folder.
