/** lib/rigid — fracture and rigid bodies. See README.md. */
export { box, prism, cylinder, hullOf, transformSolid, clipSolid, massProperties, Hull } from './convex.js';
export { Fracture, voronoi, glass, bricks, solid, merge, cluster, autoBond, sampleSites, voronoiCells, splitSolid } from './fracture.js';
export { World } from './world.js';
export { MeshBuilder, vectorNoise } from './mesh.js';
export { RigidBuffers, RIGID_WGSL } from './render.js';
