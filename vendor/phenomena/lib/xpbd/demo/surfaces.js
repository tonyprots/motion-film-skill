/** Procedural surface details used by the demo renderer: floor, satin, generic dielectric, metal, thread. */
export const detail = /* wgsl */`
fn surface(m: M, p: vec3f, uv: vec2f, n0: vec3f, t0: vec3f, front: bool, dist: f32) -> Surf {
  var s: Surf; s.n = n0; s.t = t0; s.alb = m.base.rgb; s.spec = vec3f(0.04); s.ax = m.base.w; s.ay = m.base.w; let px = dist * view.tanHalfFov * 2.0 / view.resolution.y;
  if (m.kind < 0.5) { // floor: honed stone, scale in m.a.x (metres per feature)
    let q = p / m.a.x; let k = fbm(q * vec3f(1.0, 1.0, 1.0) + 3.0, 5); let f = fbm(q * 9.0, 4); let v = ridged(q * 0.8 + k, 4); s.alb *= 0.86 + 0.35 * k + 0.12 * f; s.alb = mix(s.alb, s.alb * 1.9, smoothstep(0.62, 0.95, v) * 0.35); s.ax = m.base.w * (0.8 + 0.8 * abs(k)); s.sheen = -1.0; s.spec = vec3f(0.03); s.ay = 0.35; s.ax = max(s.ax, 0.02); let aa = s.ax; s.ax = 0.35; if (m.a.y > 0.0) { s.ax = 0.3; } s.ay = s.ax; s.spec *= 0.6; s.t = vec3f(1.0, 0.0, 0.0); return s; }
  if (m.kind < 1.2) { // satin: long warp floats give a tight lobe along the thread and a wide one across it
    let w = uv * m.a.xy; let fade = smoothstep(0.0012, 0.0002, px); let slub = gnoise(vec3f(w.x * 40.0, w.y * 1400.0, 1.0)) * smoothstep(0.0016, 0.0004, px); let broad = gnoise(vec3f(w * 7.0, 5.0));
    let yarn = sin(w.y * 6.2831853 / 0.00042 + 1.5 * gnoise(vec3f(w * 300.0, 2.0))) * fade * 0.6; let b = cross(n0, t0); s.n = normalize(n0 + b * (0.05 * slub + 0.07 * yarn) + t0 * 0.02 * broad); s.alb *= 1.0 + 0.10 * slub + 0.05 * broad;
    s.ax = m.base.w * (1.0 + 0.2 * broad); s.ay = m.a.z; s.spec = m.b.rgb * (1.0 + 0.16 * slub); s.sheen = m.a.w; s.trans = 0.16; if (!front) { s.ax = 0.45; s.ay = 0.55; s.spec *= 0.55; } return s; }
  if (m.kind < 1.8) { s.ax = m.base.w; s.ay = m.base.w; s.sheen = 0.2; s.trans = m.a.x; return s; }
  if (m.kind < 2.5) { // metal: brushed along the tangent, optional lacquer band in v
    s.metal = 1.0; let g = gnoise(vec3f(uv.x * m.a.x * 0.05, uv.y * m.a.x * 2.0, 2.0)) * smoothstep(0.0005, 0.00012, px); let sm = fbm(p * m.a.y, 4); let fine = gnoise(vec3f(uv.x * m.a.x, uv.y * m.a.x * 40.0, 7.0)) * smoothstep(0.0004, 0.00008, px);
    s.ax = m.base.w * (0.85 + 0.6 * abs(sm)); s.ay = max(s.ax * (1.0 + m.a.z), 0.02); s.spec = m.base.rgb * (0.97 + 0.03 * g); let b = cross(n0, t0); s.n = normalize(n0 + b * (0.012 * g + 0.02 * fine) * min(m.a.z, 1.0)); 
    if (m.b.w >= 0.0 && m.a.w > 0.5) { let v = uv.y; let inBand = smoothstep(0.2350, 0.2365, v) * smoothstep(0.7750, 0.7735, v); let wave = 0.50 + 0.055 * sin(uv.x * 12.566 + 0.6) + 0.02 * sin(uv.x * 25.13); let str = smoothstep(0.0, 0.0016, abs(v - wave) - 0.030) ; let str2 = smoothstep(0.0, 0.0016, abs(v - wave - 0.052) - 0.006); let lac = m.b.rgb; let lk = inBand * min(str, str2); if (front) { s.spec = mix(s.spec, s.spec * lac, lk); s.ax = mix(s.ax, 0.10, inBand); s.ay = mix(s.ay, 0.13, inBand); } }
    if (!front) { s.spec = vec3f(0.62, 0.55, 0.40); s.ax = 0.3; s.ay = 0.3; } return s; }
  s.spec = m.b.rgb; s.alb *= 0.8 + 0.4 * hash11(u32(uv.x * 65535.0)); return s; }
`;
