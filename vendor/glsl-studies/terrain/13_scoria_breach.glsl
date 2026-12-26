#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-13-scoria-breach
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// A breached volcanic cinder cone feeding overlapping tongues of blocky basaltic lava.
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


uniform float uTime;
uniform int uCamMode, uLightMode;
const float UNIT=30., FAR=2300., SLOPE=2.85, HAZE=1280.;
const vec3 EYE=vec3(-27,46,-259), LOOK=vec3(35,26,-55);
const vec3 CLOSE=vec3(43,9,-185), CLOOK=vec3(29,6,-138);
const vec3 REVERSE=vec3(190,117,148), RLOOK=vec3(30,21,-110);
const vec3 SUN=vec3(-.89,.225,-.08);
float axis(float d){
 return .18*d + 11.*band(89.,136.,d)-8.*band(32.,77.,d)+9.*band(157.,186.,d)-19.*band(178.,229.,d);
}
float field(vec2 p){
 float d=-p.y;
 float x=p.x-axis(d)+10.*(n(p*.095)-.5)+10.*(n(p*.036)-.5);
 float l=abs(x)-11.-8.*band(54.,164.,d)+max(d-254.,0.);
 l=min(l,length(vec2(x-29.,(d-185.)*.39))-18.);
 l=min(l,length(vec2(x+30.,(d-161.)*.55))-23.-5.*n(p*.09));
 l=min(l,length(vec2(x+17.,(d-196.)*.37))-15.-6.*n(p*.134));
 return (1.-band(-4.,6.,l))*band(-12.,4.,d);
}
float heat(vec2 p){
 float d=-p.y;
 float x=p.x-axis(d)+2.3*sin(.14*d)+1.65*(n(p*.23)-.5);
 float spread=2.8*n(vec2(d*.085,5.))-1.5+3.*band(115.,155.,d)-3.*band(155.,178.,d);
 float margin=abs(x)-spread-1.2+2.8*(fb(.54*p)-.5);
 margin=min(margin,length(vec2(x+6.,(d-128.)*.31))-2.8);
 margin=min(margin,length(vec2(x-5.,(d-73.)*.46))-1.35);
 // A stalled slab splits the stream across a small pond.
 margin=max(margin,8.1-length(vec2(x+1.,(d-144.)*.42)));
 return (1.-band(2.1,6.7,margin))*band(-8.,0.,d)*(1.-band(192.,230.,d));
}
// Partially buried, tilted fragments. Clip each roof by three fracture planes.
float clinker(vec2 p){
 vec2 k=floor(p), f=fract(p);
 float top=0.;
 for(int j=0;j<2;j++)for(int i=0;i<2;i++){
   vec2 o=vec2(i,j);
   float v=hash(k+o), w=hash(k+o+33.);
   vec2 b=f-o+.64*(vec2(v,w)-.5);
   vec2 rot=normalize(vec2(v-.51,w-.48)+.0001);
   b=mat2(rot,vec2(-rot.y,rot.x))*b;
   float edge=max(max(abs(b.x),abs(b.y)*(1.+1.2*w)),abs(.74*b.x-b.y));
   top=max(top,min((.26+.2*v-edge)*2.48,.095+.32*w+b.x*(v-.45)));
 }
 return top;
}
float height(vec2 p){
 float r=length(p);
 if(r>310.){
   float table=fb(p*.0028+12.);
   float mesa=band(.47,.66,table);
   return .017*p.y+2.*fb(p*.055)+band(310.,940.,r)*
    (12.+41.*mesa+39.*ridge(.006*p)+54.*(table-.5)+47.*band(.33,.78,n(p*.00179+11.))*ridge(.003*p)+11.*(fb(p*.026)-.4));
 }
 vec2 u=p/max(7.,r);
 float d=-p.y;
 float a=n(p*.046);
 float base=.017*p.y+2.*fb(p*.055);
 // Branching gullies incised into the older outer scoria.
 vec2 fan=u*(18.+.016*r)+vec2(a,n(p*.027))*1.38;
 float apron=band(.31,.68,n(p*.023+9.));
 float rain=fb(fan+3.);
 float wash=band(.42,.76,rain)*band(28.,85.,r)*(1.-band(122.,192.,r));
 float flank=99.-.59*r+19.*(n(u*3.+4.)-.5)+6.*(a-.5)+16.*u.x-11.*band(-.3,.8,-u.x)-3.9*wash*(.29+.71*apron)
   +band(20.,68.,r)*(1.-band(122.,185.,r))*.87*(n(2.45*fan)-.5);
 // Irregular welded spatter buttress, truncated by the inner wall.
 float spur=length((p-vec2(52.,-34.))*vec2(.64,1.));
 flank+=band(0.,1.,1.-spur/21.)*(11.+3.*ridge(p*.29));
 float weld=band(.32,.65,n(p*.042+15.)) * band(23.,46.,r)*(1.-band(51.,86.,r));
 flank+=weld*(5.+6.*(ridge(.17*p)-.56)+1.3*clinker(.64*p));
 float bowl=17.+1.35*r+6.*a+8.*(n(u*5.1)-.5);
 float wall=abs(p.x-axis(d)+6.*(n(p*.034)-.5))+10.*a;
 float cut=19.-.105*d+max(0.,wall-10.-.26*d)*1.18;
 float inside=mix(bowl,min(cut,bowl),band(-12.,1.,d));
 float lip=band(5.,32.,p.x)*band(-102.,-50.,p.y);
 float seamBed=.079*inside+.49*a+.51*n(p*.061);
 float bandRock=band(.32,.67,n(p*.031+2.));
 inside+=lip*(3.4*(n(p*.18)-.5)+1.5*ridge(p*.54)+2.2*bandRock*(band(.25,.56,fract(seamBed))-fract(seamBed)));
 // Slumped tephra at the foot of the exposed southeast face.
 float talus=band(-129.,-79.,p.y)*(1.-band(-59.,-9.,p.y))*band(19.,32.,p.x);
 float stream=n(vec2(.24*p.y+.32*a+.033*p.x,.044*p.x));
 inside+=talus*(5.6*(n(p*.068)-.55)+3.2*(stream-.4)+1.3*ridge(p*.31));
 float pile=min(flank,inside)-4.*sq(sat(1.-abs(flank-inside)/16.));
 float h=.5*(pile+sqrt(36.+pile*pile));
 base=mix(base,.017*p.y+1.+.11*(n(.27*p)-.5),heat(p));
 float f=field(p);
 if(f>.0){
 float jam=band(.34,.65,.77*n(R*p*.062)+.23*n(p*.21));
 float shatter=band(.25,.71,fb(p*.13+11.));
 vec2 drifted=p+1.6*vec2(n(.21*p),n(.17*R*p));
 float blocks=1.04+.62*ridge(p*.38)+1.62*(n(p*.085)-.5)+.29*n(p*1.4)+.3*ridge(p*1.86)
   +jam*(3.6*clinker(R*drifted*.151)+1.45*clinker(drifted*.43))
   +shatter*(.94*clinker(R*drifted*1.12)+.29*clinker(p*2.37));
 h+=f*(1.+mix(blocks,.79,heat(p)))+1.2*f*(1.-f);
 }
 float outcrop=band(28.,57.,h)*band(.4,.74,n(p*.078));
 float surface=h+base+(1.-f)*(.17*(fb(R*p*.53)-.5)
   +.53*band(.44,.81,n(.1*p+31.))*ridge((p+vec2(a,n(p*.38)))*.79)+outcrop*2.1*(ridge(p*.3)-.58));
 // A graded bed under the moving skin, continuing under the cold toe.
 float bed=19.0-.105*d;
 bed=.5*(bed+sqrt(36.+bed*bed))+.017*p.y+2.55-.013*max(0.,d-158.);
 float core=band(.05,.58,heat(p))*band(-5.,0.,d);
 // Rubble deposited along the margins, with a single stranded plate.
 float bank=abs(p.x-axis(d)+2.3*sin(.14*d));
 float island=length(vec2(p.x-axis(d)+2.3*sin(.14*d)+1.,(d-144.)*.42));
 surface=mix(surface,max(surface,bed+.15+.21*ridge(1.44*p)+.16*fb(p*3.8)+(.23+.92*n(p*.34))*clinker(R*(p+.41*vec2(n(p*1.23),n(R*p*.96)))*.78)+1.35*(1.-band(0.,3.8,island))-5.*band(10.,16.,bank)-9.*(1.-f)),band(0.,.5,f));
 float slab=1.-band(.7,3.6,island);
 float fracture=.76*clinker(p*.92)+.42*ridge(R*p*1.7);
 float debris=(1.-f)*band(1.,9.,h)*(1.-band(26.,54.,h))*
     band(.32,.72,.6*fb(p*.047)+.4*stream);
 surface+=debris*(.94*clinker(.8*p)+1.8*clinker(.34*R*p)+.35*ridge(p*1.6));
 return mix(surface,bed+.026*(n(p*.29)-.5),core)+(1.-core)*slab*fracture;
}
vec3 material(vec3 p,vec3 N,float px){
 vec2 u=p.xz/max(length(p.xz),8.);
 float a=.48*fb(.11*p.xz)+.26*fb(.14*R*p.xy+.04*p.z)+.26*fb(.14*R*p.yz-.065*p.x)+.24*band(34.,88.,length(p.xz))*(fb(49.*u+vec2(n(.05*p.xz),.02*p.y))-.48);
 float red=band(21.,67.,p.y+58.*(a-.5))*(1.-band(100.,175.,length(p.xz)));
 vec3 rock=mix(vec3(.096,.079,.064),vec3(.24,.064,.032),red);
 return mix(rock,vec3(.075,.078,.09),field(p.xz))*(.16+1.59*a)*mix(.72,1.12,band(.55,.94,N.y));
}
// Two overlapping transport windows. Each resets only at zero weight.
float drift(vec2 q,float t,float px){
 q.y+=t*(5.3-2.35*band(1.,7.,abs(q.x)));
 vec2 b=q*vec2(1.,.72);
 b+=.73*(vec2(fb(b*.8),fb(R*b*.73+24.))-.5);
 float seam=abs(n(R*b*.74)-.5);
 float crack=abs(fb(b*2.1)-.48);
 float broken=band(.38,.65,fb(b*.64+13.));
 float w=.035+.069*broken;
 float filterWidth=min(.24,.32*px);
 float mainCrack=(1.-band(.0,w+filterWidth,seam))*w/(w+filterWidth);
 float hair=(1.-band(.005,.058+filterWidth,crack))*.058/(.058+filterWidth);
 return max(mainCrack,broken*hair)+.096*broken;
}
vec3 melt(vec2 p,float px,float altitude){
 float t=fract(uTime/3.);
 float d=-p.y;
 if(d< -8.||d>236.||abs(p.x-axis(d))>35.)return vec3(0.);
 vec2 q=vec2(p.x-axis(d)+2.3*sin(.14*d),p.y);
 // Offset the cooling/renewal windows across separate pieces of crust.
 t=fract(t+.71*fb(.086*q));
 float a=0.;
 for(int k=0;k<8;k++){
   vec2 offset=vec2(fract((float(k)+.5)*.625)-.5,((float(k)+.5)*.125-.5)*2.12);
   vec2 point=q+offset*min(px,.68)+vec2(0.,.062*(fract(.375*float(k))-.5));
   a+=.125*mix(drift(point,t,px),drift(point,fract(t+.5),px),.5+.5*cos(6.2831853*t));
 }
 float bed=19.-.105*d;
 bed=.5*(bed+sqrt(36.+bed*bed))+.017*p.y+2.55-.013*max(0.,d-158.);
 float h=heat(p)*(1.-band(.045,.28,abs(altitude-bed)))*band(-1.,3.,d);
 float hot=band(.044,.72,a*h+.03*h);
 // Surface fractures close up as the flow slows at the distal end.
 hot*=1.-.7*band(157.,218.,d)*band(.28,.64,fb(q*.25));
 float halo=(.075+.925*h)*(1.-band(27.,32.,abs(q.x)))*exp(-.21*abs(q.x))*band(-2.,12.,d)*(1.-band(180.,236.,d));
 return vec3(2.6,.29,.007)*hot+vec3(.85,.49,.083)*hot*hot+
   vec3(.086,.006,.001)*halo + vec3(.065,.009,.001)*exp(-abs(q.x)*.21)*band(0.,6.,d)*(1.-band(180.,232.,d));
}
float cirrus(vec2 q,float t){
 q.x-=.17*t;
 q.y+=.48*fb(q*.94);
 return .64*fb(q*.78)+.26*fb(q*3.)+.10*n(q*11.);
}
vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  vec3 zenith = vec3(.023,.098,.228);
  vec3 horizon = vec3(.99,.72,.43);
  vec3 c = mix(horizon, zenith, pow(sat(y*2.2), .69));
  c += vec3(.50, .29, .13) * pow(s, 7.) * (1. - .55 * sat(y));
  vec2 q = v.xz / (y + .055);
  q = R * q * vec2(1.3, 1.62) + vec2(39., 13.);
  float t=fract(uTime/3.);
  float cloud=mix(cirrus(q,t),cirrus(q,fract(t+.5)),.5+.5*cos(6.2831853*t));
  float vapor = band(.408,.67,cloud) * band(.01, .16, y);
  vec3 cDark = mix(vec3(.106,.15,.23), vec3(.72, .60, .48), pow(s, 2.5));
  vec3 cLit = vec3(1.03,.65,.45);
  c = mix(c, mix(cDark, cLit, band(.46, .68, cloud) * (.55 + .45 * s)), vapor * .88);
  c += vec3(.62, .38, .18) * pow(s, 28.) + vec3(3.0, 2.4, 1.6) * band(.9997, .99996, s);
  return c;
}

vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  vec3 c=m2*(a/b);
  return clamp(c/(1.+max(0.,max(c.r,max(c.g,c.b))-.97)),0.,1.);
}

// Condensate entrained in a crosswind rising from the vent.
float billow(vec3 q,float t){
 q-=t*vec3(4.5,8.,.9);
 vec2 b=q.xy+.85*vec2(n(.24*q.yz),n(.16*q.xz));
 float curl=fb(.106*b+1.6*fb(.084*q.yz));
 return .55*curl+.24*fb(.18*q.yz+curl)+.21*fb(.37*b+.28*q.z);
}
vec3 plume(vec3 c,vec3 eye,vec3 v,float end){
 vec3 center=vec3(27.,61.,-12.);
 float mid=dot(center-eye,v);
 vec3 nearP=eye+mid*v-center;
 if(dot(nearP,nearP)>7000.||mid+85.<0.||mid-85.>end)return c;
 float tr=1., t=fract(uTime/3.);
 vec3 light=vec3(0.);
 for(int j=0;j<64;j++){
   float l=max(0.,mid-84.)+2.64*float(j);
   if(l>end||tr<.02)break;
   vec3 q=eye+l*v-vec3(2.,18.,-12.);
   float h=q.y;
   if(h<0.||h>100.)continue;
   float w=4.2+.33*h;
   float r=length(q.xz-vec2(.011*h*h+6.*(n(vec2(.084*h,77.))-.5),.12*h))/w;
   if(r>1.7)continue;
   float vapor=mix(billow(q,t),billow(q,fract(t+.5)),.5+.5*cos(6.2831853*t));
   float a=band(.31,.71,vapor-.21*r)*band(0.,7.,h)*(1.-band(19.,99.,h));
   float absorb=1.-exp(-a*2.08/w*(1.-band(66.,82.,length(eye+l*v-center))));
   light+=tr*absorb*mix(vec3(.39,.295,.275),vec3(.99,.74,.55),band(24.,62.,h));
   tr*=1.-absorb;
 }
 return c*tr+light;
}
void main() {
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
  vec2 uv = (2. * gl_FragCoord.xy - uResolution) / uResolution.y;
  vec3 v = normalize(f + .50 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLight == 2 ? vec3(.84, .18, .42) : SUN);

  if(uLightMode==2)sun=normalize(vec3(.9,.15,-.2));
  if(uLightMode==3)sun=normalize(vec3(.35,.28,1));
  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = 0.017, ceiling = 206.0;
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

  vec3 sunCol = uLight == 1 ? vec3(1.62, 1.56, 1.44) : vec3(2.3,1.31,.84);
  vec3 skyAmb = vec3(.32,.421,.62);
  vec3 bounceCol = vec3(.24, .12, .07);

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
    float e = max(UNIT * .001, footprint * 1.04);
    vec2 dx = vec2(e, 0.);
    float hx = height(q + dx) - height(q - dx), hz = height(q + dx.yx) - height(q - dx.yx);
    vec3 normal = normalize(vec3(-hx, 2. * e, -hz));
    vec3 albedo = material(vec3(q.x, ground, q.y), normal, footprint);

    // Project on three faces to retain scale on the concave walls.
    vec3 weights=normal*normal;
    vec3 g=p/(UNIT*.026);
    float grain=dot(weights,vec3(fb(R*g.yz),fb(g.xz),fb(R*g.xy)));
    float bumpScale = UNIT * .024;
    vec2 b=q/bumpScale;
    float fade = 1. - band(.09, .56, footprint / bumpScale);
    normal = normalize(
        normal +
        fade*.68*vec3(fb(R*g.yz+.44*g.x)-.5,fb(g.xz-.39*g.y)-.5,fb(R*g.xy+.73*g.z)-.5));
    albedo *= .27 + 1.46 * grain + .12 * (n(b * 6.) - .5) * (1. - band(.03, .18, footprint / bumpScale));

    float vis = 1.;
    float reach = UNIT * .011;
    for (int i = 0; i < 64; i++) {
      vec3 a = p + sun * reach;
      float g = a.y - height(a.xz);
      vis = min(vis, sat(.5 + g / (UNIT * .003 + reach * .055)));
      if (vis < .001)
        break;
      reach += clamp(g * .57, reach * .095 + UNIT * .004, reach * .25 + UNIT * .032);
    }
    float nd = max(dot(normal, sun), 0.);
    vec3 illum = skyAmb * (.45 + .55 * normal.y) + bounceCol * (.45 + .55 * (1. - normal.y)) * .6 +
                 sunCol * nd * vis;
    float occlusion=0.;
    for(int k=0;k<3;k++){
      float span=.42*exp2(float(k)*1.65);
      vec2 o=vec2(.8,.6)*span;
      float mean=.25*(height(q+o)+height(q-o)+height(q+vec2(-o.y,o.x))+height(q+vec2(o.y,-o.x)));
      occlusion+=sat((mean-ground)/span);
    }
    color = albedo * illum * exp(-.67*occlusion);

    // Subtle glassy specular sheen on fresh fractured basalt lava crusts
    float isLava = field(q);
    vec3 halfV = normalize(sun - v);
    float spec = pow(max(dot(normal, halfV), 0.), 28.) * vis * isLava * .05;
    color += sunCol * spec;

    if(uLightMode!=1){
      float crossStream=q.x-axis(-q.y)-2.3*sin(.14*q.y);
      float bounce=exp(-.27*max(0.,abs(crossStream)-4.))*band(0.,7.,-q.y)*(1.-band(173.,227.,-q.y));
      color+=vec3(.18,.026,.004)*bounce*max(0.,-sign(crossStream)*normal.x)*(1.-heat(q));
      color+=melt(q,footprint/max(.61,abs(v.y)*2.58),p.y);
    }
    float haze = 1. - exp(-t / HAZE*(.32+1.97*band(245.,1170.,t)));
    vec3 fogCol = mix(vec3(.23,.32,.47), vec3(.85,.61,.42), .12+.28*band(500.,1600.,t));
    color = mix(color, fogCol, haze);

    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 2200. : 1500.), 0., t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);

  if (uDebug == 0)
    color = aces(plume(color,eye,v,hit?t:FAR)*1.18);
  if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  fragColor = vec4(pow(max(color, 0.), vec3(1. / 2.2)), 1.);
}
