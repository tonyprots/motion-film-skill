#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-11-impact-crater
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Impact uplift, inward-slumped stratified walls, breccia floor, and radial ejecta on desert pavement.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uView, uLight, uDebug;
uniform float uSlide;    // lateral camera translation in metres
uniform bool uReference; // finer primary traversal for intersection checks
uniform vec3 uEye, uTarget;
out vec4 fragColor;

float sat(float x) { return clamp(x, 0., 1.); }
float sq(float x) { return x * x; }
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

const float UNIT = 52.0, FAR = 4200.0, SLOPE = 3.6;
const vec3 EYE = vec3(-353., 372., -309.);
const vec3 LOOK = vec3(12., -47., 19.);
const vec3 CLOSE = vec3(-84., -27., -63.);
const vec3 CLOOK = vec3(30.0, -22.8316059, 136.0);
const vec3 REVERSE = vec3(315.0, 117.6431732, 260.0);
const vec3 RLOOK = vec3(-80.0, -69.0541000, -30.0);
const vec3 SUN = vec3(-.89, .49, .38);

vec2 rim(vec2 p) {
  vec2 a = p * vec2(1., 1.14);
  vec2 dir = a / max(length(a), .01);
  float r = length(a) / (255. + 21. * (n(dir * 3.6 + 6.) - .5) + 12. * dir.y +
                         7. * (n(dir * 9.2 - 3.) - .5));
  return vec2(r, dir.x);
}
float rays(vec2 p) {
  vec2 dir = p / max(.1, length(p));
  vec2 warp=dir*10.4+4.+1.08*fb(p*.019);
  return .075+.925*band(.31,.8,fb(warp)+.19*(n(dir*43.)-.5));
}

uniform float uTime;
uniform int uCamMode, uLightMode;

// Angular ravines widen downhill into overlapping talus fans.
float chute(vec2 p, vec2 d,float r){
 vec2 w=d*9.+1.28*vec2(fb(p*.021),fb(p*.034+17.));
 float g=abs(n(w)+.23*(fb(p*.116)-.5)-.48);
 return (1.-band(.012,.235,g))*band(.23,.72,n(p*.019+6.));
}

// Radial drainage networks diverge into distributaries at the toe.
float channel(vec2 p,vec2 d,float r){
 vec2 w=d*6.2+p*.004+vec2(fb(p*.026),fb(R*p*.03+9.))*(1.46+1.4*(1.-band(.22,.56,r)));
 float a=abs(n(w)+.23*(fb(p*.116)-.5)-.48);
 return (1.-band(.004,.152,a))*band(.40,.68,fb(d*4.+p*.015))*band(.18,.42,r+.17*(n(d*8.)-.5))*band(.18,.4,r)*(1.-band(.65,.88,r));
}
float wash(vec2 p){
 vec2 a=vec2(dot(p,vec2(.86,-.51)),dot(p,vec2(.51,.86)));
 return a.y-568.+270.*(fb(vec2(a.x*.0045,7.1))-.5)+48.*(fb(vec2(a.x*.018,4.))-.5)+.59*a.x;
}

// Intersecting bevel planes on overturned fragments. Each footprint
// stays inside its parent cell after rotation.
float chip(vec2 p){
 vec2 i=floor(p);
 float k=hash(i);
 vec2 a=fract(p)-.5+.24*(vec2(hash(i+7.),hash(i-3.))-.5);
 float o=k*13.;
 a=mat2(cos(o),sin(o),-sin(o),cos(o))*a;
 vec2 b=abs(a);
 float edge=max(max(b.x,b.y*1.34),.79*(b.x+b.y));
 float size=.091+.246*sq(hash(i+23.));
 edge=max(edge,(a.x-.66*a.y)*1.14);
 edge=max(edge,(-a.y-.51*a.x)*1.27);
 return max(0.,min(2.05*(size-edge),size*(.24+.58*k)+a.x*.27-a.y*.28));
}
// The large blocks have broad joint planes. Correct the top for the
// inward slope of the fan to avoid exaggerating the uphill corner.
float slab(vec2 q,float r){
 vec2 p=R*q/13.;
 vec2 i=floor(p);
 float k=hash(i);
 vec2 d=fract(p)-.5+.22*(vec2(hash(i+7.),hash(i-3.))-.5);
 float a=13.*k;
 vec2 b=mat2(cos(a),sin(a),-sin(a),cos(a))*d;
 float halfWidth=.098+.239*sq(hash(i+23.));
 float width=max(abs(b.x),abs(b.y)*1.23);
 width=max(width,.78*abs(b.x+b.y));
 width=max(width,abs(b.x-.7*b.y)*.86);
 width=max(width,.27*b.x-1.31*b.y);
 float tilt=dot(d,p/max(.01,length(p)))*.29*(1.-band(.63,.9,r));
 float top=halfWidth*(.26+.34*k)+b.x*(hash(i-9.)-.5)*.37-.15*b.y-tilt;
 return max(0.,min(3.05*(halfWidth-width),top));
}
float scatter(vec2 p,float r){
 float pile=max(1.-band(.70,.84,r),band(.945,1.095,r)*(.12+1.08*band(.24,.66,rays(p))));
 pile+=.92*band(.43,.7,n(p*.036+9.))*(1.-band(.45,.7,r));
 return pile*(.69+.48*rays(p))*band(.29,.58,r)*(1.-band(1.12,1.84,r))*band(.34,.64,fb(p*.022+23.)+.26*(n(p*.12)-.5));
}
// Failed northeast sector: lower and retreat the headwall,
// leaving a rotated slab partway down the talus.
float failure(vec2 d){
 return 1.-band(.085,.46,length(d-vec2(.957,.29)));
}
// Tilted resistant beds, sheared at the slide.
float strata(vec2 p){
 return -.035*p.x+5.*(fb(p*.012)-.5)+2.*(n(p*.038)-.5);
}
float height(vec2 p){
 float r=rim(p).x;
 vec2 d=p/max(.1,length(p));
 float block=n(p*.029);
 float broken=fb(d*6.+3.);
 float h=30.+24.*(broken-.5)+13.*(block-.5)+6.*d.x;
 float slump=failure(d);
 h-=slump*17.;
 float lip=r-.045*slump+.021*(ridge(p*.05)-.65)+.035*(n(d*18.)-.5);
 float fall=exp(-max(0.,lip-1.)*3.8);
 float apron=h*fall+band(1.03,1.3,r)*(1.-band(1.37,1.95,r))*3.9*(fb(p*.04)-.5)+4.9*rays(p)*band(1.,1.23,r)*exp(-max(0.,r-1.)*2.);
 // Oblique ejecta, coarse proximal hummocks lying along ray axes.
 float eject=band(1.,1.13,r)*(1.-band(1.21,1.87,r));
 float lobe=band(.28,.76,fb(d*5.8+p*.012+3.));
 apron+=eject*(lobe*(2.9*ridge(d*6.+p*.046)+2.*rays(p))-.95);
 float z=apron;
 if(r<1.12){
 float u=r+band(.22,.65,r)*(.095*(n(d*5.)-.5)+.037*(block-.5))+.048*(fb(p*.024)-.5);
 float basin=-65.+(sqrt(sq(u-.29)+.002)+u-.29)*50.;

 float gul=chute(p,d,r);
 float slide=band(.42,.75,n(d*4.+3.));
 float fan=band(.31,.59,r)*(1.-band(.61,.84,r));
 float runout=fb(d*8.2+fb(p*.026)+5.);
 basin+=fan*(7.*(runout-.46)+2.3*(ridge(p*.062)-.64));
 float rimline=lip+.014*gul;
 float scarp=mix(basin,h,band(.81+.094*slide,1.,rimline));
 float esc=band(.68,.87,r)*(1.-band(.95,1.05,r));
 float joint=abs(n(p*.065)-.48);
 scarp+=esc*(2.3*(band(.015,.105,joint)-.72)+1.6*(n(p*.28)-.5));
 float bed=scarp+strata(p);
 scarp+=band(.65,.89,r)*(4.*band(4.,5.,bed)+3.3*band(-12.,-11.,bed)+2.2*band(14.,15.,bed)-4.5);
 scarp-=gul*band(.35,.69,r)*(1.-band(.78,1.05,r))*3.6;
 scarp+=slide*band(.26,.59,r)*(1.-band(.61,.85,r))*10.;

 scarp+=slump*(21.*band(.47,.71,r)*(1.-band(.74,.95,r))-11.*band(.84,1.,r));
 scarp-=channel(p,d,r)*.86;
 // Alluvium fills the low end of the basin to a nearly level surface.
 float toe=band(.18,.34,r)*(1.-band(.54,.8,r));
 scarp+=toe*(1.4*(ridge(p*.07)-.66)+.51*(n(p*.53)-.5)+3.4*(fb(p*.03)-.5));
 float fill=-64.05+.012*p.x+.19*(fb(p*.088)-.5);
 fill+=.52*band(.31,.66,fb(p*.024+8.))*band(.11,.33,r);
 scarp=max(fill,scarp);
 z=mix(scarp,apron,band(.985,1.03,lip));
 }
 if(r>.32 && r<1.59){
 float rock=band(.32,.94,r)*(1.-band(1.,1.59,r));
 // Fractured bedding and small-scale scree, strongest on fresh scarps.
 float joints=ridge(p*.15);
 z+=rock*(1.28*(joints-.69)+.57*(ridge(p*.39)-.69));
 float bedHeight=z+strata(p);
 z+=rock*(1.-band(1.01,1.12,r))*(
  1.65*band(9.,11.,bedHeight)+1.2*band(17.,18.3,bedHeight)
  +.92*band(-5.,-3.,bedHeight)-1.43);
 z+=rock*(1.-.57*band(1.02,1.18,r))*(4.*(ridge(p*.046)-.7)+1.3*(n(p*.21)-.5));
 }
 if(r>.36 && r<1.84)
   z+=scatter(p,r)*(14.*slab(p,r)+4.4*chip(p/4.8)+1.6*chip(R*p/2.));
 if(r>.3 && r<1.52)
   z+=band(.22,.41,r)*(1.-band(1.19,1.52,r))*(.32*(ridge(p*1.1)-.69)+
      band(.18,.63,n(p*.114))*(2.*chip(R*p/1.76)+.89*chip(p/.81)+.44*chip(p/.43)));
 if(r<=1.28)return z;
 float w=abs(wash(p));
 z+=band(1.28,1.86,r)*(9.*ridge(p*.009)+2.*fb(p*.053)-5.*(1.-band(14.,67.,w)));
 // Resistant outcrops above the wash, grading to distant tableland.
 float mesa=fb(p*.00275+17.);
 float shelf=band(.525,.61,mesa+.036*ridge(p*.018));
 float bluff=band(.31,.68,fb(p*.0031+31.));
 float plateau=(19.+24.*bluff)*shelf+87.*sq(mesa)+11.*ridge(p*.015)
             +bluff*(14.*ridge(p*.032)+5.*ridge(p*.081));
 return z+band(1.3,2.4,r)*14.*fb(p*.005)+band(2.55,4.55,r)*plateau;
}
float stone(vec3 p){
 vec2 v=p.xz+floor(p.y)*vec2(47.,-13.);
 return mix(n(v),n(v+vec2(47.,-13.)),band(0.,1.,fract(p.y)));
}
vec3 material(vec3 p, vec3 N, float px) {
  float r = rim(p.xz).x;
  float sand = fb(p.xz * .065);

  float fracture=fb(p.xz*.028);
  float fault=failure(p.xz/max(.1,length(p.xz)));
  float y=p.y+strata(p.xz)+fault*10.*(1.-band(.77,.88,r))+1.6*(stone(p*.27)-.5)+.6*stone(p*1.1);
  float face=band(.13,.39,1.-N.y);
  float crest=band(.75,.93,r)*(1.-band(1.,1.22,r));
  vec3 ferric=vec3(.212,.115,.082);
  vec3 marl=vec3(.413,.306,.212);
  vec3 cap=mix(ferric,marl,band(6.,8.,y));
  cap=mix(cap,vec3(.145,.071,.047),.66*(1.-band(1.,3.,abs(y-4.))));
  cap=mix(cap,marl*.89,.73*band(-12.,-11.5,y)*(1.-band(-9.,-8.,y)));
  cap*=1.-.36*band(11.,11.6,y)*(1.-band(13.,14.,y));
  float seam=stone(vec3(p.x*.092,y*1.02,p.z*.092));
  float parting=band(.59,.78,seam);
  cap*=.81+.42*n(vec2(y*.44,p.x*.05))-.35*parting;
  cap=mix(cap,vec3(.31,.20,.131),.53*band(.44,.68,fracture));
  vec3 col=mix(vec3(.148,.085,.056),vec3(.416,.249,.159),sand);
  float ray=rays(p.xz);
  col=mix(col,marl,band(.98,1.1,r)*ray*(.5+.76*fracture)*exp(-max(0.,r-1.)*1.5));
  col=mix(col,cap,crest*(.23+.77*face));
  float bedline=wash(p.xz);
  float w=abs(bedline);
  float split=fb(p.xz*.018);
  float creek=min(abs(bedline+36.*(split-.5)),abs(bedline-27.*(split-.5)-8.));

  float plain=band(1.23,1.85,r);
  col=mix(col,mix(vec3(.14,.081,.051),vec3(.36,.197,.109),fb(p.xz*.009)),plain*(.87-.48*rays(p.xz)*(1.-band(1.67,2.4,r))));
  col=mix(col,marl,plain*(.39*(1.-band(1.,39.,w+22.*sand-10.))+.61*(1.-band(.6,5.,creek))));
  col*=1.-plain*.55*band(.48,.72,sand)*(1.-band(6.,53.,w));
  col=mix(col,vec3(.23,.111,.079),.66*band(39.,62.,p.y)*plain);
  float run=chute(p.xz,p.xz/max(.1,length(p.xz)),r);
  col=mix(col,vec3(.56,.39,.245),run*.32*band(.22,.6,r)*(1.-band(.65,.9,r)));
  float delta=fb(p.xz*.043+8.)-.5;
  float silt=fb(p.xz*.067+4.);
  float edge=fb(R*p.xz*vec2(.051,.21)+5.);
  float contour=p.y+1.76*delta+.83*(sand-.5)+.021*p.x+.58*(silt-.5)+1.22*(edge-.5);
  float drainage=channel(p.xz,p.xz/max(.1,length(p.xz)),r);
  col=mix(col,vec3(.45,.316,.208),drainage*.72);
  contour+=1.*band(.49,.67,fb(p.xz*.016));
  float fines=1.-band(-63.36,-62.96,contour);
  col*=.96+.24*delta;
  col=mix(col,vec3(.34,.249,.162),.39*(1.-band(.0,.24,abs(contour+62.5))));
  col=mix(col,vec3(.36,.237,.135),.57*(1.-band(.0,.85,abs(contour+61.))));

  float clast=14.*slab(p.xz,r)+4.4*chip(p.xz/4.8)+1.6*chip(R*p.xz/2.);
  float exposed=band(.13,.74,clast*scatter(p.xz,r));
  vec3 breccia=mix(ferric,marl,band(.22,.83,stone(p*.105)));
  col=mix(col,breccia*(.79+.39*stone(p*2.2)),exposed);
  return mix(col,mix(vec3(.42,.29,.192),vec3(.484,.414,.346),1.-band(-64.97,-64.45,contour))*(.59+.35*sand+.35*fb(p.xz*.035)+.12*silt),fines);
}

// Two overlapping, smoothly retired parcels of stratocumulus.
float parcel(vec2 a,float t){
 vec2 w=(a-vec2(205.*t,0.))*vec2(.0047,.0077);
 w+=.44*vec2(fb(w*.94),fb(w*1.13+18.));
 return fb(w)+.09*(ridge(w*9.)-.5);
}
float cover(vec2 p){
 vec2 a=R*p;
 float t=fract(uTime/3.);
 return band(.34,.7,mix(parcel(a,t),parcel(a,t-1.),band(0.,1.,t)));
}
vec3 sky(vec3 v, vec3 sun,vec3 eye) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  // Deep crisp high-desert cobalt zenith grading to warm dusty horizon
  vec3 zenith = vec3(.018, .119, .321);
  vec3 horizon = vec3(.78, .75, .71);
  vec3 c = mix(horizon, zenith, pow(sat(y), .265));
  c += vec3(.52, .30, .14) * pow(s, 7.) * (1. - .6 * sat(y));
  vec2 q=eye.xz+v.xz*(720.-eye.y)/(y+.024)-sun.xz*(720./sun.y);
  float cloud=.74*cover(q)+.26*cover(q*.31);
  float vapor=band(.25,.99,cloud)*band(.048,.38,y)*(.54+.46*fb(q*.002));
  vec3 cDark = mix(vec3(.56, .62, .70), vec3(.78, .66, .54), pow(s, 2.5));
  vec3 cLit = vec3(1.18, 1.05, .88);
  c = mix(c, mix(cDark, cLit, band(.48, .70, cloud) * (.55 + .45 * s)), vapor * .86);
  c += vec3(.65, .42, .20) * pow(s, 32.) + vec3(3.2, 2.5, 1.7) * band(.9997, .99996, s);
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

vec3 render(vec2 st) {
  vec3 eye = EYE, look = LOOK;
  if (uView == 1 || (uView==0 && uCamMode==1)) {
    eye = CLOSE;
    look = CLOOK;
    if(uView==0){eye=vec3(37.,-35.,-49.);look=vec3(144.,-17.,166.);}
  }
  if (uView == 2) {
    eye = REVERSE;
    look = RLOOK;
  }
  if (length(uEye - uTarget) > .001) {
    eye = uEye;
    look = uTarget;
  }
  vec3 f = normalize(look - eye),
       right = normalize(cross(abs(f.y) > .999 ? vec3(0, 0, 1) : vec3(0, 1, 0), f)),
       up = cross(f, right);
  eye += uSlide * right;
  vec2 uv = (2. * st - uResolution) / uResolution.y;
  vec3 v = normalize(f + ((uCamMode==1 && uView==0)?.345:.464) * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLight == 2 ? vec3(.84, .18, .42) : SUN);

  if(uLightMode==2)sun=normalize(vec3(-.9,.19,.3));
  if(uLightMode==3)sun=normalize(vec3(.8,.33,.52));
  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = 0.0, ceiling = 180.0;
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
    gap = p.y - height(p.xz);
    if (gap <= 0.) {
      hit = true;
      break;
    }
    lo = t;
    t += max((uReference ? .45 : 1.) *
                 max(UNIT * .0015, t * (i < (uReference ? 920 : 460) ? .0015 : .005)),
             min(gap / (.18 + max(0., -v.y) + (uReference ? SLOPE * 1.85 : SLOPE) * length(v.xz)),
                 FAR * .012));
    if (!uReference && i == 1499)
      break;
  }

  vec3 sunCol = uLight == 1 ? vec3(1.65, 1.58, 1.45) : vec3(2.48, 1.85, 1.32);
  vec3 skyAmb = vec3(.164, .285, .53);
  vec3 bounceCol = vec3(.116, .082, .069);

  vec3 color = sky(v, sun,eye);
  if (hit) {
    for (int i = 0; i < 7; i++) {
      float m = (t + lo) * .5;
      vec3 p = eye + m * v;
      if (p.y > height(p.xz))
        lo = m;
      else
        t = m;
    }
    vec3 p = eye + t * v;
    vec2 q = p.xz;
    float ground = height(q);
    float footprint = max(.0001, t / uResolution.y);
    float e = max(.09, footprint * .72);
    vec2 dx = vec2(e, 0.);
    float hx = height(q + dx) - height(q - dx), hz = height(q + dx.yx) - height(q - dx.yx);
    vec3 normal = normalize(vec3(-hx, 2. * e, -hz));
    vec3 albedo = material(vec3(q.x, ground, q.y), normal, footprint);


    float fac=.29+.71*band(.17,.67,rim(q).x);
    float cliff=band(.18,.6,1.-normal.y);
    float grit=stone(p*.51)+.55*mix(stone(p*1.36),.5,band(.32,1.1,footprint))
                   +.31*mix(stone(p*3.),.5,band(.15,.62,footprint));
    float rough=fac*(1.-band(.38,1.35,footprint));
    float thin=n(vec2(p.y*1.52+.87*stone(p*.7)+2.1*stone(p*.12),p.x*.13+p.z*.09));
    albedo*=1.+rough*.32*(thin-.5)*band(.07,.37,1.-normal.y);
    albedo*=1.+rough*.34*(grit-.93);
    vec3 bump=vec3(stone(p*1.13),stone(p*.94+8.),stone(p*1.6-5.))-.5;
    float bedding=p.y+strata(q)+.69*(stone(p*.4)-.5);
    float cleft=stone(vec3(p.x*.16,bedding*1.27,p.z*.16));
    normal=normalize(normal+.31*rough*bump+vec3(0.,cliff*(cleft-.5)*.76*rough,0.));
    float nearRock=1.-band(.18,.59,footprint);
    albedo*=1.+nearRock*.37*(stone(p*3.18)-.5);
    float oc=0.;
    for(int j=0;j<3;j++){
      float a=.72*exp2(float(j)*2.16);
      vec2 d=vec2(a,0.);
      float curve=(height(q+d)+height(q-d)+height(q+d.yx)+height(q-d.yx)-4.*ground)/a;
      oc+=clamp(curve,-.32,1.6)*.21;
    }
    albedo*=exp(-oc);
    float vis = 1.;
    float reach = .21;
    for (int i = 0; i < 132; i++) {
      vec3 a = p + sun * reach;
      float g = a.y - height(a.xz);
      vis = min(vis, sat(.5 + g / (UNIT * .003 + reach * .055)));
      if (vis < .001 || reach>640.)
        break;
      reach += clamp(g*.34,.16+reach*.025,1.+reach*.056);
    }
    vec2 intercept=q-sun.xz*(p.y/sun.y);
    float cloud=.74*cover(intercept)+.26*cover(intercept*.31);
    vis*=1.-.69*cloud;
    float nd = max(dot(normal, sun), 0.);
    // Warm sunlit wall bounce inside the crater shadow
    float cavity = 1. - band(.65, 1.05, rim(q).x);
    vec3 illum = skyAmb * (.52 + .48 * normal.y) * (1. - .14 * cavity) +
                 bounceCol * (.45 + .55 * (1. - normal.y)) * (.55 + .45 * cavity) +
                 sunCol * nd * vis;
    color = albedo * illum;

    // Subtle dry-air desert haze
    float haze = 1. - exp(-t*t / 6850000.);
    vec3 fogCol = mix(vec3(.34,.49,.72), vec3(.77,.66,.57), .33);
    color = mix(color, fogCol, haze);

    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 2200. : 1500.), 0., t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);

  if (uDebug == 0)
    color = aces(color * 1.15);
  if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  return max(color,0.);
}

void main(){
  vec2 p=gl_FragCoord.xy;
  vec2 d=vec2(.25,.19);
  vec3 c=uDebug==0?.5*(render(p-d)+render(p+d)):render(p);
  fragColor=vec4(pow(c,vec3(1./2.2)),1.);
}
