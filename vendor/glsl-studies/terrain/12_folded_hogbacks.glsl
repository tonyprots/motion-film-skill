#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-12-folded-hogbacks
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Differential stripping of tilted sandstone ribs along a plunging anticline fold.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform float uTime;
uniform int uCamMode,uLightMode;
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

const float UNIT=16., FAR=3200., SLOPE=3.8, HAZE=1650.;
const vec3 EYE=vec3(-7,48,131), LOOK=vec3(71,31,-22);
const vec3 CLOSE=vec3(2,32,78), CLOOK=vec3(59,34,29);
const vec3 REVERSE=vec3(31,76,-140), RLOOK=vec3(48,37,22);
const vec3 SUN=vec3(-.64,.49,-.78);

// Outcrop distance from a sinuous plunging hinge.
float strike(vec2 p){
 float x=p.x+14.*sin(.015*p.y)-.11*p.y;
 return sqrt(x*x+400.)+.14*p.y+.00068*sq(clamp(p.y,-150.,420.));
}

float bed(float d,float h,float w){

 return h*sat(min(min(1.+d/(.39*w),.44+(d+.218*w)/(.92*w)),1.-d/w));
}
float channel(vec2 p){return abs(p.y+28.-.17*p.x-9.*sin(.042*p.x)+20.*fb(vec2(.055*p.x,6.))-3.+1.3*n(p*.31));}
float relief(vec2 p){
 float s=strike(p)+1.8*(n(p*.049)-.5);
 float cut=band(2.,48.,channel(p));
 float a=bed(s-81.,55.,67.)*(.06+.94*cut);
 float b=bed(s-166.,36.,48.)*(.43+.57*cut);
 float c=bed(s-41.,19.,25.)*(.13+.87*cut);
 float d=bed(s-238.,22.,38.)*(.19+.81*cut);
 d*=band(-278.,-75.,p.y);
 b*=.18+.82*band(-270.,-113.,p.y);
 // A broad zone of weak cement thins toward the plunging limb.
 float z=p.y+4.*n(p*.058);
 a*=1.-.53*band(59.,153.,-z)+.26*band(185.,274.,-z);
 a*=1.-.43*band(59.,76.,-z)*(1.-band(86.,123.,-z));
 float spur=band(3.,21.,z)*(1.-band(28.,42.,z));
 a=min(a*(1.+.49*spur),57.+.14*clamp(z-25.,-55.,30.)+4.4*fb(p*.18));
 a*=1.-.21*band(25.,32.,z)*(1.-band(33.,42.,z));
 c*=.16+.84*band(-32.,68.,p.y);
 c*=.37+.63*band(2.,26.,abs(z-51.));
 a*=1.-.87*band(42.,114.,p.y);
 return max(max(a,b),max(c,d))*(.74+.48*n(p*.013))*(1.-band(210.,390.,p.y))*(1.-band(310.,510.,-p.y));
}
// Intersecting joint sets break along strike and across the dip plane.
float block(vec2 p){
 vec2 q=vec2(p.x+.43*p.y,p.y-.23*p.x);
 q+=vec2(5.4*n(p*.043),3.7*n(p*.093+7.));
 q+=.76*vec2(n(R*p*.37),n(R*p*.33+8.));
 q+=.29*vec2(n(p*.85),n(p*.72+6.));
 vec2 a=abs(vec2(n(q*vec2(.39,.13)),n((R*q)*vec2(.065,.37)+17.))-.49);
 return min(min(a.x,a.y)*5.,.56+a.x*.8);
}
float habitat(vec2 p,float r){
 float wet=1.-band(2.,23.,channel(p));
 return (1.-band(3.,16.,r))*(1.-band(220.,360.,length(p)))*
   band(.39,.73,fb(p*.051)+.23*wet)*mix(.09,1.,band(.1,.6+9.*sq(n(.074*p)),channel(p)));
}
float scrub(vec2 p){
 vec2 v=R*p*.72+.21*vec2(n(p*.6),n(p*.37));
 vec2 id=floor(v);
 vec2 d=fract(v)-.5-.22*(vec2(hash(id),hash(id+9.))-.5);
 float crown=sqrt(max(0.,1.-(7.8+6.*hash(id+3.))*dot(d,d)));
 float leaf=.63+.52*n(p*5.3);
 return leaf*(crown*band(.26,.89,hash(id+12.))+.58*band(.42,.77,fb(p*.93)));
}
float scree(vec2 p,float h){
 float fan=band(.5,4.,h)*(1.-band(6.,16.,h))*band(.19,.62,fb(p*.089));
 return fan*(.55*block(p*1.2)+.29*block(p*3.9)+.24*ridge(p*6.));
}
float height(vec2 p){
 float dist=length(p);
 float high=fb(.0027*p+4.)+.23*ridge(p*.007)+.043*ridge(p*.035);
 float range=band(340.,990.,dist)*(24.+134.*sq(high)+37.*band(.69,.79,high));
 if(dist>540.)return 6.+range;
 float r=relief(p);
 float s=strike(p);
 float ledge=r+.84*s;
 float fabric=fb(p*.043);
 float fracture=n(vec2(.158*p.y-.052*s+1.7*fabric,.047*s)+.07*n(p*.4));
 float split=band(.012,.09,abs(fracture-.54));
 float joint=abs(n(vec2(p.y*.105+s*.024,s*.039)+vec2(.71*fabric,.18*n(p*.051)))-.48);
 float ribs=band(.012,.18,joint)*band(.25,.65,n(vec2(ledge*.084,p.y*.044)));
 float wear=fb(vec2(s*.065,p.y*.17+.5*n(p*.12)));
 float broken=(.21+1.12*band(.21,.78,1.-fabric))*ribs+1.9*wear+(.22+.73*band(.32,.68,n(p*.094)))*block(p)+.42*block(R*p*3.2)+.14*ridge(p*5.)-3.6+(split-.58)*(.32+1.38*band(.29,.75,fabric))+ .55;
 float strat=ledge+broken*.68+.26*ridge(p*.9);
 float beds=1.09*band(.28,.63,n(vec2(.24*strat,1.)))+.41*band(.32,.68,n(vec2(strat*.89,5.)));
 float h=r+band(1.,13.,r)*(broken+beds);
 // Apron of material shed from the updip edge, buried beneath the scarp.
 float apron=band(32.,58.,s)*(1.-band(57.,72.,s))*band(6.,32.,channel(p));
 h+=apron*(1.-band(4.,18.,h))*(2.+6.*fb(p*.071))*(1.-band(75.,145.,abs(p.y)));
 float floorY=mix(3.8+.018*clamp(p.x,-180.,245.),3.*fb(p*.039)+8.*fb(.009*p)+h,band(.3,9.+8.*n(p*.063),channel(p)));
 return range+mix(6.,floorY+(.57+.81*fb(p*.089))*habitat(p,r)*scrub(p)+scree(p,r)+.13*ridge(p*2.7),1.-band(420.,540.,dist));
}
// Local coordinates with a vertical axis on either face of the ridge.
float patina(vec3 p,vec3 N){
 vec3 w=N*N;
 vec2 a=vec2(p.x+.34*p.y,p.z-.31*p.y);
 return w.x*fb(p.zy)+w.y*fb(a)+w.z*fb(p.xy);
}
float grit(vec3 p){
 vec2 a=vec2(strike(p.xz)+p.y*.85,p.z-.37*p.x+.31*p.y);
 return fb(a*2.4)+.5*fb(vec2(p.x+.43*p.z,p.y)*5.);
}
vec3 material(vec3 p,vec3 N,float px){
 float layer=p.y+.84*strike(p.xz);
 float hard=band(.1,.52,1.-N.y);
 float l=.53*n(vec2(layer*.17,2.7))+.32*fb(vec2(layer*.57,p.z*.088))+.15*n(vec2(layer*2.,1.));
 vec3 rock=mix(vec3(.145,.044,.023),vec3(.44,.32,.24),l);
 float veg=habitat(p.xz,relief(p.xz));
 vec3 earth=mix(vec3(.29,.158,.073),vec3(.10,.106,.048),fb(.27*p.xz)+.24*veg);
 earth=mix(earth,vec3(.236,.16,.091),1.-band(.23,.9+3.*n(p.xz*.24),channel(p.xz)));
 earth=mix(earth,mix(vec3(.032,.049,.026),vec3(.118,.137,.064),fb(p.xz*.79)),veg*band(.015,.25,scrub(p.xz)));
 earth=mix(earth,vec3(.095,.1,.09),band(230.,500.,length(p.xz))); rock=mix(rock,vec3(.17,.111,.092),band(220.,460.,length(p.xz)));
 earth*=.67+.59*fb(p.xz*2.3);
 float stain=fb(vec2(p.z*.86+.23*p.x,p.y*.19))*.65+.35*n(p.xz*.24);
 rock=mix(rock,vec3(.087,.04,.028),band(.52,.81,stain)*.89);
 float scale=1.-band(.04,.35,px);
 rock*=mix(1.,.37+.84*grit(p),scale);
 rock*=mix(.73,1.22,band(.21,.8,fb(vec2(layer*.63,p.z*.127))));
 rock=mix(rock,vec3(.48,.31,.204),.48*band(.61,.77,l));
 vec2 plane=vec2(layer,p.z-.42*p.x);
 float scales=fb(plane*vec2(2.4,1.3)+.34*n(plane*.75));
 float fracture=abs(n(plane*vec2(.47,.89)+3.)-.49);
 rock*=mix(1.,(.57+.88*scales)*(.68+.35*band(.0,.069,fracture)),1.-band(.06,.29,px));
 float spall=patina(p*3.6,N);
 float crust=patina(p*12.,N);
 rock*=mix(1.,(.43+1.12*spall)*(.53+.94*crust),1.-band(.045,.205,px));
 return mix(earth,rock,max(hard*(1.-veg),band(9.,21.,relief(p.xz))));
}
// A translating bank of clouds. Match the ends in a broad overlap
// along the wind axis, keeping the transverse coordinate nonperiodic.
float bank(vec2 q){
 float large=fb(q);
 return large*.78+.16*fb(q*3.7+large)+.06*fb(q*13.);
}
float weather(vec2 pos){
 vec2 p=R*pos*vec2(.0048,.0056)+vec2(1.4,13.);
 p.x+=.34*n(vec2(p.y*.81,8.));
 p.x=fract(p.x/2.4-fract(uTime/3.))*2.4;
 return mix(bank(p),bank(p-vec2(2.4,0)),band(.21,2.19,p.x));
}
vec3 eyeSky;
vec3 sky(vec3 v,vec3 sun){
 float y=max(.008,v.y);
 float glow=pow(max(0.,dot(sun,v)),6.);
 vec3 c=mix(vec3(1.21,1.13,.96),vec3(.13,.32,.55),band(.01,.30,y))+.31*glow;
 vec2 pos=(480.-eyeSky.y)*v.xz/y+eyeSky.xz;
 float d=weather(pos);
 float shade=weather(pos+sun.xz*48.);
 vec3 vapor=mix(vec3(.42,.495,.61),vec3(2.32,2.05,1.64),band(-.15,.21,d-shade));
 return mix(c,vapor,band(.46,.68,d)*band(.07,.24,y));
}
vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  return clamp(m2 * (a / b), 0., 1.);
}

vec3 frame(vec2 coord) {
  vec3 eye = EYE, look = LOOK;
  if (uView == 1 || uCamMode==1) {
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
  }
  vec3 f = normalize(look - eye),
       right = normalize(cross(abs(f.y) > .999 ? vec3(0, 0, 1) : vec3(0, 1, 0), f)),
       up = cross(f, right);
  eye += uSlide * right;
  vec2 uv = (2. * coord - uResolution) / uResolution.y;
  vec3 v = normalize(f + .50 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLight == 2 || uLightMode==3 ? vec3(.82, .18, .42) : uLightMode==2 ? vec3(-.32,.19,-.91) : SUN);

  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = 0.0, ceiling = 400.0;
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

  vec3 sunCol = uLight == 1 ? vec3(1.62, 1.56, 1.44) : vec3(2.26, 1.68, 1.24);
  vec3 skyAmb = vec3(.29, .394, .54);
  vec3 bounceCol = vec3(.28, .17, .09);

  eyeSky=eye;
  vec3 color = sky(v, sun);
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
    float e=max(.024,footprint*.96);
    vec2 dx = vec2(e, 0.);
    float hx = height(q + dx) - height(q - dx), hz = height(q + dx.yx) - height(q - dx.yx);
    vec3 normal = normalize(vec3(-hx, 2. * e, -hz));
    vec3 albedo = material(vec3(q.x, ground, q.y), normal, footprint);


    float bumpScale = UNIT * .024;
    vec2 b = q / bumpScale + vec2(p.y / bumpScale * .65, 0.);
    float fade = 1. - band(.12, .8, footprint / bumpScale);
    vec3 grainNormal=vec3(n(p.zy*6.),n(p.xz*7.+42.),n(p.xy*6.+18.))-.5;
    normal = normalize(
        normal + .49*grainNormal*(1.-band(.045,.19,footprint)) +
        fade * .26 * vec3(n(b + .1) - n(b - .1), 0., n(b + vec2(.1, -.1)) - n(b - vec2(.1, -.1))));
    albedo *= .86 + .24 * patina(p*2.4,normal) + .12 * (n(b * 6.) - .5) * (1. - band(.03, .18, footprint / bumpScale));

    float vis = 1.;
    float reach = UNIT * .015;
    for (int i = 0; i < 64; i++) {
      vec3 a = p + sun * reach;
      float g = a.y - height(a.xz);
      vis = min(vis, sat(.5 + g / (UNIT * .003 + reach * .055)));
      if (vis < .001)
        break;
      reach += clamp(g * .57, reach * .095 + UNIT * .004, reach * .25 + UNIT * .032);
    }
    vec2 trace=p.xz+sun.xz*(480.-p.y)/sun.y;
    vis*=1.-.65*band(.414,.657,weather(trace));
    float nd = max(dot(normal, sun), 0.);
    vec3 illum = skyAmb * (.44 + .56 * normal.y) + bounceCol * (.45 + .55 * (1. - normal.y)) * .65 +
                 sunCol * nd * vis;
    float cavity=0.;
    for(int j=0;j<3;j++){
      vec2 a=vec2(.34*pow(4.,float(j)),0.);
      float rim=height(q+a)+height(q-a)+height(q+a.yx)+height(q-a.yx);
      cavity+=clamp((rim*.25-ground)/a.x,-.14,.74);
    }
    color=albedo*illum*exp(-.53*cavity);

    float haze = 1. - exp(-t / HAZE - .0012*max(0.,t-270.));
    vec3 fogCol = mix(vec3(.18,.252,.36),vec3(1.,.95,.88),band(360.,1900.,t));
    color = mix(color, fogCol, haze);

    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 2200. : 1500.), 0., t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);

  if (uDebug == 0)
    color = aces(color * 1.16);
  if(uLightMode==1) color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  return color;
}
void main(){
 vec3 total=vec3(0.);
 vec2 offset=vec2(.125,.375);
 int count=uDebug==0 ? 4:1;
 for(int i=0;i<4;i++){
   if(i>=count) break;
   total+=frame(gl_FragCoord.xy+(count==1?vec2(0.):offset));
   offset=vec2(-offset.y,offset.x);
 }
 fragColor=vec4(pow(max(total/float(count),0.),vec3(1./2.2)),1.);
}
