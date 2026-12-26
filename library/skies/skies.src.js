// Небо с настоящей атмосферой и объёмными облаками для motion-film. Движок: @takram/three-clouds + three-atmosphere (Shota Matsuda, MIT).
// Кадр — чистая функция t: накопление между кадрами выключено, ветер задан сдвигом, а не прибавкой.
//   import { skies } from './lib/skies.js';
//   const S = await skies(document.querySelector('[data-scene="hero"]'), { cover: 0.45, wind: [12, 4] });
//   S.frame((t) => { S.sun(18 - t * 1.2, 40); S.fly([0, t * 60, 3400], [300, 1000, 3250]); });      метры: восток, север, вверх
//   C.glDone();
// S.frame возвращает false — небо в этом кадре не считается: сцена не видна.
// Облака и шумы — файлы из library/skies скилла, их кладут в проект: cp -R <skill>/library/skies assets/skies
// Сборка: esbuild skies.src.js --bundle --format=esm --minify --external:three --external:postprocessing --outfile=engine/lib/skies.js (банер — первая строка)
// lat 45 не брать: там стык половин карты облаков, при взгляде на восток и запад облака обрезаны вертикалью.
// S.scene — свои объекты в тех же метрах (MeshBasicMaterial: свет солнца и неба кладёт атмосфера). Слои облаков — S.clouds.cloudLayers.
import * as T from 'three'; import { EffectComposer, EffectPass, NormalPass, RenderPass, ToneMappingEffect, ToneMappingMode, SMAAEffect } from 'postprocessing';
import { AerialPerspectiveEffect, PrecomputedTexturesLoader } from '@takram/three-atmosphere'; import { CLOUD_SHAPE_DETAIL_TEXTURE_SIZE as DS, CLOUD_SHAPE_TEXTURE_SIZE as SS, CloudsEffect } from '@takram/three-clouds'; import { DataTextureLoader, Ellipsoid, Geodetic, parseUint8Array, radians } from '@takram/three-geospatial';
export async function skies(parent, { assets = new URL('../../assets/skies', import.meta.url).href, cover = 0.4, wind = [10, 0], exposure = 10, fov = 55, quality = 'high', lat = 25, z = 0 } = {}) {
  const W = C.W, H = C.H, R = new T.WebGLRenderer({ depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }); R.setPixelRatio(1); R.setSize(W, H, false); R.toneMappingExposure = exposure;
  Object.assign(R.domElement.style, { position: 'absolute', left: 0, top: 0, width: W + 'px', height: H + 'px', zIndex: z, pointerEvents: 'none' }); parent.prepend(R.domElement);
  const zero = new Geodetic(0, radians(lat), 0).toECEF(), frame = Ellipsoid.WGS84.getEastNorthUpFrame(zero), up = Ellipsoid.WGS84.getSurfaceNormal(zero), root = new T.Scene(), scene = new T.Group(), cam = new T.PerspectiveCamera(fov, W / H, 5, 1e6);
  frame.decompose(scene.position, scene.quaternion, scene.scale); root.add(scene); cam.up.copy(up);
  const air = new AerialPerspectiveEffect(cam); air.sky = air.sunLight = air.skyLight = true; const normals = new NormalPass(root, cam); air.normalBuffer = normals.texture;
  const c = new CloudsEffect(cam); c.qualityPreset = quality; c.coverage = cover; c.temporalUpscale = false; c.resolutionScale = 1; c.shadow.temporalPass = false; c.shadow.temporalJitter = false; c.cloudsPass.resolveMaterial.uniforms.temporalAlpha.value = 1; // сглаживание по прошлым кадрам остаётся включённым и без temporalUpscale: доля нового кадра — вся
  c.events.addEventListener('change', e => { if (e.property === 'atmosphereOverlay') air.overlay = c.atmosphereOverlay; if (e.property === 'atmosphereShadow') air.shadow = c.atmosphereShadow; if (e.property === 'atmosphereShadowLength') air.shadowLength = c.atmosphereShadowLength; });
  const K = new EffectComposer(R, { frameBufferType: T.HalfFloatType, multisampling: 0 }); [new RenderPass(root, cam), normals, new EffectPass(cam, c, air), new EffectPass(cam, new SMAAEffect(), new ToneMappingEffect({ mode: ToneMappingMode.AGX }))].forEach(p => K.addPass(p));
  const rep = (t, d3) => { t.wrapS = t.wrapT = T.RepeatWrapping; if (d3) { t.format = T.RedFormat; t.wrapR = T.RepeatWrapping; } t.minFilter = d3 ? T.LinearFilter : T.LinearMipmapLinearFilter; t.magFilter = T.LinearFilter; t.colorSpace = T.NoColorSpace; t.needsUpdate = true; return t; }, vol = n => new DataTextureLoader(T.Data3DTexture, parseUint8Array, { width: n, height: n, depth: n }), img = new T.TextureLoader();
  // шум вместо авторского синего (его в пакете нет): срез шума выбирается по t, поэтому подкадры размытия его усредняют
  let k = 9; const px = new Uint8Array(128 * 128 * 64).map(() => (k = k * 16807 % 2147483647) & 255), st = new T.Data3DTexture(px, 128, 128, 64); st.format = T.RedFormat; st.wrapS = st.wrapT = st.wrapR = T.RepeatWrapping; st.needsUpdate = true; air.stbnTexture = c.stbnTexture = st;
  const [tx, a, b, d, e] = await Promise.all([new PrecomputedTexturesLoader({ format: 'binary', higherOrderScattering: false }).setType(R).loadAsync(assets), img.loadAsync(assets + '/local_weather.png'), vol(SS).loadAsync(assets + '/shape.bin'), vol(DS).loadAsync(assets + '/shape_detail.bin'), img.loadAsync(assets + '/turbulence.png')]);
  Object.assign(air, tx); Object.assign(c, tx); c.localWeatherTexture = rep(a); c.shapeTexture = rep(b, 1); c.shapeDetailTexture = rep(d, 1); c.turbulenceTexture = rep(e);
  const v = new T.Vector3(), put = (p, o) => o.set(p[0], p[1], p[2]).applyMatrix4(frame); let fn = null;
  const S = { scene, camera: cam, renderer: R, composer: K, clouds: c, air, wind,
    sun(elev, az) { const h = radians(elev), q = radians(az); v.set(Math.sin(q) * Math.cos(h), Math.cos(q) * Math.cos(h), Math.sin(h)).transformDirection(frame); air.sunDirection.copy(v); c.sunDirection.copy(v); },
    fly(from, to) { put(from, cam.position); cam.lookAt(put(to, v)); cam.updateMatrixWorld(); },
    frame(f) { fn = f; },
    render(t) { if (fn?.(t) === false) return; c.frame = Math.round(t * 960) % 64; c.localWeatherOffset.set(S.wind[0] * t / 4e4, S.wind[1] * t / 4e4); K.render(0); } };
  S.sun(25, 40); S.fly([0, 0, 500], [300, 1000, 620]); for (let i = 0; i < 3; i++) S.render(0); C.hooks.after.push(t => S.render(t)); return S; // прогрев: первый кадр после загрузки ещё без теней
}
