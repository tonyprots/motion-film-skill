#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-04-clay-badlands
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Painted bentonite clay badlands: dendritic wash, graded tributaries, rills & mineral seams.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uView, uLight, uDebug;
uniform float uSlide;    // lateral camera translation in metres
uniform bool uReference; // finer primary traversal for intersection checks
uniform vec3 uEye, uTarget;
out vec4 fragColor;

float sat(float x) { return clamp(x, 0., 1.); }
float sq(float a) { return a * a; }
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
vec3 cells(vec2 p) {
  vec2 b = floor(p);
  float a = 8., c = 9., k = 0.;
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++) {
      vec2 id = b + vec2(i, j);
      float h = hash(id);
      vec2 v = id + .12 + .76 * vec2(h, hash(id + 37.)) - p;
      float d = dot(v, v);
      if (d < a) {
        c = a;
        a = d;
        k = h;
      } else
        c = min(c, d);
    }
  return vec3(sqrt(a), sqrt(c) - sqrt(a), k);
}

const float FAR=850., SLOPE=6.7, HAZE=255.;
uniform float uTime;
uniform int uCamMode, uLightMode;
const vec3 EYE=vec3(-24,32,-41), LOOK=vec3(14,8,36);
const vec3 CLOSE=vec3(-3,5,-4), CLOOK=vec3(14,-.3,20);
const vec3 REVERSE=vec3(40,32,110), RLOOK=vec3(-13,3,4);

// Meandering graded bed and asymmetric tributary fans.
float channel(vec2 p){
    return p.x-9.*sin(.058*p.y)-3.6*sin(.105*p.y+1.)-3.*(n(p*.105)-.5);
}
float blendLow(float a,float b,float k){
    return min(a,b)-.25/k*sq(max(k-abs(a-b),0.));
}

// Elevation of a valley floor plus transverse side slope, in metres.
float valley(vec2 p,vec2 a,vec2 b,float start,float end,float grade){
    vec2 u=b-a;
    float t=sat(dot(p-a,u)/dot(u,u));
    return mix(start,end,t)+grade*length(p-a-u*t);
}
float height(vec2 p){
    float x=channel(p),d=abs(x);
    vec2 q=vec2(x,p.y)+vec2(2.1,5.4)*(vec2(n(p*.089),n(p*.066+12.))-.5);
    float bank=max(0.,d-.65-7.4*sq(n(p*.072))-.75*n(p*.28));
    float h=bank*bank/(bank+2.)*(.83+.5*n(p*.026));
    h=blendLow(h,valley(q,vec2(0,6),vec2(27,14),0.,4.,.93),4.6);
    h=blendLow(h,valley(q,vec2(27,14),vec2(48,44),4.,11.,1.16),4.6);
    h=blendLow(h,valley(q,vec2(20,12),vec2(37,4),3.,7.,.82),4.6);
    h=blendLow(h,valley(q,vec2(0,52),vec2(39,72),0.,6.,.78),4.6);
    h=blendLow(h,valley(q,vec2(22,63),vec2(32,54),3.4,7.,1.),4.6);
    h=blendLow(h,valley(q,vec2(0,-20),vec2(-33,11),0.,6.,.81),4.6);
    h=blendLow(h,valley(q,vec2(-20,-1),vec2(-25,27),3.6,10.,1.),4.6);
    h=blendLow(h,valley(q,vec2(0,31),vec2(-43,62),0.,6.,.97),4.6);
    h=blendLow(h,valley(q,vec2(-17,43),vec2(-41,38),2.5,9.,.85),4.6);
    h=blendLow(h,valley(q,vec2(0,88),vec2(-52,114),0.,9.,.7),4.6);
    // Headward incision above the two junctions on the eastern bank.
    h=blendLow(h,valley(q,vec2(3,28),vec2(16,32),0.,7.,1.21),1.3);
    h=blendLow(h,valley(q,vec2(12,31),vec2(22,40),5.,14.,1.39),1.1);
    h=blendLow(h,valley(q,vec2(11,30),vec2(23,27),4.8,13.,1.22),.95);
    h=blendLow(h,valley(q,vec2(3,45),vec2(18,52),0.,6.,1.15),2.);
    h=blendLow(h,valley(q,vec2(-5,12),vec2(-15,18),0.,3.,1.2),1.);
    h=blendLow(h,valley(q,vec2(0,69),vec2(68,105),0.,6.,.58),4.);
    h=blendLow(h,valley(q,vec2(24,82),vec2(52,75),2.,7.,.76),2.);
    h=blendLow(h,valley(q,vec2(47,94),vec2(63,130),4.,11.,1.05),3.);
    float regional=fb(R*p*.022);
    float cap=4.+19.*regional+band(138.,235.,p.y)*19.+6.*exp(-sq((p.y-33.)/19.));
    // Remnant of a cemented lens, stripped entirely from the north.
    float outlier=length((p-vec2(27.,28.))*vec2(.79,1.17))+3.*n(p*.21);
    cap=mix(cap,19.5+.6*n(.21*p),1.-band(6.,17.,outlier));
    h=max(0.,blendLow(h,cap,2.5));
    h+=band(.1,4.,h)*(1.9*(fb(.16*R*p)-.5)+.62*(abs(n(.55*p)-.47)-.2));
    vec2 cut=vec2(q.x*.36,q.y-.3*abs(q.x))+.72*vec2(n(p*.48),n(p*.41+17.));
    float soft=band(.28,.66,n(R*p*.08+16.));
    float dendrite=abs(n(cut*.31)-.48);
    h+=band(.2,3.,h)*(.12+.98*soft)*(1.-.75*band(18.,24.,h))*(3.8*(min(dendrite,.32)-.19)+1.15*(abs(n(R*p*.63)-.54)-.22));
    h+=band(.6,4.,h)*(.12+.27*soft)*(abs(n(R*R*p*1.6+.35*n(.81*p))-.53)-.25);
    // Smaller feeder rills converge at the toes of the eastern aprons.
    float toe=max(0.,q.x-3.);
    float along=(q.y-29.-.16*toe)/(.46+.055*toe);
    vec2 run=vec2(toe*.23,along)+.4*vec2(n(.8*p),n(.65*p+7.));
    float gulch=abs(n(run*.63)-.52);
    float head=band(1.,5.,h)*(1.-band(11.,17.,h))*band(1.,7.,toe)*(1.-band(9.,25.,abs(q.y-28.)));
    h-=head*(.43*exp(-sq(gulch/.13))+.17*abs(n(run*1.48)-.5));
    // Friable slopes slough below resistant ledges. Break the long backs
    // where short cross gullies reach the fan.
    float slump=band(.36,.68,n(R*p*.19+2.))*band(1.5,5.,h)*(1.-band(11.,15.,h));
    vec2 scar=R*R*p*.76+.84*vec2(n(.52*p),n(.61*R*p));
    h+=slump*(.54*abs(n(scar)-.55)+.13*n(2.7*scar)-.25);
    float layer=h+.015*p.y+.061*p.x+1.35*fb(.05*p);
    h+=(.3+1.3*n(p*.08))*band(13.,14.4,layer)+(1.4*band(.38,.72,regional)+3.3*(1.-band(6.,14.,outlier)))*band(18.,18.82,layer);
    // Unpaired terraces, flood bars, and splays below tributary mouths.
    float bed=x+4.3*(fb(p*.21)-.5)+1.35*sin(.47*p.y);
    float fork=bed-4.8*(n(p*.12+18.)-.4);
    float flood=1.-band(.06,2.,h);
    float fan=exp(-sq((q.y-6.-.29*q.x)/(1.+.41*abs(q.x-9.))))*
              band(-3.,8.,q.x);
    float terrace=.48*band(.42,.63,fb(p*.24))+.16*abs(bed)+.9*fan;
    float scour=.57*exp(-sq(bed/(.35+1.12*n(p*.19))))+.24*exp(-sq(fork/.52));
    h+=flood*terrace-scour+.056*fb(p*2.8);
    // Collapsed clay fragments concentrate at the edge of the wash.
    if(h<4.){
        float apron=(1.-band(1.,4.,h))*band(.4,.7,n(.83*p+6.));
        vec2 gravel=R*p*(2.65)+.13*vec2(n(p*4.),n(p*4.+7.));
        float chip=band(.56,.81,n(gravel))*(.8+.2*n(gravel*2.4));
        h+=apron*(.096*chip+.028*band(.59,.88,n(p*9.))+.14*band(.68,.87,n(R*p*1.26)));
    }
    return .046*p.y+h;
}
// East-bank scarp retreats beneath the cemented seams. Evaluate in
// 3D for primary rays, shadows and normals so a lip can overhang.
float field(vec3 p){
    float z=p.y-.031*p.z+.061*p.x;
    float notch=.43*exp(-sq((z-12.94)/.34))+.38*exp(-sq((z-18.9)/.31));
    vec2 q=p.xz;
    if(notch>.00001)
        q.x+=notch*band(8.,18.,p.x)*(.24+n(.39*q));
    return p.y-height(q);
}
vec3 material(vec3 p, vec3 N, float px){
    vec2 q=p.xz;
    vec3 weights=mix(N*N,vec3(.33333),.57);
    float weather=weights.y*fb(q*.48)+weights.x*fb(p.zy*.57)+weights.z*fb(p.xy*.57);
    float z=p.y-.031*p.z+.061*p.x+1.35*fb(.05*q)+.84*weather+.19*fb(2.*q);
    float lens=fb(.031*q+13.);
    vec3 iron=vec3(.385,.107,.063), ash=vec3(.30,.265,.265), buff=vec3(.61,.44,.31);
    vec3 c=mix(vec3(.39,.236,.16),ash,band(2.1,2.6,z));
    c=mix(c,buff,band(5.,5.4,z)*(.34+.62*lens));
    c=mix(c,iron,band(14.-7.*lens,14.24-7.*lens,z)*(1.-band(13.,13.5,z))*band(.25,.68,lens));
    c=mix(c,vec3(.26,.19,.155),band(13.3,13.6,z));
    c=mix(c,buff,band(14.3,14.65,z));
    c=mix(c,ash,band(15.9,17.,z));
    c=mix(c,vec3(.55,.32,.17),band(20.,20.4,z));
    c=mix(c,ash,.68*band(.37,.61,weather)*band(.64,.9,N.y));
    // Exposed splintery marl beneath the cap. Beds thin toward the channel.
    float face=1.-band(.54,.87,N.y);
    float seam=z+.24*(fb(q*1.25)-.5);
    float fissile=fb(vec2(seam*3.4,dot(q,vec2(.51,.74)))+.62*weather)-.5;
    float dust=band(.36,.68,weather+.23*(N.y-.5));
    c=mix(c,vec3(.53,.405,.31),dust*.32);
    c=mix(c,vec3(.64,.48,.36),.74*exp(-sq((seam-10.7)/(.05+.22*lens))));
    c*=.81+.36*weather+(.17+.46*face)*fissile*(1.-band(.04,.18,px));
    float bed=channel(q)+4.3*(fb(q*.21)-.5)+1.35*sin(.47*q.y);
    float d=abs(bed);
    float gravel=fb(vec2(bed*1.4,q.y*.99));
    float braid=bed-4.8*(n(.12*q+18.)-.4);
    vec3 silt=mix(vec3(.32,.215,.16),vec3(.51,.35,.225),band(.1,1.45,d+weather-.4));
    silt*=.68+.68*gravel-.24*exp(-sq(braid/.34));
    // Pale clay debris accumulates in sheltered aprons beside the scour.
    float apron=band(.62,.95,N.y)*band(1.3,3.1,d)*(1.-band(3.4,8.,d));
    float shards=band(.59,.82,n(R*q*6.4)+.29*(weather-.5));
    float debris=apron*(.19+.66*shards*(1.-band(.05,.18,px)));
    silt=mix(silt,vec3(.62,.44,.29),debris);
    c=mix(c,silt,.73*debris);
    float low=1.-band(.4,2.,p.y-.046*p.z);
    if(low>0.){
        float chips=band(.4,.7,n(.83*q+6.))*band(.56,.81,n(R*q*2.65));
        vec3 dry=cells(q*5.3+.32*vec2(n(q*14.),n(q*12.+3.)));
        float cracks=(1.-band(.012,.085+px*3.,dry.y))*(1.-band(.006,.04,px));
        silt*=1.+chips*.52-.42*cracks*band(.76,.94,N.y)*band(.29,.59,weather);
    }
    return mix(c,silt,low);
}

// Two overlapping windows on one translating cloud field.
float clouds(vec2 p){
    float t=fract(uTime/3.);
    vec2 drift=vec2(67.,8.);
    return mix(fb((p-drift*t)*.014),fb((p+drift*(1.-t))*.014),band(.08,.92,t));
}
vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  vec3 zenith = vec3(.075, .21, .48);
  vec3 horizon = mix(vec3(.74, .70, .66), vec3(.94, .74, .54), pow(s, 2.5));
  vec3 c = mix(horizon, zenith, pow(sat(y), .48));
  c += vec3(.48, .29, .12) * pow(s, 7.) * (1. - .55 * sat(y));

  float cloud = clouds(v.xz*105./max(.04,y));
  float vapor = band(.48, .70, cloud) * band(.055, .24, y);
  vec3 cCol = mix(vec3(.64, .62, .66), vec3(1.18, 1.02, .84), band(.48, .70, cloud) * (.5 + .5 * pow(s, 2.)));
  c = mix(c, cCol, vapor * .80);
  c += vec3(.60, .40, .18) * pow(s, 28.) + vec3(3.0, 2.4, 1.6) * band(.99965, .99995, s);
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

void main() {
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
    eye.y += .046*eye.z;
    look.y += .046*look.z;
  }
  vec3 f = normalize(look - eye),
       right = normalize(cross(abs(f.y) > .999 ? vec3(0, 0, 1) : vec3(0, 1, 0), f)),
       up = cross(f, right);
  eye += uSlide * right;
  vec2 uv = (2. * gl_FragCoord.xy - uResolution) / uResolution.y;
  vec3 v = normalize(f + (uCamMode==1?.219:.34) * (uv.x * right + uv.y * up));
  // Fixed illumination, moving shadows from broken clouds.
  float angle=.27;
  vec3 sun=normalize(vec3(-cos(angle),.57,sin(angle)));
  if(uLight==1) sun=normalize(vec3(.32,.94,-.34));
  if(uLight==2 || uLightMode==2) sun=normalize(vec3(.84,.16,.38));
  if(uLightMode==3) sun=normalize(vec3(.13,.36,1.));
  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = .046, ceiling = 62.;
  float rise = v.y - grade * v.z;
  float above = eye.y - grade * eye.z - ceiling;
  if (above > 0.)
    t = rise < 0. ? above / -rise : FAR + 1.;
  for (int i = 0; i < 2400; i++) {
    steps = i;
    if (t > FAR)
      break;
    vec3 p = eye + t * v;
    if (p.y - grade * p.z > ceiling + .01 && rise >= 0.) {
      t = FAR + 1.;
      break;
    }
    gap = field(p);
    if (gap <= 0.) {
      hit = true;
      break;
    }
    lo = t;
    t += max((uReference ? .45 : 1.) *
                 max(.0014, t * (i < (uReference ? 1350 : 850) ? .000069 : .00045)),
             min(gap / (.18 + max(0., -v.y) + (uReference ? SLOPE * 1.85 : SLOPE) * length(v.xz)),
                 FAR * .012));
    if (!uReference && i == 1799)
      break;
  }

  vec3 color = sky(v, sun);
  if (hit) {
    for (int i = 0; i < 7; i++) {
      float m = (t + lo) * .5;
      vec3 p = eye + m * v;
      if (field(p)>0.)
        lo = m;
      else
        t = m;
    }
    vec3 p = eye + t * v;
    vec2 q = p.xz;
    float ground = p.y;
    float footprint = max(.0001, (uCamMode==1?.438:.68)*t / uResolution.y);
    float e = max(.007, footprint * .94);
    vec3 dx=vec3(e,0.,0.);
    vec3 normal=normalize(vec3(field(p+dx)-field(p-dx),
        field(p+dx.yxz)-field(p-dx.yxz),field(p+dx.zyx)-field(p-dx.zyx)));
    vec3 albedo = material(vec3(q.x, ground, q.y), normal, footprint);
    // Integrate small rills parallel to the local fall line, on a coarser
    // gradient than the fluted surface. Fade unresolved cuts into the slope.
    vec2 stepQ=vec2(.95,0.);
    vec2 slope=vec2(height(q+stepQ)-height(q-stepQ),height(q+stepQ.yx)-height(q-stepQ.yx));
    vec2 flow=slope*inversesqrt(.02+dot(slope,slope));
    vec2 across=vec2(flow.y,-flow.x);
    float fade=1.-band(.018,.12,footprint);
    float cut=0., bevel=0.;
    for(int i=-3;i<=3;i++){
        vec2 st=q*4.2+flow*float(i)*.58;
        float weight=(4.-abs(float(i)))/16.;
        cut+=weight*n(st);
        bevel+=weight*(n(st+.36*across)-n(st-.36*across));
    }
    float incision=fade*band(.25,.87,length(slope));
    normal=normalize(normal-vec3(across.x,0.,across.y)*bevel*1.04*incision);
    albedo*=1.+incision*.68*(cut-.5);

    vec2 b=(q+p.y*vec2(.67,-.74))*9.;
    normal=normalize(normal+.28*fade*vec3(n(b+.27)-n(b-.27),0.,n(b+8.)-n(b+3.)));
    albedo*=1.+.54*(1.-band(.02,.09,footprint))*(fb(b*1.7)-.5);
    float grit=(1.-band(.009,.042,footprint))*(n(q*41.)-.5);
    albedo*=1.+.38*grit;
    float occ=0.;
    vec2 dir=vec2(.45,.89);
    for(int j=0;j<6;j++){
        float r=.36*exp2(float(j));
        occ+=sat((height(q+r*dir)+height(q-r*dir)-2.*ground)/r);
        dir=R*R*dir;
    }
    float basinLight=.14+.86*exp(-.58*occ);
    float vis = 1.;
    float reach = .09;
    for (int i = 0; i < 64; i++) {
      vec3 a = p + sun * reach;
      float g = field(a);
      vis = min(vis, sat(.5 + g / (.024 + reach * .085)));
      if (vis < .001)
        break;
      reach += clamp(g * .57, reach * .055 + .035, reach * .25 + .55);
    }
    float nd = max(dot(normal, sun), 0.);
    vec3 sunCol = uLight == 1 ? vec3(1.55, 1.48, 1.38) : vec3(2.05, 1.36, .79);
    vec3 skyAmb = vec3(.135, .218, .39);
    vec3 bounce = vec3(.32, .18, .10) * (.55 - .45 * normal.y);
    // Project high broken cloud onto the valley, including ridge elevation.
    vec2 cover=q+sun.xz*((105.-p.y)/sun.y);
    float cloudShadow=band(.38,.64,clouds(cover));
    vis*=1.-.79*cloudShadow;
    vec3 illum = skyAmb * (.42 + .58 * normal.y) + bounce + sunCol * nd * vis;
    color = albedo * illum * basinLight;

    float haze = 1. - exp(-sq(t / HAZE));
    vec3 fogCol = mix(vec3(.36, .435, .60), sky(vec3(v.x, .035, v.z), sun) * .88, .50);
    color = mix(color, fogCol, haze);

    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 2200. : 900.), 0., t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);

  if (uDebug == 0)
    color = aces(color * 1.12);
  if(uDebug==0 && uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  fragColor = vec4(pow(max(color, 0.), vec3(1. / 2.2)), 1.);
}
