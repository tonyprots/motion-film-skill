// The sky of the film (Takram, engine/lib/skies.js) for the water of vendor/web-ocean: a frame through the same camera and five
// faces for the reflections, all in linear light. The grain of the sky is the same in every frame, so it does not boil.
import * as T from 'three'; import { skies } from '/engine/lib/skies.js';
const box = Object.assign(document.createElement('div'), { hidden: true }), D = Math.PI / 180; document.body.append(box); let A, B, clear = 0;
async function make(W, H, fov, o) { C.W = W; C.H = H; const S = await skies(box, { fov, exposure: 1, assets: '/library/skies', ...o }); S.W = W; S.H = H; S.composer.passes[3].enabled = false; S.up0 = S.camera.up.clone(); return S; }
function look(S, p, d, u) { // axes of the water: x east, y up, z south
  S.camera.up.copy(S.up0); if (u) S.camera.up.set(u[0], -u[2], u[1]).applyQuaternion(S.scene.quaternion); const h = Math.max(p.y, 2);
  S.fly([p.x, -p.z, h], [p.x + d[0] * 1e3, -p.z - d[2] * 1e3, h + d[1] * 1e3]);
}
// n passes are summed on the video card and read once: twelve readings of a 1080p frame cost more than the picture
const sum = new T.Scene(), eye = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1), mat = new T.ShaderMaterial({ uniforms: { map: { value: null }, k: { value: 1 } }, blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneFactor, depthTest: false, depthWrite: false,
  vertexShader: 'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'varying vec2 u;uniform sampler2D map;uniform float k;void main(){gl_FragColor=vec4(min(texture2D(map,u).rgb,4000.)*k,k);}' });
const quad = new T.Mesh(new T.PlaneGeometry(2, 2), mat); quad.frustumCulled = false; sum.add(quad);
// the grain at the lit edges of the clouds: neighbours of a similar brightness are averaged, real edges stay
const soft = new T.ShaderMaterial({ uniforms: { map: { value: null } }, depthTest: false, depthWrite: false, vertexShader: mat.vertexShader, fragmentShader: `varying vec2 u;uniform sampler2D map;
  vec3 at(ivec2 p){return texelFetch(map,clamp(p,ivec2(0),textureSize(map,0)-1),0).rgb;}float l(vec3 c){float y=dot(c,vec3(.2126,.7152,.0722))*20.;return y/(1.+y);}
  void main(){ivec2 p=ivec2(gl_FragCoord.xy);vec3 c=at(p),m=vec3(0.);float n=0.;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec3 v=at(p+ivec2(x,y));m+=v/(1.+20.*l(v));n+=1./(1.+20.*l(v));}float b=l(m/n);vec3 s=vec3(0.);float w=0.;
  for(int y=-3;y<=3;y++)for(int x=-3;x<=3;x++){vec3 v=at(p+ivec2(x,y));float d=l(v)-b,k=exp(-float(x*x+y*y)/7.-d*d*90.);s+=v*k;w+=k;}gl_FragColor=vec4(dot(c,vec3(1.))>60.?c:s/max(w,1e-4),1.);}` });
function draw(S, t, n = 1) {
  S.clouds.localWeatherOffset.set(SKY.at[0] + S.wind[0] * t / 4e4, SKY.at[1] + S.wind[1] * t / 4e4);
  let from = S.composer.outputBuffer; const R = S.renderer; if (n > 1) { S.sum ||= new T.WebGLRenderTarget(S.W, S.H, { type: T.HalfFloatType, depthBuffer: false }); R.setRenderTarget(S.sum); R.setClearColor(0, 0); R.clear(); }
  // the shadows of the clouds are the same in every pass of a frame: computed in the first one
  const sh = S.clouds.shadowPass, up = sh.update; for (let k = 0; k < n; k++) { sh.update = k ? () => {} : up; S.clouds.frame = (k * 7) % 64; S.composer.render(0); if (n > 1) { mat.uniforms.map.value = from.texture; mat.uniforms.k.value = 1 / n; R.autoClear = false; R.setRenderTarget(S.sum); R.render(sum, eye); R.autoClear = true; } }
  sh.update = up; if (n > 1) { S.out ||= S.sum.clone(); soft.uniforms.map.value = S.sum.texture; quad.material = soft; R.setRenderTarget(S.out); R.render(sum, eye); quad.material = mat; from = S.out; } const px = new Uint16Array(S.W * S.H * 4); R.readRenderTargetPixels(from, 0, 0, S.W, S.H, px); R.setRenderTarget(null); return px;
}
export const SKY = { sunVis: 1, at: [0, 0],
  async init(W, H, cam, P, o) {
    this.at = o.at; const s = { cover: o.cover, wind: o.wind }; A = await make(W, H, cam.fovY / D, s); B = await make(256, 256, 90, s); B.air.sun = false;
    B.clouds.coverage = 0; this.light(0, cam, P); clear = this.raw; B.clouds.coverage = o.cover;
  },
  light(t, cam, P) { // the share of the sun that gets through the clouds: a narrow frame straight at the disc
    const e = P.sunElev * D, a = P.sunAzim * D, fov = (v, sun) => { B.air.sun = sun; B.camera.fov = v; B.camera.updateProjectionMatrix(); }; B.sun(P.sunElev, P.sunAzim); fov(0.3, true);
    look(B, cam, [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]); const p = draw(B, t); let s = 0, n = 0;
    for (let i = 1; i < p.length; i += 64) { s += T.DataUtils.fromHalfFloat(p[i]); n++; } this.raw = s / n; this.sunVis = clear ? Math.min(1, this.raw / clear) : 1; fov(90, false);
  },
  shoot(t, cam, P, n, put) {
    A.sun(P.sunElev, P.sunAzim); const c = Math.cos(cam.pitch); look(A, cam, [c * Math.sin(cam.yaw), Math.sin(cam.pitch), -c * Math.cos(cam.yaw)]);
    put(draw(A, t, n), A.W, A.H, 0, false);
    this.light(t, cam, P); [[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 1, 0]].forEach((d, i) => { look(B, cam, d, i === 4 ? [0, 0, -1] : null); put(draw(B, t), 256, 256, i, true); });
  } };
