/**
 * DiskSim — turbulent gas transport in a differentially rotating accretion disk, on a (phi, ln r, z/H) grid.
 *
 * Every step advects density and heat with the exact Keplerian shear of a Kerr orbit plus a solenoidal eddy field that co-rotates with the gas,
 * injects fresh clumps, and lets old gas drain. Filaments, trailing arms and dark lanes are not painted: they are clumps that the shear has wound up.
 * A radial sweep then stores how much light from the inner disk reaches each cell.
 *
 *   const sim = new DiskSim(gpu, { phi: 2048, radial: 512, layers: 24, rIn: 2, rOut: 28 });
 *   await sim.warmup(params); // evolve to a wound-up steady state
 *   sim.step(dt, params); sim.relight();   // params: { spin, isco, turbulence, clumping, opening }
 *   sample sim.gas (rgba16f 3D: density, heat, flare gas, unused) and sim.light (r = transmittance from the centre) with diskCoord() from DiskSim.wgsl.
 */
const FIELDS = { rIn: 'f32', rOut: 'f32', spin: 'f32', isco: 'f32', time: 'f32', dt: 'f32', turbulence: 'f32', clumping: 'f32', opening: 'f32', flare: 'f32', flareR: 'f32', flarePhi: 'f32', drain: 'f32', seed: 'f32' };
export class DiskSim {
  constructor(gpu, { phi = 2048, radial = 512, layers = 24, rIn = 2, rOut = 28, seed = 1 } = {}) {
    Object.assign(this, { gpu, size: [phi, radial, layers], rIn, rOut, seed, time: 0 });
    const eddy = [768, 320, 12], tex = (label, size) => gpu.texture({ label, size, format: 'rgba16float' });
    this.eddy = eddy; this.state = gpu.pingpong({ size: this.size, format: 'rgba16float' }); this.vel = tex('disk-eddies', eddy); this.src = tex('disk-source', eddy);
    this.lightSize = [phi >> 1, radial >> 1, layers]; this.light = tex('disk-light', this.lightSize); this.U = gpu.uniforms('Gas', FIELDS);
    this.smp = gpu.device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat' });
    const head = this.U.wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> g: Gas; const TAU = 6.28318530718;
      fn omega(r: f32) -> f32 { return 1.0 / (pow(r, 1.5) + g.spin); }
      fn radius(v: f32) -> f32 { return g.rIn * pow(g.rOut / g.rIn, v); }
    `;
    this.kEddy = gpu.kernel({ label: 'disk-eddies', code: head + /* wgsl */`
      #include <noise>
      @group(0) @binding(1) var vel: texture_storage_3d<rgba16float, write>; @group(0) @binding(2) var src: texture_storage_3d<rgba16float, write>;
      @compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
        let n = textureDimensions(vel); if (any(id >= n)) { return; }
        let c = (vec3f(id) + 0.5) / vec3f(n); let phi = c.x * TAU; let r = radius(c.y); let u = log(r); let z = c.z * 2.0 - 1.0;
        // Two overlapping generations of eddies, each wound by the shear for one lifetime. Only the *forcing* cross-fades, never the gas.
        let life = 44.0; var v = vec3f(0.0); var clump = 0.0; var hot = 0.0; var norm = 0.0;
        for (var k = 0; k < 2; k++) {
          let ph = g.time / life + f32(k) * 0.5; let gen = floor(ph); let f = ph - gen; let w = sin(3.14159265 * f); norm += w * w;
          let a = phi - omega(r) * (f - 0.5) * life; let e = gen * 7.31 + f32(k) * 131.7 + g.seed * 17.0; let ring = vec3f(cos(a), 0.0, sin(a));
          let q = ring * (3.4 + 0.5 * z) + vec3f(e, u * 14.0 + z * 2.2, e * 0.37); v += w * curlFbm(q, 4);
          let s = ring * (3.2 + 0.4 * z) + vec3f(-e, u * 21.0 + z * 2.4, e * 0.61 + 50.0);
          clump += w * w * (fbm(s, 5) + 0.35 * gnoise(ring * 11.0 + vec3f(e, u * 34.0, 9.0))); hot += w * w * fbm(s * 1.4 + 91.0, 4);
        }
        clump /= norm; hot /= norm;
        // curl is given in the noise's ring frame: rotate it into (phi, u, z)
        let cp = cos(phi); let sp = sin(phi); let along = -v.x * sp + v.z * cp; let across = v.y; let up = v.x * cp + v.z * sp;
        textureStore(vel, id, vec4f(along, across, up, 0.0));
        // slowly breathing radial structure gives rings and gaps
        let lane = gnoise(vec3f(u * 6.5, g.time * 0.004, 3.0 + g.seed)) + 0.6 * gnoise(vec3f(u * 17.0, g.time * 0.007, 8.0)) + 0.5 * gnoise(vec3f(u * 41.0, g.time * 0.01, 5.0));
        let top = 0.44 + 0.75 * clump + 0.18 * lane; let env = smoothstep(top, top - 0.38, abs(z));
        let edge = smoothstep(g.isco * 0.97, g.isco * 1.16, r) * smoothstep(g.rOut * 0.97, g.rOut * 0.55, r + 5.0 * clump);
        let d = smoothstep(-0.16, 0.42, clump * g.clumping + 0.42 * lane) * env * edge;
        textureStore(src, id, vec4f(d, smoothstep(-0.1, 0.42, hot + 0.2 * lane), edge, 0.0));
      }` });
    this.kStep = gpu.kernel({ label: 'disk-step', code: head + /* wgsl */`
      @group(0) @binding(1) var src: texture_3d<f32>; @group(0) @binding(2) var dst: texture_storage_3d<rgba16float, write>; @group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var inj: texture_3d<f32>; @group(0) @binding(5) var smp: sampler;
      // Catmull–Rom in (phi, ln r), linear in z: keeps wound-up filaments sharp for many orbits
      fn cubic(p: vec3f, n: vec2f) -> vec4f {
        let s = p.xy * n; let t1 = floor(s - 0.5) + 0.5; let f = s - t1;
        let w0 = f * (-0.5 + f * (1.0 - 0.5 * f)); let w1 = 1.0 + f * f * (-2.5 + 1.5 * f); let w2 = f * (0.5 + f * (2.0 - 1.5 * f)); let w3 = f * f * (-0.5 + 0.5 * f);
        let w12 = w1 + w2; let a = (t1 - 1.0) / n; let b = (t1 + w2 / w12) / n; let c = (t1 + 2.0) / n;
        var o = textureSampleLevel(src, smp, vec3f(b.x, b.y, p.z), 0.0) * w12.x * w12.y; var k = w12.x * w12.y;
        o += textureSampleLevel(src, smp, vec3f(a.x, b.y, p.z), 0.0) * w0.x * w12.y; k += w0.x * w12.y;
        o += textureSampleLevel(src, smp, vec3f(c.x, b.y, p.z), 0.0) * w3.x * w12.y; k += w3.x * w12.y;
        o += textureSampleLevel(src, smp, vec3f(b.x, a.y, p.z), 0.0) * w12.x * w0.y; k += w12.x * w0.y;
        o += textureSampleLevel(src, smp, vec3f(b.x, c.y, p.z), 0.0) * w12.x * w3.y; k += w12.x * w3.y;
        return max(o / k, vec4f(0.0));
      }
      @compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
        let n = textureDimensions(dst); if (any(id >= n)) { return; }
        let nf = vec3f(n); let c = (vec3f(id) + 0.5) / nf; let span = log(g.rOut / g.rIn); let r = radius(c.y); let w = omega(r);
        let e = textureSampleLevel(vel, smp, c, 0.0).xyz * g.turbulence * w; // eddy turnover scales with the orbit
        let plunge = max(1.0 - r / g.isco, 0.0); let fall = 0.0015 + 0.9 * plunge * sqrt(plunge); // ln r per unit time
        let du = e.y - fall; let rb = r * exp(-0.5 * du * g.dt);
        let back = vec3f(c.x - (omega(rb) + e.x) * g.dt / TAU, c.y - du * g.dt / span, clamp(c.z - e.z * 1.6 * g.dt, 0.5 / nf.z, 1.0 - 0.5 / nf.z));
        var s = cubic(back, nf.xy); let j = textureSampleLevel(inj, smp, c, 0.0);
        let rate = g.drain * w * g.dt; let k = 1.0 - exp(-rate);
        s.x = mix(s.x, j.x * 1.6, k * mix(0.15, 1.0, j.z)); s.y = mix(s.y, j.y * 1.4, 1.0 - exp(-rate * 1.7));
        let phi = c.x * TAU; let q = vec2f(atan2(sin(phi - g.flarePhi), cos(phi - g.flarePhi)) * g.flareR * 0.6, r - g.flareR);
        s.z = s.z * exp(-g.dt * 0.022) + g.flare * g.dt * exp(-dot(q, q) * 5.0) * (0.35 + s.x);
        s.x *= exp(-g.dt * 1.6 * sqrt(plunge)); textureStore(dst, id, vec4f(min(s.xyz, vec3f(12.0)), 1.0));
      }` });
    this.kLight = gpu.kernel({ label: 'disk-light', code: head + /* wgsl */`
      @group(0) @binding(1) var gas: texture_3d<f32>; @group(0) @binding(2) var dst: texture_storage_3d<rgba16float, write>; @group(0) @binding(3) var smp: sampler;
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) i: vec3u) {
        let n = textureDimensions(dst); if (any(i.xy >= n.xz)) { return; }
        var tau = 0.0; let dl = log(g.rOut / g.rIn) / f32(n.y);
        for (var y = 0u; y < n.y; y++) {
          let c = (vec3f(f32(i.x), f32(y), f32(i.y)) + 0.5) / vec3f(n); let r = radius(c.y); let d = textureSampleLevel(gas, smp, c, 0.0).x;
          tau += 0.5 * d * dl * r; textureStore(dst, vec3u(i.x, y, i.y), vec4f(0.6 * exp(-tau * 0.6) + 0.4 * exp(-tau * 0.12), tau, 0.0, 0.0)); tau += 0.5 * d * dl * r;
        }
      }` });
  }
  get gas() { return this.state.read; }
  /** Bind `gas`, `glow` and this sampler; coordinates come from diskCoord(). */
  static wgsl = /* wgsl */`
    fn diskHalfHeight(r: f32, opening: f32) -> f32 { return opening * r * (0.72 + 0.022 * r); }
    fn diskCoord(phi: f32, r: f32, y: f32, rIn: f32, rOut: f32, opening: f32) -> vec3f { return vec3f(phi / 6.28318530718, log(r / rIn) / log(rOut / rIn), 0.5 + 0.5 * y / diskHalfHeight(r, opening)); }
  `;
  step(dt, params) {
    const { gpu, U, smp } = this; U.set({ rIn: this.rIn, rOut: this.rOut, seed: this.seed, drain: 0.065, ...params, time: this.time, dt });
    this.kEddy.over({ g: U, vel: this.vel, src: this.src }, this.eddy);
    this.kStep.over({ g: U, src: this.state.read, dst: this.state.write, vel: this.vel, inj: this.src, smp }, this.size); this.state.swap(); this.time += dt; this.dirty = true;
  }
  /** Refresh the light volume; call once before rendering. */
  relight() { if (!this.dirty) return; this.dirty = false; const [x, y, z] = this.lightSize; this.kLight.over({ g: this.U, gas: this.gas, dst: this.light, smp: this.smp }, x, z); }
  async warmup(params, duration = 1600) { const n = Math.ceil(duration / 2) + 60; for (let i = 0; i < n; i++) { this.step(i < n - 80 ? 2 : 0.5, { ...params, flare: 0 }); if (i % 6 === 5) await this.gpu.sync(); } }
  destroy() { for (const r of [this.state, this.vel, this.src, this.light, this.U]) r.destroy(); }
}
