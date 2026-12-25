/** lib/mesh — geometry toolkit. See README.md. The CPU files run in Node as well; only GpuMesh, GpuScan, Isosurface and MeshSDF need a Gpu. */
export * from './topology.js';
export * from './normals.js';
export * from './primitives.js';
export * from './curves.js';
export * from './subdivide.js';
export * from './deform.js';
export * from './bvh.js';
export * from './remesh.js';
export * from './tet.js';
export * from './laplacian.js';
export * from './sample.js';
export * from './gpumesh.js';
export * from './isosurface.js';
export * from './meshsdf.js';
export { TRI_TABLE, EDGE_BASE, mcTableData } from './tables.js';
