/** lib/rigid/render.js — GPU side: vertex/index/transform buffers and the WGSL chunk `#include <rigid>`. Bring your own shading. */
import { registerChunk } from '../../core/wgsl/index.js';
export const RIGID_WGSL = /* wgsl */`
struct RigidVertex { pos: vec3f, piece: u32, normal: vec3f, kind: f32, rest: vec3f, edge: f32 }
struct RigidXf { pos: vec3f, age: f32, rot: vec4f }
fn rigidRotate(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
fn rigidPoint(x: RigidXf, p: vec3f) -> vec3f { return rigidRotate(x.rot, p) + x.pos; }
`;
registerChunk('rigid', RIGID_WGSL);
export class RigidBuffers {
  /** mesh: MeshBuilder.build(); pieces: capacity (world.np or more). */
  constructor(gpu, mesh, pieces) { this.gpu = gpu; this.vertices = gpu.buffer(mesh.vertices, { label: 'rigid vertices' }); this.indices = gpu.buffer(mesh.indices, { label: 'rigid indices' }); this.indexCount = mesh.indexCount; this.data = new Float32Array(8 * pieces); this.transforms = gpu.buffer(this.data, { label: 'rigid transforms' }); }
  /** Upload interpolated transforms. Submits pending work first, so earlier draws of this frame keep their old transforms. */
  update(world, alpha = world.alpha) { if (8 * world.np > this.data.length) throw new Error(`RigidBuffers: capacity ${this.data.length / 8} < ${world.np} pieces`); world.writeTransforms(this.data, alpha); this.gpu.flush(); this.gpu.write(this.transforms, this.data); return this; }
  /** Draw everything with one call. pipeline: gpu.raster(...) whose vertex shader pulls from the two storage buffers. */
  draw(pass, pipeline, binds, instances = 1) { pipeline.drawIndexed(pass, { ...binds, rigidVerts: this.vertices, rigidXf: this.transforms }, this.indices, this.indexCount, instances); return this; }
  destroy() { this.vertices.destroy(); this.indices.destroy(); this.transforms.destroy(); }
}
