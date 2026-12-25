/**
 * field-beads.js: plasma condensations that slide along field lines under gravity and drag (frozen-in motion).
 * Mode 0: prominence matter resting in the dips of a flux rope; a share of it is torn loose and falls back ballistically. Mode 1: coronal rain, condensing at the tops of cooling loops.
 */
import { P } from './solar-field.js';
export class FieldBeads {
  /** data: Float32Array of 8 per bead: line, s(0..1), v, age | amplitude, half-length, random, mode */
  constructor(gpu, { data, lines, loops }) {
    this.gpu = gpu; this.count = data.length / 8; this.lines = lines; this.buffer = gpu.buffer(data); this.loops = loops && gpu.buffer(loops);
    this.U = gpu.uniforms('Beads', { dt: 'f32', gravity: 'f32', drag: 'f32', rain: 'f32', count: 'u32', frame: 'u32', loops: 'u32', wait: 'f32', release: 'f32' }, { count: this.count, loops: loops ? loops.length : 1, gravity: 0.35, drag: 0.7 }); this.frame = 0; this.free = gpu.buffer(this.count * 32); // position + detached flag, velocity
    this.kernel = gpu.kernel({ label: 'beads', code: /* wgsl */`
      #include <hash>
      ${this.U.wgsl}
      struct Bead { line: f32, s: f32, v: f32, age: f32, amp: f32, len: f32, rnd: f32, mode: f32 }
      @group(0) @binding(0) var<uniform> u: Beads; @group(0) @binding(1) var<storage, read_write> beads: array<Bead>; @group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read> state: array<vec4f>; @group(0) @binding(4) var<storage, read> loops: array<u32>; @group(0) @binding(5) var<storage, read_write> free: array<vec4f>;
      fn line_clump(b: Bead) -> i32 { return i32(b.line) * 64 + i32(b.rnd * 3.0) * 16 + i32(b.s * 14.0); }
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) w: vec3u) {
        let k = id.x; if (k >= u.count) { return; } var b = beads[k]; let line = u32(b.line); let L = max(state[line].y, 0.01); b.age += u.dt;
        if (b.mode < 0.5) { var p = free[2u * k]; var v = free[2u * k + 1u].xyz;
          if (p.w > 0.5) { let r = length(p.xyz); v = v - p.xyz * (u.gravity * 1.25 / (r * r * r)) * u.dt; p = vec4f(p.xyz + v * u.dt, p.w); if (r < 1.0) { b.s = -1.0; } b.v = length(v); }
          else if (b.s > 0.0 && b.s < 1.0) { let x = b.s * ${P - 1}.0; let i = min(u32(x), ${P - 2}u); let q = mix(pos[line * ${P}u + i].xyz, pos[line * ${P}u + i + 1u].xyz, x - f32(i)); let seen = dot(p.xyz, p.xyz) > 0.5; v = select(vec3f(0.0), mix(v, (q - p.xyz) / max(u.dt, 1e-5), 0.25), seen); p = vec4f(q, 0.0);
            // whole clumps let go together, so the fallback forms curtains rather than dust
            let c = hash33(vec3i(line_clump(b), 21, 3)); let h = hash33(vec3i(i32(k), 3, 21)); if (length(q) > 1.2 + 0.7 * c.y && c.x < u.release) { p.w = 1.0; v = v * (0.45 + 0.5 * c.z + 0.12 * h.y) + (h - 0.5) * 0.012; } }
          free[2u * k] = p; free[2u * k + 1u] = vec4f(v, 0.0); if (p.w > 0.5) { beads[k] = b; return; } }
        if (b.age > 0.0 && b.s > 0.0 && b.s < 1.0) {
          let x = b.s * ${P - 1}.0; let i = min(u32(x), ${P - 2}u); let p0 = pos[line * ${P}u + i].xyz; let p1 = pos[line * ${P}u + i + 1u].xyz; let sg = max(distance(p0, p1), 1e-6); let t = (p1 - p0) / sg; let r = length(p0);
          let g = -u.gravity * dot(t, p0) / (r * r * r); b.v = (b.v + g * u.dt) / (1.0 + u.drag * u.dt); b.s += clamp(b.v * u.dt / (sg * ${P - 1}.0), -0.05, 0.05);
        }
        if (b.mode > 0.5 && (b.s <= 0.0 || b.s >= 1.0 || state[line].w < 0.5)) {
          // re-condense: thermal instability sets in at the top of a loop that has been cooling for a while
          let h = hash33(vec3i(i32(k), i32(u.frame), 5)); let l2 = loops[min(u32(h.x * f32(u.loops)), u.loops - 1u)]; let st = state[l2];
          if (st.w > 0.5 && st.y > 0.12 && st.z > u.wait && st.z < 60.0 && hash31(vec3i(i32(l2) / 24, 4, 2)) > 0.62 && h.z < u.rain) { let c = hash31(vec3i(i32(l2), 9, 1)); b.line = f32(l2); b.s = 0.5 + 0.34 * (c - 0.5) + 0.05 * (h.y - 0.5); b.v = 0.0; b.age = -1.6 * hash31(vec3i(i32(k), i32(u.frame), 8)); } else { b.s = -1.0; }
        }
        beads[k] = b;
      }` });
  }
  step(dt, o = {}) { this.U.set({ dt, frame: this.frame++, ...o }); this.kernel.over({ u: this.U, beads: this.buffer, pos: this.lines.pos, state: this.lines.state, loops: this.loops || this.lines.seeds, free: this.free }, this.count); }
  destroy() { this.buffer.destroy(); this.free.destroy(); this.loops?.destroy(); this.U.destroy(); }
}
