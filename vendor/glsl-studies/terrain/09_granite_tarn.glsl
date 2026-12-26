#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-09-granite-tarn
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// High Sierra glacially scoured granite tarn: pale exfoliating slabs, snow crevices, mirror reflection.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uCamMode,uLightMode;
uniform int uView, uLight, uDebug;
uniform float uTime;
uniform float uSlide;    // lateral camera translation in metres
uniform bool uReference; // finer primary traversal for intersection checks
uniform vec3 uEye, uTarget;
out vec4 fragColor;

float sat(float x) { return clamp(x, 0., 1.); }
float band(float a, float b, float x) { return smoothstep(a, b, x); }

float hash(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.x + a.y) * a.z);
}
float n(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
const mat2 R = mat2(.8, .6, -.6, .8);
float fb(vec2 p) {
  return .54 * n(p) + .27 * n(R * p * 2.03 + 17.) + .13 * n(p * 4.19 - 8.) +
         .06 * n(R * p * 8.37);
}
float ridge(vec2 p) { return 1. - abs(2. * fb(p) - 1.); }

const float UNIT = 24., FAR = 1300., SLOPE = 5.5, HAZE = 580., WDEPTH = 1.15;
const vec3 WATERC = vec3(.006, .115, .117);
const vec3 EYE=vec3(-9,5.7,-16),LOOK=vec3(-2,1.2,46);
const vec3 CLOSE=vec3(-10.7,1.21,-11),CLOOK=vec3(-8.6,1.28,-8);
const vec3 REVERSE=vec3(20,5,73),RLOOK=vec3(-8,1,-15);
const vec3 SUN=vec3(-.94,.37,.12);
vec2 grainAxis(vec2 p){return mat2(.96,.28,-.28,.96)*p;}
// Open joints follow two intersecting fracture sets.
float jointGap(vec2 a){
 float warp=.18*(fb(a*.93)-.5);
 float j=abs(n(a*vec2(.24,.048)+11.)-.47+warp*.26);
 float k=abs(n(vec2(a.x*.08,a.y*.35+a.x*.125))-.51+warp*.48);
 return min(j+.08*band(.53,.74,n(a*.41+38.)),k*1.3+.08*band(.55,.78,n(a*.33)));
}
// Joint-bounded chips embedded in the surface. Radii kept inside the cell.
bool secondary=false;
float chips(vec2 p,float size){
 vec2 id=floor(p/size);
 float k=hash(id+12.);
 vec2 d=fract(p/size)-.5-.24*(vec2(hash(id),hash(id-19.))-.5);
 float theta=hash(id+58.)*4.7;
 vec2 axis=vec2(cos(theta),sin(theta));
 d=mat2(axis,vec2(-axis.y,axis.x))*d;
 float r=.077+.293*k*k;
 float flank=max(abs(d.x)*(1.03+.58*hash(id-8.)),abs(d.y));
 float face=max(flank,dot(d,vec2(.72,.92)));
 float cap=(.34+.55*hash(id+7.))*r+.43*d.y-.16*d.x;
 cap=min(cap,1.07*r-.72*d.y+.49*d.x);
 cap-=.074*r*n(19.*d+id);
 return size*max(0.,min(cap,2.25*(r-max(face,length(d)))));
}
float height(vec2 p){
 vec2 a=grainAxis(p);
 float range=length(p-vec2(0,24));
 if(range>96.){
   vec2 q=p+vec2(22.*fb(p*.018),16.*fb(p*.03+44.));
   // Stepped cirque rim. A tilted summit block drops into a wide hanging valley.
   vec2 l=q-vec2(-97,277);
   float roof=min(64.+.21*l.x-.56*abs(l.y),88.-1.46*(l.x+3.)-.29*l.y);
   roof=min(roof,116.+1.04*l.x-.52*abs(l.y));
   float notch=abs(l.x+.28*l.y+8.);
   roof-=17.*(1.-band(.4,6.,notch));
   float buttress=57.-.43*abs(q.x+128.)-.51*abs(q.y-186.);
   float apron=32.-.14*abs(q.x+35.)-.37*abs(q.y-205.);
   vec2 back=q-vec2(43.,590.);
   float behind=129.-.28*abs(back.x)-.58*abs(back.y);
   vec2 fault=vec2(p.x+.28*p.y,p.y*.62);
   float cut=abs(fb(fault*.048)-.53);
   float relief=fb(q*.019)-.47;
   float base=max(max(roof,buttress),apron)+34.*relief-19.*cut+4.*(ridge(fault*.19)-.5);
   base=max(base,behind+92.*(fb(q*.012)-.5)-22.*cut+9.*ridge(q*.082));
   // A massive exfoliation dome with a plucked west face and a low col.
   vec2 dome=p-vec2(73.,173.);
   float cap=66.-.006*dome.x*dome.x-.018*dome.y*dome.y;
   cap=min(cap,54.+2.85*(dome.x+24.)+.43*dome.y);
   float col=1.-band(6.,32.,abs(p.x-68.-.24*(p.y-235.)));
   base-=col*24.*band(160.,218.,p.y)*(1.-band(316.,400.,p.y));
   // Unloading along a sloping surface, later split by a cross-joint.
   vec2 u=dome+vec2(2.6,-1.2)*(fb(p*.093)-.5);
   float split=u.x+.21*u.y-2.;
   float horn=min(65.-.28*abs(u.x+11.)-.63*abs(u.y+4.),57.-2.68*split);
   horn=min(horn,34.+2.91*(u.x+23.)+.42*u.y);
   cap=min(cap-6.,48.+.36*u.x+.41*u.y+9.);
   cap=max(cap,horn);
   float bench=abs(u.y+.37*u.x+17.);
   float joint=abs(u.x-.58*u.y+19.);
   float flake=fb(R*p*.29);
   cap-=7.*(1.-band(.4,3.8,joint))*band(7.,26.,-u.y);
   cap-=3.4*(1.-band(.06,1.65,bench))*(1.-band(-4.,4.,u.x));
   cap+=5.*(flake-.5)+11.*(fb(p*.064)-.53);
   cap+=2.2*band(.49,.59,n(R*p*.138+.36*flake));
   base-=44.*band(15.,53.,p.x)*(1.-band(153.,223.,p.y));
   base=max(base,cap);
   return max(6.+9.*fb(p*.028),base*band(96.,134.,range));
 }
 float basin=length((p-vec2(1,26))/vec2(22,32))+.2*(fb(a*.14)-.5);
 float knoll=fb(a*vec2(.063,.04));
 float h=-3.8+(4.5+4.*knoll)*band(.52,1.32,basin);
 h+=band(1.15,2.6,basin)*(15.*knoll+4.*sin(.15*a.x));
 float crest=h+.43*fb(a*vec2(.58,.22));
 float part=n(a*vec2(.195,.145))+.09*fb(a*.94);
 float nearField=1.-band(6.,15.,length(p-vec2(-8,-8)));
 float shelf=0.;
 if(nearField>0.){
 vec2 b=p+vec2(8,8);
 float chip=fb(p*4.6)+.32*n(R*p*17.);
 float fault=b.x-.63*b.y+.21*fb(p*1.8)+.008*chip;
 float ledge=b.y+.58*b.x+.32*fb(p*.94)+.009*chip;
 float toe=max(ledge+.64,b.y-.28*b.x-.26+.17*n(p*2.));
 float plate=min(.39-.052*b.y+.024*b.x,min(.16+1.86*fault,.13+1.26*toe));
 float spur=min(.25+.05*b.x-.066*b.y,min(.07-1.3*fault,.17-1.1*(ledge-.38)));
 shelf=max(.035,max(plate,spur));
 float damage=band(.33,.62,fb(p*.87))*(.34+.66*band(.03,.18,abs(shelf-plate)));
 float breakLine=abs(.68*b.x+b.y-.42+.09*fb(p*3.));
 float scar=1.-band(.007,.038,breakLine);
 shelf-=.069*scar*band(-1.8,.0,b.x);
 shelf-=.056*band(.42,.57,n(p*1.43))*band(.015,.14,abs(shelf-.39))*band(.12,.32,shelf);
 shelf-=.052*(1.-band(.008,.053,abs(ledge+.31*fault-1.)))*damage;
 vec2 split=R*p+vec2(.54,-1.17)*(crest+shelf);
 shelf+=.005*(chip-.6)+.055*fb(p*1.55)+(.009+.031*damage)*(n(split*10.)-.5);
 shelf-=.028*band(.53,.62,n(split*2.2))*damage;
 }
 crest+=mix(.39*band(.46,.58,part)+.16*band(.65,.74,part+.048*n(p*2.8))+.071*(fb(R*p*3.7+crest)-.5),shelf,nearField);
 crest-=.145*(1.-band(.0,.021,jointGap(a)))*band(.16,.58,part);
 // Rockfall toes reach the water below the fractured shoulders.
 if(abs(crest)<1.4){
   float bank=band(.34,.61,fb(p*.18+7.)+.1*n(p*.51))*(1.-band(.53,1.4,abs(crest)));
   crest+=bank*(chips(p+vec2(1.2,3.),3.8)+chips(R*p+7.2,1.24));
 }
 if(secondary)return mix(crest,6.+9.*fb(p*.028),band(64.,96.,range));
 float debris=band(.52,.73,fb(a*.61)+.23*(1.-band(.0,.085,jointGap(a))))*(1.-band(1.,3.,crest));
 // Loose debris collects on treads, away from steep exfoliation fronts.
 debris*=band(.04,.09,abs(part-.525))*band(.022,.055,abs(part-.69));
 float strand=(1.-band(.34,1.16,abs(crest)))*band(.21,.63,n(a*.44));
 crest+=strand*(chips(R*p+.51,1.65)+chips(a+.64,.56));
 crest+=debris*(chips(R*p,.68)+chips(p+.23,.27)+chips(a,.147));
 crest+=band(4.,12.,crest)*band(.42,.67,knoll)*(chips(p,3.35)+chips(a,1.3));
 return mix(crest,6.+9.*fb(p*.028),band(64.,96.,range));
}
float water(vec2 p) { return 0.; }

vec3 material(vec3 p, vec3 N, float px) {
  vec2 a = grainAxis(p.xz);
  float seam=jointGap(a);
  float weather=fb(a*.58);
  vec3 w=N*N; w*=w; w/=dot(w,vec3(1));
  vec3 m=p*4.6;
  float grit=dot(w,vec3(fb(m.yz),fb(m.xz),fb(m.xy)));
  vec3 g=p*237.+5.9*m.yzx;
  float fleck=dot(w,vec3(n(g.yz),n(g.xz),n(g.xy)));
  float quartz=dot(w,vec3(n(m.yz*7.),n(m.xz*7.),n(m.xy*7.)));
  float grain=mix(1.,.58+.55*quartz+.29*grit,1.-band(.016,.046,px));
  grain*=mix(1.,.49+.75*fleck+.24*band(.49,.7,fleck),1.-band(.002,.009,px));
  float stripe=fb(a*vec2(2.1,1.26)+p.y);
  vec3 rock=mix(vec3(.085,.092,.11),vec3(.62,.59,.53),sat(weather+.90*(grit-.5)+.40*(stripe-.5)));
  float resolved=1.-band(.042,.24,px);
  vec3 patina=mix(vec3(.094,.09,.097),vec3(.48,.426,.38),fb(p.xz*.64+p.y*.22));
  float runoff=fb(vec2(.57*p.x+.33*p.z,.23*p.y+.31*p.z)+.45*grit);
  patina*=.14+runoff*1.42+.31*grit;
  rock=mix(patina,rock,resolved);
  float stain=fb(a*2.+7.)+.22*grit;
  float moss=resolved*(1.-band(.025,.115,seam))*band(.36,.74,N.y)*band(.58,.71,stain+.26*(quartz-.5))*band(.1,.48,p.y);
  float polish=(.28+.72*band(.015,.08,seam))*band(.81,.97,N.y)*band(.27,.61,weather+.17*grit)*(1.-band(.009,.032,px));
  vec2 run=mat2(.92,.392,-.392,.92)*a;
  run.x+=.05*fb(run*.42)+.017*fb(run*1.15)+.004*grit;
  float gouge=band(.66,.79,n(run*vec2(14.,.73)))*band(.29,.57,grit);
  float hair=band(.71,.88,n(run*vec2(74.,2.1)))*(1.-band(.003,.011,px));
  rock=mix(rock,vec3(.47,.45,.41),.26*polish);
  rock*=1.-polish*((.21*gouge+.37*hair)*band(.34,.64,fb(run*vec2(.94,.51)+14.)));
  // Aplite stringers cross fresher joint faces as well as glacial polish.
  float vein=abs(.34*p.x+.46*p.z+p.y+.19*fb(p.xz*2.4+p.y)+.055*grit+4.52);
  rock+=vec3(.23,.205,.18)*(1.-band(.008,.042,vein))*resolved;
  // Interlocking quartz and dark inclusions on every face.
  vec3 crystal=vec3(n(R*m.yz*15.+4.),n(R*m.xz*15.+4.),n(R*m.xy*15.+4.));
  float f=dot(w,crystal);
  float mineral=.39*band(.61,.80,f)-.54*(1.-band(.21,.38,f));
  rock*=1.+(1.-band(.012,.031,px))*mineral*(.35+.88*grit);
  vec3 col=mix(rock,vec3(.115,.122,.028),moss)*grain;
  col*=1.-.51*(1.-band(.0,.034,seam))*resolved;
  // Sheltered late-summer alpine snow patches on high cirque benches
  float drift=fb(p.xz*.057+7.);
  float snow=band(52.,88.,p.y+14.*(drift-.5))*band(27.,55.,p.y+21.*(drift-.52))*band(.27,.40,N.y+.19*N.x+.47*(drift-.5)+.18*(grit-.5));
  col = mix(col, vec3(1.25, 1.43, 1.62), snow * .92);
  return col * (.56 + .44 * band(.06, 1.15, p.y));
}

vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  // Crisp high-altitude cobalt Sierra sky
  vec3 zenith = vec3(.016, .092, .246);
  vec3 horizon = mix(vec3(.74, .88, 1.16), vec3(.95, .82, .66), pow(s, 3.));
  vec3 c = mix(horizon, zenith, pow(sat(y), .225));
  c += vec3(.45, .30, .15) * pow(s, 7.) * (1. - .55 * sat(y));
  vec2 q = v.xz / (y + .055);
  q = R * q * vec2(.88, 1.23) + vec2(36., 9.);
  // Two translated cloud fields crossfade where each wraps.
  float clock=fract(uTime/3.);
  float other=fract(clock+.5);
  vec2 drift=vec2(.073,-.019);
  vec2 a=q-clock*drift, b=q-other*drift;
  float blend=.5-.5*cos(6.2831853*clock);
  float cirrus=mix(fb(b*1.32)+.33*fb(b*6.),fb(a*1.32)+.33*fb(a*6.),blend);
  cirrus+=.14*mix(fb(b*15.),fb(a*15.),blend);
  float vapor = band(.77,1.07,cirrus) * band(.07,.26,y);
  vec3 cDark = mix(vec3(.44, .52, .64), vec3(.72, .70, .68), pow(s, 3.));
  vec3 cLit = vec3(1.26, 1.18, 1.02);
  c = mix(c, mix(cDark, cLit, band(.66, .91, cirrus) * (.55 + .45 * pow(s, 2.))), vapor * .88);
  c += vec3(.60, .42, .20) * pow(s, 28.) + vec3(3.0, 2.4, 1.7) * band(.99965, .99995, s);
  return c;
}

vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  return clamp(m2 * (a / b), 0., 1.);
}

vec3 sampleScene(vec2 pixel) {
  secondary=false; // Both antialiasing samples start with full terrain relief.
  vec3 eye = EYE, look = LOOK;
  if (uView == 1 || (uView==0 && uCamMode==1)) {
    eye = CLOSE;
    look = CLOOK;
  }
  if (uView == 2) {
    eye = REVERSE;
    look = RLOOK;
  }
  if (length(uEye - uTarget) > .001) {
    eye = uEye;
    look = uTarget;
  } else {
    if(uView!=0 || uCamMode==1)eye.y += max(0.,height(eye.xz));

  }
  vec3 f = normalize(look - eye),
       right = normalize(cross(abs(f.y) > .999 ? vec3(0, 0, 1) : vec3(0, 1, 0), f)),
       up = cross(f, right);
  eye += uSlide * right;
  vec2 uv = (2. * pixel - uResolution) / uResolution.y;
  vec3 v = normalize(f + .50 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLightMode==3 ? vec3(.18,.32,1.) : uLight == 2 || uLightMode==2 ? vec3(.8, .17, .4) : SUN);

  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = 0., ceiling = 200.;
  float rise = v.y - grade * v.z;
  float above = eye.y - grade * eye.z - ceiling;
  if (above > 0.)
    t = rise < 0. ? above / -rise : FAR + 1.;
  for (int i = 0; i < 2200; i++) {
    steps = i;
    if (t > FAR)
      break;
    vec3 p = eye + t * v;
    if (p.y - grade * p.z > ceiling + .01 && rise >= 0.) {
      t = FAR + 1.;
      break;
    }
    gap = p.y - max(height(p.xz), water(p.xz));
    if (gap <= 0.) {
      hit = true;
      break;
    }
    lo = t;
    t += max((uReference ? .45 : 1.) *
                 max(UNIT * .00024, t * .62 * (i < (uReference ? 920 : 460) ? .0015 : .005)),
             min(gap / (.18 + max(0., -v.y) + (uReference ? SLOPE * 1.85 : SLOPE) * length(v.xz)),
                 FAR * .012));
    if (!uReference && i == 899)
      break;
  }

  vec3 sunCol = uLight == 1 ? vec3(1.55, 1.50, 1.38) : vec3(2.81, 1.82, 1.02);
  vec3 skyAmb = vec3(.218, .333, .484);
  vec3 color = sky(v, sun);

  if (hit) {
    for (int i = 0; i < 7; i++) {
      float m = (t + lo) * .5;
      vec3 p = eye + m * v;
      if (p.y > max(height(p.xz), water(p.xz)))
        lo = m;
      else
        t = m;
    }
    vec3 p = eye + t * v;
    vec2 q = p.xz;
    float ground = height(q), level = water(q), depth = max(0., level - ground);
    float footprint = max(.0001, t / uResolution.y);
    float e = max( .004, footprint * .96);
    vec2 dx = vec2(e, 0.);
    float hx = height(q + dx) - height(q - dx), hz = height(q + dx.yx) - height(q - dx.yx);
    vec3 normal = normalize(vec3(-hx, 2. * e, -hz));
    vec3 albedo = material(vec3(q.x, ground, q.y), normal, footprint);
    vec3 wetBed=albedo;
    if(depth<=0.){
      float grain = fb(q / (UNIT * .027)+p.y*.57);
      float bumpScale = UNIT * .025;
      vec2 b = q / bumpScale + vec2(p.y / bumpScale * .65, 0.);
      float fade = 1. - band(.12, .8, footprint / bumpScale);
      normal = normalize(
          normal +
          fade * .24 * vec3(n(b + .1) - n(b - .1), 0., n(b + vec2(.1, -.1)) - n(b - vec2(.1, -.1))));
      albedo *=
          .88 + .19 * grain + .12 * (n(b * 6.) - .5) * (1. - band(.03, .18, footprint / bumpScale));
      float vis = 1.;
      float reach = max(.028, footprint*1.4);
      for (int i = 0; i < 64; i++) {
        vec3 a = p + sun * reach;
        float g = a.y - height(a.xz);
        vis = min(vis, sat(.5 + g / (.006 + reach * .065)));
        if (vis < .001)
          break;
        reach += clamp(g * .57, reach * .105 + .014, reach * .25 + UNIT * .032);
      }
      float nd = max(dot(normal, sun), 0.);
      vec3 illum = skyAmb * (.45 + .55 * normal.y) + sunCol * nd * vis;
      float occlusion=0.;
      for(int j=0;j<4;j++){
        float d=.055*exp2(float(j)*1.8);
        vec3 test=p+normal*d;
        occlusion+=.19*sat((height(test.xz)-test.y+d*.85)/d);
      }
      color = albedo * illum*(1.-occlusion);
      // Wet shore & glacially polished granite mica sheen
      float wet = 1. - band(.045, .47, ground+.083*(grain-.5));
      float varnish=band(.67,.96,normal.y)*band(.25,.65,grain);
      color*=1.-.28*wet;
      color+=skyAmb*(.16*varnish+.29*wet)*pow(1.-sat(dot(normal,-v)),4.);
      vec3 hv = (sun-v)/max(.0001,length(sun-v));
      color += sunCol * pow(max(dot(normal, hv), 0.), 42.) * (.042 + .16 * wet) * vis;

    } else {
      // Free surface slopes of intersecting wind waves. Integer cycle counts
      // approximate deep-water dispersion over the three-second interval.
      float phase=6.28318530718*fract(uTime/3.);

      float fetch=band(.0,.42,depth)*(.08+1.29*band(.26,.66,fb(R*q*vec2(.08,.21))))*(.45+.55*band(.16,1.6,depth));
      vec2 slopes=vec2(0);
      for(int k=0;k<7;k++){
        float i=float(k), harmonic=2.+floor(i*.78);
        vec2 dir=vec2(cos(.6+.72*sin(i*17.)),sin(.6+.72*sin(i*17.)));
        float wave=.447*harmonic*harmonic;
        float filterWidth=footprint*wave*max(.35,abs(dot(dir,v.xz)))/max(.075,-v.y);
        slopes+=dir*(1.-band(.72,3.,filterWidth))*cos(wave*dot(dir,q)-phase*harmonic+3.*n(q*.31+i*13.)+i*4.)*.0039;
      }
      vec3 wn=normalize(vec3(slopes.x*fetch,1.,slopes.y*fetch));
      vec3 refl=reflect(v,wn);
      vec3 reflected=sky(refl,sun);
      secondary=true;
      float rt=.045, last=0.;
      for(int ri=0;ri<174;ri++){
        vec3 rp=p+refl*rt;
        float h=height(rp.xz);
        if(rp.y<h){
          for(int j=0;j<5;j++){
            float m=.5*(last+rt);
            vec3 b=p+refl*m;
            if(b.y>height(b.xz))last=m;else rt=m;
          }
          rp=p+refl*rt;
          float rpx=(t+rt)*max(.00195+.0014*fetch,1./uResolution.y);
          vec2 e2=vec2(.035+rpx*1.4,0);
          vec3 rn=normalize(vec3(height(rp.xz-e2)-height(rp.xz+e2),2.*e2.x,height(rp.xz-e2.yx)-height(rp.xz+e2.yx)));
          float shadow=1.;
          for(float d=.32;d<110.;d*=1.72){
            if(shadow<.001)break;
            vec3 s=rp+sun*d;
            shadow=min(shadow,band(-.14,.15,(s.y-height(s.xz)+.03)/d));
          }
          reflected=material(rp,rn,rpx)*(skyAmb*(.45+.55*rn.y)+sunCol*max(0.,dot(rn,sun))*shadow);
          reflected=mix(reflected,vec3(.336,.511,.76),1.-exp(-rt/HAZE));
          break;
        }
        last=rt;
        rt+=clamp((rp.y-h)*.45,.12+rt*.006,16.);
        if(rt>FAR||rp.y>200.)break;
      }
      float fres = .023 + .97 * pow(1. - sat(dot(-v, wn)), 5.);
      color = mix(mix(mix(wetBed,vec3(.125,.15,.13),band(.10,.62,depth)) * .62 * (skyAmb+sunCol*.28), WATERC * (skyAmb + sunCol * .26), 1. - exp(-depth / WDEPTH)),
                  reflected, fres) +
              sunCol * pow(max(dot(refl, sun), 0.), 900.) * 1.3;
      color = mix(wetBed*(skyAmb+sunCol*.33)*.70, color, band(0., WDEPTH * .10, depth));
    }
    float haze = 1. - exp(-t / HAZE);
    color = mix(color, vec3(.336,.511,.76), haze);
    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 2200. : 900.), sat(depth / WDEPTH), t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);
  if (uDebug == 0)
    color = aces(color * 1.04);
  if(uLightMode==1) color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  return pow(max(color,0.),vec3(1./2.2));
}
void main(){
 vec3 sum=vec3(0);
 int count=uDebug==0 ? 2 : 1;
 for(int k=0;k<count;k++){
   vec2 d=count==1 ? vec2(0) : (float(k)-.5)*vec2(.41,-.53);
   sum+=sampleScene(gl_FragCoord.xy+d);
 }
 fragColor=vec4(sum/float(count),1.);
}
