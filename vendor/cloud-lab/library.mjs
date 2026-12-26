// All distances are in kilometres. Camera angles are radians, artist controls degrees.
export const clouds = {
  cumulus: {kind:0, name:'Cumulus', span:[11.6, 7.5, 11.6], center:2, focus:[.17,1.94,0], distance:9.27, pitch:.035, fov:40.5, extinction:36},
  cumulonimbus: {kind:1, name:'Cumulonimbus', span:[21,14,17], center:5, focus:[-.35,5.18,0], distance:20, pitch:.025, fov:40, extinction:24},
  cirrus: {kind:2, name:'Cirrus', span:[24,9,17], center:3, focus:[0,2.86,0], distance:13.1, pitch:.25, fov:42, extinction:2.25},
  lenticular: {kind:3, name:'Lenticular', span:[16,8,12], center:2, focus:[0,2.12,0], distance:11.5, pitch:.16, fov:36, extinction:19},
  mammatus: {kind:4, name:'Mammatus', span:[21,9,21], center:2.2, focus:[0,2.13,-1.97], distance:6.45, pitch:.48, fov:59, extinction:19},
  stratocumulus: {kind:5, name:'Stratocumulus', span:[21,6,21], center:1.1, focus:[0,1.25,0], distance:7.6, pitch:-.39, fov:51, extinction:20},
  supercell: {kind:6, name:'Supercell', span:[23,12,21], center:3.3, focus:[0,3.85,0], distance:17.1, pitch:.079, fov:42, extinction:27},
  sea: {kind:7, name:'Sea of clouds', span:[24,7,24], center:1.3, focus:[0,1.94,0], distance:6.9, pitch:-.17, fov:50, extinction:21}
};

// Linear RGB. Separate sky, scattered skylight and key spectra let the cloud
// keep a cool fill even when the direct beam is strongly reddened.
export const lighting = {
  alpine: {name:'High altitude', bearing:73, elevation:38,
    zenith:[.006,.062,.215], horizon:[.52,.89,1.32], below:[.076,.22,.47],
    direct:[2.68,2.53,2.32], sky:[.32,.52,.83], bounce:[.13,.16,.23], mist:.62, halo:.32},
  silver: {name:'Silver lining', bearing:-11, elevation:12.4,
    zenith:[.008,.029,.082], horizon:[.17,.26,.38], below:[.042,.076,.135],
    direct:[2.44,2.43,2.36], sky:[.29,.4,.6], bounce:[.072,.092,.14], mist:.77, halo:1.06},
  dawn: {name:'Pastel dawn', bearing:-54, elevation:7,
    zenith:[.049,.135,.38], horizon:[1.35,.77,.62], below:[.167,.137,.29],
    direct:[3.45,1.49,.93], sky:[.62,.52,.91], bounce:[.21,.147,.24], mist:.86, halo:.67},
  gold: {name:'Golden hour', bearing:56, elevation:13,
    zenith:[.009,.061,.185], horizon:[.96,.69,.49], below:[.047,.121,.248],
    direct:[4.84,2.27,.89], sky:[.24,.37,.65], bounce:[.089,.105,.152], mist:1.04, halo:.92},
  ember: {name:'Afterglow', bearing:-19, elevation:2,
    zenith:[.012,.015,.056], horizon:[1.17,.228,.071], below:[.061,.024,.064],
    direct:[5.85,1.04,.25], sky:[.255,.153,.34], bounce:[.112,.039,.056], mist:1.15, halo:1.14},
  storm: {name:'Storm light', bearing:32, elevation:9,
    zenith:[.01,.025,.041], horizon:[.257,.334,.34], below:[.022,.051,.077],
    direct:[1.71,1.64,1.29], sky:[.11,.19,.26], bounce:[.056,.076,.1], mist:1.32, halo:.745},
  moon: {name:'Moonlight', bearing:21, elevation:11.5,
    zenith:[.002,.004,.016], horizon:[.037,.08,.16], below:[.003,.009,.034],
    direct:[.292,.51,.84], sky:[.047,.093,.2], bounce:[.011,.021,.041], mist:.78, halo:.52}
};
export const defaults = Object.freeze({
  cloud:'cumulus', lighting:'gold', seed:18, density:1, erosion:1.38, wind:1,
  scattering:1, rays:1, exposure:0, haze:1,
  shear:.36, lift:.55, swirl:.32, pass:0, reveal:1, slice:0, assembly:1
});
function angles(id){
  const {bearing,elevation}=lighting[id];
  return {bearing,elevation};
}
export function scene(options={}){
  const id=Object.hasOwn(lighting,options.lighting)?options.lighting:defaults.lighting;
  const cloud=Object.hasOwn(clouds,options.cloud)?options.cloud:defaults.cloud;
  return {...defaults,...angles(id),...options,lighting:id,cloud,seed:(options.seed??defaults.seed)>>>0};
}
export const rad=Math.PI/180;
export function direction(yaw,pitch){
  return [Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)];
}
export function orbit(target,distance,yaw,pitch,fov){
  const f=direction(yaw,pitch);
  return {position:target.map((x,i)=>x-distance*f[i]),yaw,pitch,fov};
}
export function frame(cloud,aspect=16/9){
  const {focus,distance,pitch,fov}=clouds[cloud];
  return orbit(focus,distance*Math.pow(Math.max(1,1.53/aspect),.68),0,pitch,fov);
}
