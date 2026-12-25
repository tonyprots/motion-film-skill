/**
 * room.js — a procedural window-lit room as an HDR equirect map (docs/AUTHORING.md convention). Bright windows are behind the camera (+Z) and to the left (-X);
 * the far side (-Z) is dark, which is how bubbles are photographed: light from the camera side, black behind. `silk` hangs a large diffusion cloth
 * between the windows and the subject (the macro photographer's light), `wall` is the distance to the window wall in metres. Needs core/gpu.js + core/wgsl.
 */
export function bakeRoom(gpu, { width = 4096, height = 2048, window = 1, fill = 1, warm = 1, silk = 0, wall = 2.4 } = {}) {
  const tex = gpu.texture({ label: 'room', size: [width, height], format: 'rgba16float', mips: 8 }), U = gpu.uniforms('Room', { win: 'f32', fill: 'f32', warm: 'f32', silk: 'f32', wall: 'f32' }, { win: window, fill, warm, silk, wall });
  gpu.kernel({ label: 'room', code: /* wgsl */`
    #include <noise>
    ${U.wgsl}
    @group(0) @binding(0) var dst: texture_storage_2d<rgba16float, write>; @group(0) @binding(1) var<uniform> r: Room;
    fn box(q: vec2f, h: vec2f, e: f32) -> f32 { let s = smoothstep(h + e, h - e, abs(q)); return s.x * s.y; }
    // Overcast sky over a roofline and trees, seen through the glass.
    fn sky(q: vec2f) -> vec3f { let cl = 0.5 + 0.7 * fbm(vec3f(q * vec2f(0.9, 1.7), 3.0), 5); let c = mix(vec3f(0.86, 0.94, 1.08), vec3f(1.12, 1.05, 0.96), cl) * (8.0 + 7.0 * cl) * (0.75 + 0.35 * clamp(q.y, 0.0, 1.5));
      let roof = 0.10 + 0.07 * fbm(vec3f(q.x * 6.0, 1.0, 0.0), 5) + 0.12 * smoothstep(0.02, -0.02, abs(q.x - 0.45) - 0.16); return mix(c, vec3f(0.30, 0.34, 0.32), smoothstep(0.02, -0.02, q.y - roof)); }
    // One tall window, half size h, with muntins.
    fn pane(q: vec2f, h: vec2f, cells: vec2f) -> vec4f { let e = 0.006; let a = box(q, h, e); let g = abs(fract((q / h * 0.5 + 0.5) * cells + 0.5) - 0.5) / cells * 2.0 * h; let bar = smoothstep(0.013, 0.02, min(g.x, g.y)); return vec4f(sky(q), a * bar); }
    @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) { let s = vec2f(textureDimensions(dst)); let uv = (vec2f(id.xy) + 0.5) / s; let ph = (uv.x - 0.5) * 6.2831853; let th = uv.y * 3.14159265; let d = vec3f(cos(ph) * sin(th), cos(th), sin(ph) * sin(th));
      // room shell: 6.4 x 4.4 x 6.4 m, eye 1.5 m above the floor
      let hw = vec3f(3.2, select(1.5, 2.9, d.y > 0.0), select(4.0, r.wall, d.z > 0.0)); let tt = hw / max(abs(d), vec3f(1e-4)); let t = min(tt.x, min(tt.y, tt.z)); let x = d * t; let front = smoothstep(-3.0, r.wall, x.z);
      var c = vec3f(0.55, 0.56, 0.60) * (0.05 + 0.95 * front * front) * 0.55; // plaster lit by its own bounce
      if (t == tt.y && d.y < 0.0) { c = vec3f(0.34, 0.20, 0.11) * (0.03 + 1.3 * front * front) * (0.8 + 0.2 * step(0.04, fract(x.x * 5.0))); for (var k = -1; k <= 1; k++) { let q = (x.xz - vec2f(f32(k) * 2.05 + 0.5, 2.0)); c += vec3f(1.0, 0.72, 0.45) * 0.9 * box(q, vec2f(0.55, 1.2), 0.25) * front; } }
      if (t == tt.y && d.y > 0.0) { c = vec3f(0.75, 0.78, 0.84) * (0.03 + 1.25 * front * front); }
      c *= r.fill;
      if (t == tt.z && d.z > 0.0) { for (var k = -1; k <= 1; k++) { let q = vec2f(x.x - f32(k) * 2.05, x.y - 0.75); let w = pane(q, vec2f(0.72, 1.65), vec2f(3.0, 6.0)); c = mix(c, w.rgb * r.win, w.a); } }
      if (t == tt.x && d.x < 0.0) { for (var k = 0; k <= 1; k++) { let q = vec2f(x.z - 0.2 - f32(k) * 2.3, x.y - 0.75); let w = pane(q, vec2f(0.8, 1.65), vec2f(3.0, 6.0)); c = mix(c, w.rgb * 0.8 * r.win, w.a); } }
      if (r.silk > 0.0) { let el = d.y; let az = d.z; let m = smoothstep(-0.02, 0.30, el) * smoothstep(-0.45, 0.15, az + 0.35 * el); let sun = exp(-3.0 * dot(d - normalize(vec3f(-0.45, 0.6, 0.65)), d - normalize(vec3f(-0.45, 0.6, 0.65))));
        c = mix(c, vec3f(1.0, 0.97, 0.93) * (2.2 + 6.5 * sun) * (1.0 + 0.12 * gnoise(d * vec3f(3.0, 1.2, 3.0))), m * r.silk); }
      // warm lamp on the right, a narrow cool slit far behind for the rim
      let lamp = normalize(vec3f(0.93, 0.05, 0.12)); c += vec3f(1.0, 0.55, 0.22) * r.warm * (9.0 * smoothstep(0.99, 0.996, dot(d, lamp)) + 0.6 * pow(max(dot(d, lamp), 0.0), 24.0));
      if (d.z < 0.0) { c += vec3f(0.55, 0.75, 1.0) * 2.2 * r.win * box(vec2f(d.x / -d.z - 1.9, d.y / -d.z - 0.2), vec2f(0.16, 1.3), 0.05); }
      textureStore(dst, id.xy, vec4f(c, 1.0)); }` }).over({ dst: tex.view({ mip: 0 }), r: U }, width, height); gpu.mips(tex); return tex;
}
export const roomWGSL = /* wgsl */`
fn roomUV(d: vec3f) -> vec2f { return vec2f(atan2(d.z, d.x) / 6.2831853 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / 3.14159265); }
`;
