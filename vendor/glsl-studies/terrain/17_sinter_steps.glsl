#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-17-sinter-steps
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Geothermal travertine sinter terraces with turquoise pools, mineral runoff mats, and steam.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uView, uLight, uDebug;
uniform float uTime;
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
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x),
             f.y);
}
const mat2 R = mat2(.8, .6, -.6, .8);
float fb(vec2 p) {
  return .54 * n(p) + .27 * n(R * p * 2.03 + 17.) + .13 * n(p * 4.19 - 8.) + .06 * n(R * p * 8.37);
}
float ridge(vec2 p) { return 1. - abs(2. * fb(p) - 1.); }

uniform int uCamMode,uLightMode;
const float FAR=95.,UNIT=1.,SLOPE=6.,HAZE=161.;
const vec3 EYE=vec3(-3.,3.6,-8.),LOOK=vec3(-.48,.77,1.);
const vec3 CLOSE=vec3(-1.84,1.27,-2.65),CLOOK=vec3(.18,-.33,.48);
const vec3 REVERSE=vec3(6.,5.,9.),RLOOK=vec3(0.,0.,0.);
const vec3 SUN=vec3(-.74,.38,.62);
// A widened collecting basin and a projecting fan deform the hydraulic grade.
float station(vec2 p){
 vec2 a=p-vec2(2.7,1.8);
 a.x+=.31*a.y;
 float apron=2.12-length(a*vec2(.59,.52));
 float spur=1.35-length((p-vec2(.37,2.54))*vec2(.56,.84));
 float toe= .73-length((p-vec2(2.15,-1.54))*vec2(.56,.68));
 float grade=.24*p.x+.055*p.y-.55+.38*sin(p.y*.82+p.x*.4);
 float g=max(max(grade,apron),max(spur,toe));
 return g+.96*(fb(p*.61)-.5)+.12*(fb(R*p*2.1)-.5)+.022*(n(R*p*13.)-.5);
}
float stage(float k){return k*.63+.18*sin(k*2.1);}
float spill(vec2 p,float k){return exp(-sq((p.y-3.*sin(1.9*k))/.94));}
float corridor(vec2 p){return max(abs(p.y)-12.,p.x-8.7+1.4*sin(.66*p.y));}
// Visible envelope, solid substrate and free water level (metres).
vec3 field(vec2 p){
 float s=station(p),k=floor(s),u=fract(s),h=stage(k),d=stage(k+1.)-h;
 float edge=min(u,1.-u),run=spill(p,floor(s+.5));
 float age=fb(p*.94+14.);
 float rim=(.048+.092*age-.17*run)*exp(-sq(edge/(.028+.075*age)));
 float flow=fb(p*.83+51.);
 float width=.22+.31*flow+.066*(fb(p*1.6)-.5);
 float slope=band(1.-width,1.,u);
 float shelves=2.+floor(3.*hash(vec2(k,9.)));
 float relief=sin(6.2831853*shelves*slope+7.*flow);
 float buds=fb(R*p*4.7+flow*1.4);
 float bench=band(.19,.55,age)*(1.-.75*run);
 float wall=d*(slope+.046*relief*sq(sin(3.14159*slope))*bench);
 wall+=.125*(buds-.45)*band(.05,.4,slope)*(1.-band(.84,1.,slope));
 float rock=h+wall+rim-(.26+.31*flow)*band(0.,.28,edge)*(1.-band(.68,.97,u))+(.054+.066*age)*(fb(p*7.)-.5)+.015*(n(p*29.)-.5);
 // Satellite rimstone dams inside shallow basins
 float channel=fb(p*.47+29.);
 float crossDam=abs(channel-.53+.036*(age-.5));
 float ribs=exp(-sq(crossDam/.022))*(.09+.11*age);
 float shelf=h-.054-.19*band(.0,.11,crossDam)+ribs+.045*(fb(p*11.)-.5);
 rock=max(rock,shelf-.22*(1.-band(0.,.16,edge))-.42*band(.48,.68,flow));
 float lake=h+d*band(.981,1.,u);
 lake=max(lake,rock-.24+.267*band(.58,.9,run)*band(.47,.71,u));
 float bank=band(-2.,4.,corridor(p)+4.*fb(.23*p));
 float hill=.115*p.x-.063*p.y+2.6*fb(p*.28)-1.24-.85*max(0.,p.y-12.)-.63*max(0.,p.x-10.);
 hill+=.38*ridge(p*1.9)+.09*n(p*12.);
 rock=mix(rock,hill,bank);
 vec2 r=(p-vec2(3.9,3.8))*vec2(.42,.58);
 r.x+=.49*r.y;
 r.y*=1.+.22*sin(1.7*p.x);
 float dist=length(r)+.22*(fb(p*1.85)-.5);
 float mound=2.82-1.28*max(dist-.26,0.)-.23*(1.-band(.06,.27,dist))
             +.55*(fb(p*1.28)-.5)+.07*(n(18.*p)-.5);
 float buttress=2.29-length((p-vec2(4.97,2.73))*vec2(.78,.95))+.45*fb(p*2.);
 mound=max(mound,buttress);
 rock=max(rock,mound+.036*sin(mound*10.+fb(p*2.)*5.)+.13*(ridge(p*4.)-.5));
 lake=mix(lake,hill-1.,bank);
 return vec3(max(rock,lake),rock,lake);
}
float height(vec2 q){return field(q).y;}
vec3 material(vec3 p,vec3 N,float px){
 float k=station(p.xz);
 float run=mix(spill(p.xz,floor(k)),spill(p.xz,floor(k)+1.),band(.17,.64,fract(k)));
 float vein=fb(p.xz*vec2(6.,4.)+p.y*.72);
 float activeFlow=band(.38,.75,run*.47+.66*fb(p.xz*.69)+.58*(vein-.5)-.12*N.y);
 vec3 m=mix(vec3(.95,.887,.776),mix(vec3(.235,.049,.011),vec3(.84,.425,.086),vein),activeFlow);
 m*=.68+.54*vein;
 return mix(m,vec3(.131,.089,.057),band(-1.,2.,corridor(p.xz)));
}


// The angular far field uses four progressively more aerial ridge layers.
float phase;
vec3 sky(vec3 v,vec3 sun){
 float y=max(0.,v.y),glow=pow(sat(dot(sun,v)),5.);
 vec3 c=mix(vec3(1.46,1.22,.93),vec3(.11,.31,.59),band(-.08,.24,y))+.35*glow;
 float a=atan(v.x,v.z+.00001);
 vec2 q=vec2(a*3.,v.y*21.);
 float cloud=fb(q+fb(q)*1.6+.018*vec2(cos(phase),sin(phase)));
 c=mix(c,vec3(1.55,1.35,1.07),.54*band(.49,.74,cloud)*band(.0,.12,y));
 for(int i=0;i<4;i++){
   float j=float(i);
   vec2 z=vec2(a*3.1+22.*j,12.6+j);
   float h=-.066-.073*j+.068*sin(a*4.+j*1.7)+(.29-.06*j)*(fb(z)-.5);
   h+=.12*exp(-sq((a+.28)*6.))*(1.-band(.0,1.,j))+.014*(ridge(z*5.)-.5)+.006*(n(z*42.)-.5);
   float f=fb(z*vec2(7.,1.)+v.y*vec2(5.,26.));
   vec3 m=mix(vec3(.474,.57,.69),vec3(.024,.061,.077),j*.31);
   float spurs=fb(z*vec2(7.,1.)+vec2(16.,14.)*v.y+f*1.8);
   m+=vec3(.275,.204,.147)*band(.42,.71,spurs)*(.44+.2*j);
   m=mix(m,vec3(.72,.805,.9),.58*band(.0,.185,h-v.y));
   c=mix(c,m,1.-band(h-.002,h+.002,v.y));
 }
 return c;
}

// Midpoint integration through a rising, wind-sheared source volume.
float steam(vec3 eye,vec3 v,float endT,vec3 center,float scale){
 vec3 o=(eye-center)/scale;
 float mid=-dot(o,v),rad=36.-dot(o,o)+mid*mid;
 if(rad<=0.)return 0.;
 float a=max(0.,mid-sqrt(rad)),b=min(endT/scale,mid+sqrt(rad));
 if(b<=a)return 0.;
 float dt=(b-a)/42.,tau=0.;
 for(int i=0;i<42;i++){
   vec3 p=o+v*(a+dt*(float(i)+.5));
   float y=p.y;
   if(y<-.25||y>3.8)continue;
   p.x+=y*.96;
   p.z+=.14*y;
   float t=2.42*y-phase+.64*n(2.*p.xz);
   vec2 curl=vec2(cos(t),sin(t));
   vec2 q=p.xz+(.086+.082*y)*curl+.26*(fb(p.xz*1.3+curl)-.5);
   float core=exp(-dot(q,q)/sq(.32+.35*y));
   float w=fb(2.8*q+curl*.62+fb(q*4.+curl)+vec2(.43*sin(t*2.),0.));
   tau+=core*band(-.25,.06,y)*(1.-band(.1,3.68,y))*band(.24,.7,w)*dt;
 }
 return tau*3.15;
}
vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  return clamp(m2 * (a / b), 0., 1.);
}

// Two oblique projections retain vertical relief on steeply accreting walls.
float nodules(vec3 p){
 vec2 a=vec2(.86*p.x+.5*p.z,p.y-.24*p.z);
 vec2 b=vec2(.5*p.x-.86*p.z,p.y+.39*p.x);
 float seed=n(a*9.+n(b*13.));
 float beads=n(b*31.+R*a*8.+seed);
 return .5*seed+.35*beads+.15*n(a*68.+beads);
}
vec3 render(vec2 pixel) {
  phase=6.2831853*fract(uTime/3.);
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
  vec2 uv = (2. * pixel - uResolution) / uResolution.y;
  vec3 v = normalize(f + .50 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34) : uLight == 2 ? vec3(.82, .18, .42) : SUN);

  if(uLightMode==2)sun=normalize(vec3(-.9,.19,-.15));
  if(uLightMode==3)sun=normalize(vec3(.1,.39,1.));
  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = -.063, ceiling = 45.;
  float rise = v.y - grade * v.z;
  float above = eye.y - grade * eye.z - ceiling;
  if (above > 0.)
    t = rise < 0. ? above / -rise : FAR + 1.;
  for (int i = 0; i < 3800; i++) {
    steps = i;
    if (t > FAR)
      break;
    vec3 p = eye + t * v;
    if (p.y - grade * p.z > ceiling + .01 && rise >= 0.) {
      t = FAR + 1.;
      break;
    }
    gap = p.y - field(p.xz).x;
    if (gap <= 0.) {
      hit = true;
      break;
    }
    lo = t;
    t += max((uReference ? .45 : 1.) *
                 max(UNIT * .0015, t * (i < (uReference ? 920 : 460) ? .001 : .004)),
             min(gap / (.18 + max(0., -v.y) + (uReference ? SLOPE * 1.85 : SLOPE) * length(v.xz)),
                 FAR * .012));
    if (!uReference && i == 1499)
      break;
  }

  vec3 sunCol = uLight == 1 ? vec3(1.50, 1.46, 1.38) : vec3(2.10, 1.72, 1.24);
  vec3 skyAmb = vec3(.15, .23, .36);
  vec3 bounceCol = vec3(.2, .155, .10);

  vec3 color = sky(v, sun);
  float hitT = FAR;
  if (hit) {
    for (int i = 0; i < 7; i++) {
      float m = (t + lo) * .5;
      vec3 p = eye + m * v;
      if (p.y > field(p.xz).x)
        lo = m;
      else
        t = m;
    }
    hitT = t;
    vec3 p = eye + t * v;
    vec2 q = p.xz;
    float ground = height(q), level = field(q).z, depth = max(0., level - ground);
    float footprint = max(.0001, t / uResolution.y);
    float e = max(.0028, footprint * .74);
    vec2 dx = vec2(e, 0.);
    float hx = height(q + dx) - height(q - dx), hz = height(q + dx.yx) - height(q - dx.yx);
    vec3 normal = normalize(vec3(-hx, 2. * e, -hz));
    vec3 albedo = material(vec3(q.x, ground, q.y), normal, footprint);

    vec2 surface=vec2(dot(q,vec2(.84,-.54)),p.y+.41*q.y+.22*q.x);
    float grain = fb(surface*29.);
    float lamina=sin(105.*p.y+5.*fb(q*3.)+1.6*grain);
    float crust=band(.35,.82,fb(surface*11.)+.23*(grain-.5));
    albedo*=1.+(.038*lamina+.43*(crust-.45))*(1.-band(.012,.04,footprint));
    float bumpScale = UNIT * .025;
    vec2 b = q / bumpScale + vec2(p.y / bumpScale * .65, 0.);
    float fade = 1. - band(.12, .8, footprint / bumpScale);
    normal = normalize(
        normal +
        fade * .64 * vec3(n(b + .1) - n(b - .1), 0., n(b + vec2(.1, -.1)) - n(b - vec2(.1, -.1))));
    albedo *= .88 + .19 * grain + .12 * (n(b * 6.) - .5) * (1. - band(.03, .18, footprint / bumpScale));

    float mineral=nodules(p);
    float skin=(1.-band(.005,.018,footprint))*band(-.08,.01,ground-level);
    vec2 offset=vec2(.004,0.);
    vec3 slope3=vec3(nodules(p+offset.xyy),nodules(p+offset.yxy),nodules(p+offset.yyx))-mineral;
    normal=normalize(normal-6.2*skin*(slope3-normal*dot(normal,slope3)));
    float pores=n(118.*surface+vec2(mineral,grain));
    float fine=1.-band(.003,.009,footprint);
    albedo*=1.+skin*(.88*(mineral-.5)+fine*.29*(pores-.5));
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
    if(depth>.02){
      float shade=0.;
      for(int i=1;i<=12;i++){
        float r=.03*float(i*i);
        vec3 a=p+sun*r;
        shade=max(shade,band(-.11,.18,height(a.xz)-a.y));
      }
      vis=mix(vis,1.-shade,.9*band(.02,.09,depth));
    }
    float nd = max(dot(normal, sun), 0.);
    vec3 illum = skyAmb * (.48 + .52 * normal.y) + bounceCol * (.5 - .5 * normal.y) + sunCol * nd * vis;
    float occ=0.;
    for(int i=0;i<5;i++){float r=.034*exp2(float(i)*1.26); vec3 a=p+normal*r;occ+=sat((height(a.xz)-a.y+r*.69)/r)*.17;}
    illum*=1.-occ; color = albedo * illum;

    // Wet mineral film sheen on active travertine spill faces
    float s = station(q);
    float run = spill(q, floor(s + .5));
    float wetRim = band(-.06, .02, level - ground) * (1. - band(.4, 3.5, corridor(q)));
    vec3 halfV = normalize(sun - v);
    color += sunCol * pow(max(dot(normal, halfV), 0.), 48.) * sat(wetRim + run * .6) * vis * .42;

    float film=run*band(.48,.72,fract(s))*band(-.024,.008,level-ground);
    // Narrow rivulets accelerate as they descend. Their paths stay locked to the lip.
    float drop=max(0.,stage(floor(s)+1.)-p.y);
    float crossFlow=q.y-.21*q.x+.017*(fb(q*5.)-.5);
    float flute=fb(vec2(crossFlow*47.,p.y*1.3));
    float flight=12.*sqrt(.076+drop)-phase*2.+3.*flute;
    vec2 pathUV=vec2(crossFlow*74.,drop*1.65);
    float pulse=fb(pathUV+vec2(.32*cos(flight),1.52*sin(flight)));
    float spray=n(pathUV*1.72+vec2(.45*sin(flight),2.1*cos(flight+3.*flute)));
    float streak=band(.34,.75,.45*flute+.35*pulse+.2*spray);
    float sheet=film*band(.53,.89,run)*(1.-band(.022,.073,depth));
    sheet*=mix(.28,1.,exp(-sq((floor(s)+1.)*.94)))*(1.-band(.004,.016,footprint)*.39);
    float aeration=band(.01,.36,drop)*(.32+.68*band(.29,.62,flute));
    vec3 shine=vec3(.26,.42,.49)*(.5+streak)+vec3(.94,1.09,1.17)*streak*spray;
    color=mix(color,shine,aeration*.56*sheet);
    color+=sheet*(.033+.79*streak)*pulse*vec3(.79,.93,1.)*aeration;
    vec3 damp=color;
    if (depth > 0.) {
      float detail=1.-band(.013,.065,footprint);
      float eddy=fb(q*1.93);
      float shelter=fb(q*.81+16.);
      vec2 warp=q+.31*vec2(eddy,fb(q*1.54+37.));
      vec2 slope=vec2(.032,.013)*sin(dot(warp,vec2(7.,3.))+phase*2.+eddy*2.)
                +vec2(.009,-.027)*sin(dot(warp,vec2(3.,-14.))+phase*3.+eddy)
                +detail*vec2(-.014,.014)*sin(dot(warp,vec2(-27.,25.))-phase*5.+eddy*4.);
      slope*=.26+.74*band(.28,.74,shelter);
      slope+=detail*.017*vec2(sin(dot(warp,vec2(43.,26.))+phase*6.),cos(56.*warp.y-phase*7.+eddy*7.));
      vec3 wn=normalize(vec3(slope.x,1.,slope.y));
      float softSun=.28+.72*vis;
      vec2 bed=q+refract(v,wn,.75).xz*depth;
      float path = depth*(.86+.37*fb(bed*1.24)) / max(.65, -refract(v, wn, 1. / 1.333).y);
      // Silica-rich milky-turquoise geothermal absorption & scatter
      vec3 trans = exp(-path * vec3(8.9, 3.84, 3.52));
      vec3 milkyScatter = vec3(.004, .122, .16) * (skyAmb * 1.1 + sunCol * (.43 + .57 * softSun) * .45);
      // Subtle sun-caustic shimmer on shallow sinter floor
      vec2 lens=bed*5.7+slope*3.1;
      float caust=(.84+.41*band(.72,.998,ridge(lens+fb(lens*.8))))*softSun;
      vec3 pool = mix(albedo,vec3(.74,.76,.61),band(.0,.26,depth))*mix(illum,skyAmb+sunCol*.59*softSun,band(.02,.16,depth)) * mix(1., caust, .52 * detail) * trans + milkyScatter * (1. - trans);
      vec3 reflDir = reflect(v, wn);
      // Turbulent aeration below the main saddle. The contour follows the toe of the wall.
      float toe=exp(-sq((s+.24)/.095)-sq((q.y-.21*q.x)/.48));
      vec2 frothUV=vec2(q.y-.21*q.x,s)*vec2(21.,49.);
      float bubbles=fb(frothUV+vec2(.19*cos(phase*3.),.51*sin(phase*3.+44.*s))+eddy);
      pool+=vec3(.72,.86,.81)*toe*band(.026,.097,depth)*band(.24,.69,bubbles);
      float impact=spill(q,floor(s)+1.)*band(.49,.69,fract(s));
      float froth=impact*band(.0,.045,depth)*(1.-band(.05,.2,depth));
      pool+=vec3(.38,.42,.37)*froth*band(.31,.72,fb(q*29.+slope*5.));
      float fres = .076 + .89 * pow(1. - sat(dot(-v, wn)), 5.);
      float glint = pow(max(dot(reflDir, sun), 0.), 180.) * vis * 1.8;
      vec3 mirror=mix(vec3(1.58,1.62,1.6),vec3(.23,.46,.78),band(.0,.48,reflDir.y));
      float reachR=.035, transmission=1.;
      for(int i=0;i<38;i++){
        vec3 a=p+reflDir*reachR;
        float g=a.y-height(a.xz);
        if(g<.035){
          float alpha=(1.-band(1.3,4.2,reachR))*(1.-band(-.095,.035,g));
          mirror=mix(mirror,material(a,vec3(0,1,0),footprint)*(.12+.25*vis),alpha*transmission);
          transmission*=1.-alpha;
          if(transmission<.015)break;
        }
        reachR+=clamp(g*.34,.022,.42);
        if(reachR>6.)break;
      }
      color=mix(pool,mirror,fres)+sunCol*glint*.32;
      color = mix(damp, color, band(0., .055, depth)*(1.-film*(1.-band(.025,.075,depth))));
    }

    float haze = 1.-exp(-t/HAZE);
    color = mix(color, vec3(.44,.55,.64), haze);
    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 3800. : 1500.), sat(depth), t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);

  if (uDebug == 0) {
    float tau=steam(eye,v,hitT,vec3(3.9,2.66,3.8),1.18)+.145*steam(eye,v,hitT,vec3(-.3,-.78538,0.),.61);
    color=mix(color,vec3(1.57,1.52,1.43),1.-exp(-tau));
    color = aces(color * 1.04);
  }
  if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  return pow(max(color, 0.), vec3(1. / 2.2));
}
void main(){
 vec2 d=vec2(.24,-.23);
 fragColor=vec4(.5*(render(gl_FragCoord.xy-d)+render(gl_FragCoord.xy+d)),1.);
}
