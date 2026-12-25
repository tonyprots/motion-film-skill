/** lib/pathtrace — WebGPU compute path tracer. See README.md. */
export { PathTracer, TRACER_DEFAULTS } from './tracer.js';
export { Scene, Mesh, Instance, Light } from './scene.js';
export { Material, METALS, GLASSES, absorption } from './materials.js';
export { Environment, EnvTables, waveTable } from './environment.js';
export { Denoiser } from './denoise.js';
export { buildBVH2, collapseBVH4, triangleBoxes, sahCost } from './bvh.js';
export { GeometryBuilder, Lbvh } from './builders.js';
export * as geometry from './geometry.js';
