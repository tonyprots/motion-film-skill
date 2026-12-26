// Pages behind effect_clip.mjs for the sources that have no capture of their own: ready worlds and clouds. Same contract as
// vendor/phenomena: window.phx { ready, effect: { shots, params }, capture(options) }, frames go to /__frame as RGBA, top row first.
const q = new URLSearchParams(location.search), kind = q.get('kind'), file = q.get('file'), canvas = document.createElement('canvas');
const ease = (k) => k * k * (3 - 2 * k), mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const get = (g, W, H) => { // the picture must exist: a reset of the video card leaves a black frame and no error
  const px = new Uint8Array(W * H * 4), row = W * 4, up = new Uint8Array(px.length); g.readPixels(0, 0, W, H, g.RGBA, g.UNSIGNED_BYTE, px);
  if (g.isContextLost()) throw new Error('the video card was reset: run it alone, or lower --size');
  let top = 0; for (let i = 0; i < px.length; i += 404) top = Math.max(top, px[i], px[i + 1], px[i + 2]); if (top < 12) throw new Error('black frame: the video card was reset, run it alone or lower --size');
  for (let i = 3; i < px.length; i += 4) px[i] = 255; for (let y = 0; y < H; y++) up.set(px.subarray((H - 1 - y) * row, (H - y) * row), y * row); return up;
};
async function run(o, draw, loop = 0) { // loop: frames in one turn of a looped scene; the second turn is sent from memory once it proved equal
  const n = Math.round(o.duration * o.fps), t0 = performance.now(), keep = Number.isInteger(loop) && loop > 0 ? Math.min(n - loop, loop, 90) : 0, kept = []; let same = false;
  for (let i = 0; i < n; i++) {
    const k = loop ? i % loop : i, px = same && kept[k] || draw((o.from || 0) + i / o.fps, ease(n > 1 ? i / (n - 1) : 0));
    if (i < keep) kept.push(px); if (keep > 0 && i === loop) same = kept[0].every((v, j) => v === px[j]);
    const r = await fetch('/__frame', { method: 'POST', body: px }); if (!r.ok) throw new Error('frame sink ' + r.status);
  }
  return { frames: n, msPerFrame: (performance.now() - t0) / n, errors: [] };
}

const world = { shots: { hero: { duration: 3 }, close: { duration: 3 } }, params: { light: 0, speed: 1, slide: '[0,0] m', eye: '[x,y,z] m', target: '[x,y,z] m', eyeTo: '[x,y,z] m', targetTo: '[x,y,z] m' },
  async capture(o) {
    const { width: W, height: H } = o, p = { light: 0, speed: 1, slide: [0, 0], ...o.params }, src = await (await fetch('/' + file)).text(); canvas.width = W; canvas.height = H;
    for (const k of ['slide', 'eye']) if (o.params?.[k] && !src.includes(k === 'eye' ? 'uEye' : 'uSlide')) throw new Error(`this world has no "${k}": its camera is fixed`);
    if (!!p.eye !== !!p.target) throw new Error('eye and target go together');
    const g = canvas.getContext('webgl2', { preserveDrawingBuffer: true }), P = g.createProgram(), sh = (t, s) => { const x = g.createShader(t); g.shaderSource(x, s); g.compileShader(x); g.attachShader(P, x); return x; };
    sh(g.VERTEX_SHADER, '#version 300 es\nvoid main(){vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(v*2.-1.,0.,1.);}'); const f = sh(g.FRAGMENT_SHADER, src);
    g.linkProgram(P); if (!g.getProgramParameter(P, g.LINK_STATUS)) throw new Error((g.getShaderInfoLog(f) || g.getProgramInfoLog(P) || 'shader').slice(0, 300)); g.useProgram(P);
    const u = (n) => g.getUniformLocation(P, n), one = new Uint8Array(4); let N = 16, warm = 0; world.sized = false; g.uniform2f(u('uResolution'), W, H); g.uniform1i(u('uCamMode'), o.shot === 'close' ? 1 : 0); g.uniform1i(u('uLightMode'), p.light); g.uniform1i(u('uLoop'), 1); g.enable(g.SCISSOR_TEST);
    const still = p.slide[0] === p.slide[1] && !p.eye;
    return run(o, (t, k) => {
      g.uniform1f(u('uTime'), t * p.speed); g.uniform1f(u('uSlide'), p.slide[0] + (p.slide[1] - p.slide[0]) * k);
      if (p.eye) { g.uniform3fv(u('uEye'), mix(p.eye, p.eyeTo || p.eye, k)); g.uniform3fv(u('uTarget'), mix(p.target, p.targetTo || p.target, k)); }
      // in tiles, each waited for: one long draw makes the system reset the video card. Waiting is dear for a light scene (256 tiles
      // took 390 ms where 16 take 32), so the first frame finds the largest tile that stays under 150 ms
      const first = N === 16 && !world.sized; let worst = 0;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const a = performance.now(); g.scissor(Math.floor(x * W / N), Math.floor(y * H / N), Math.ceil(W / N), Math.ceil(H / N)); g.drawArrays(g.TRIANGLES, 0, 3); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, one); worst = Math.max(worst, performance.now() - a); }
      if (first && ++warm > 1) { world.sized = true; N = worst * 16 < 150 ? 4 : worst * 4 < 150 ? 8 : 16; }
      return get(g, W, H);
    }, still ? 3 * o.fps / p.speed : 0);
  } };

const cloud = { shots: Object.fromEntries(['gold', 'silver', 'dawn', 'alpine', 'ember', 'storm', 'moon'].map((k) => [k, { duration: 5 }])),
  params: { seed: 18, speed: 4, move: '[0,0,0] km', yaw: 0, zoom: 1, density: 1, erosion: 1.38, haze: 1, rays: 1, exposure: 0, elevation: 'deg', bearing: 'deg' },
  async capture(o) {
    const M = await import('/vendor/cloud-lab/index.mjs'); canvas.width = o.width; canvas.height = o.height; const { speed = 4, move = [0, 0, 0], yaw = 0, zoom = 1, ...p } = o.params || {};
    const E = await M.createCloudRenderer(canvas), g = canvas.getContext('webgl2'), s = M.scene({ ...p, cloud: file, lighting: o.shot }), b = M.frame(file, o.width / o.height), d = M.direction(b.yaw, b.pitch), far = M.clouds[file].distance * (1 - 1 / zoom), pos = b.position.map((v, i) => v + d[i] * far);
    return run(o, (t, k) => { E.still(s, { ...b, yaw: b.yaw + yaw * k * Math.PI / 180, position: pos.map((v, i) => v + move[i] * k) }, t * speed, o.q?.subframes || 3); return get(g, o.width, o.height); });
  } };

window.phx = { effect: { world, cloud }[kind], ready: true, capture: (o) => ({ world, cloud })[kind].capture(o) };
