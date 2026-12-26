#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-15-evaporite-salar
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Efflorescent halite polygons surrounding mirror-calm brine pans beneath Andean peaks.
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
vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  return clamp(m2 * (a / b), 0., 1.);
}
uniform float uTime;
uniform int uLightMode,uCamMode;
uniform float uOpen;
const float L=.018;
vec3 sun;
float phase;
float peak(float x){return exp(-x*x);}
vec3 sky(vec3 v){
 float y=max(0.,v.y),s=sat(dot(v,sun));
 vec2 q=v.xz/(y+.055)*vec2(1.3,2.3);
 q+=.36*vec2(fb(q*1.3),fb(q*1.6+17.));
 float bank=fb(q+vec2(11.,12.6));
 float a=fract(phase/6.2831853),b=fract(a+.5);
 float cirrus=mix(fb(q*4.-vec2(a*.29,0)),fb(q*4.-vec2(b*.29,0)),band(.0,1.,abs(a*2.-1.)));
 float cloud=band(.51,.745,bank*.53+cirrus*.39+.08*fb(q*19.))*band(.06,.23,y);
 vec3 air=mix(vec3(1.28,.92,.63),vec3(.041,.225,.53),band(.005,.305,y));
 return mix(air,mix(vec3(.57,.46,.45),vec3(1.55,1.14,.82),band(.42,.72,cirrus*.5+bank*.5)),cloud)+
  vec3(1.,.55,.22)*(pow(s,22.)+7.*band(.99991,.99997,s)+.32*pow(s,490.));
}
// High volcanic cordillera, horizontal units in km
float land(vec2 p){
 vec2 d=p-vec2(-2.4,-9.);
 float r=length(d);
 vec2 slope=d/(r+.17);
 float gullies=fb(slope*9.+p*.51)+.33*fb(slope*32.+p*2.);
 float cone=1.83*exp(-.62*sqrt(r*r+.068))+.18*(gullies-.68)*band(.02,.6,r);
 cone+=.24*peak(length(d-vec2(.34,-.08))*3.)-.18*peak(length(d-vec2(-.09,0))*7.);
 cone+=band(.15,1.2,r)*(.079*(fb(p*4.7)-.5)+.044*(fb(p*13.)-.5));
 float apron=band(4.3,7.6,length(p)+1.15*(fb(p*1.4)-.5));
 float spur=peak(length((p-vec2(2.72,-5.6))*vec2(1.2,.52)))*(.22+.28*fb(p*2.3));
 float range=band(7.,10.,length(p))*(.39+1.12*sq(fb(R*p*.38))+.18*fb(p*3.));
 float fans=.087*sq(fb(p*2.1))+.011*fb(p*10.);
 return max(range,apron*(cone+(.06+.52*sq(fb(p*.85))+.09*fb(p*5.))))+spur*band(3.1,4.85,length(p))+
        fans*band(3.11,3.7,length(p))*(.36+.64*band(-.5,1.,p.x));
}
vec3 horizon(vec3 v,vec3 eye){
 vec3 c=sky(v);
 bool reflected=eye.y<L;
 float clearance=1.;
 if(v.y>.31)return uDebug==2?vec3(0.):c;
 float t=2.82;
 for(int i=0;i<180;i++){
  vec3 a=eye*.001+v*t;
  float h=land(a.xz),g=a.y-h;
  clearance=min(clearance,g/t);
  if(g<.00045){
   vec2 e=vec2(max(.006,t*(reflected?.007:.00155)),0);
   vec3 N=normalize(vec3(land(a.xz-e)-land(a.xz+e),2.*e.x,land(a.xz-e.yx)-land(a.xz+e.yx)));
   if(uDebug==1)return .5+.5*N;
   if(uDebug==2)return vec3(float(i)/180.,0.,t/16.);
   float snow=band(reflected?1.28:1.39,reflected?1.67:1.5,h+.59*(fb(a.xz*7.)-.5)+.32*(N.y-.7)-.18*N.x);
   float scree=fb(a.xz*23.+N.xz*.23);
   float shade=1.;
   for(int j=1;j<=7;j++){float r=.022*float(j*j);shade=min(shade,band(-.08,.055,(a.y+r*sun.y-land(a.xz+r*sun.xz))/r));}
   vec3 rock=mix(mix(vec3(.14,.071,.068),vec3(.49,.21,.096),.56*fb(a.xz*3.)+.44*scree),vec3(.98),snow);
   rock*=.68+.61*scree;
   if(reflected)shade=mix(shade,.64,.72);
   c=rock*(vec3(.155,.253,.51)+vec3(2.58,1.55,.78)*(.19+.81*shade)*max(dot(N,sun),0.));
   c=mix(c,vec3(.49,.59,.89),1.-exp(-t*.0039*t));
   c=mix(c,vec3(.84,.68,.56),.21*exp(-h*8.));
   float strand=1.-band(.001,.008+.014*fb(a.xz*12.),h);
   c=mix(c,mix(vec3(.41,.29,.23),vec3(1.35,1.18,1.),fb(a.xz*43.)),strand*.28);
   return c;
  }
  t+=max(.026,min(.28,g*.76));
  if(t>16.)break;
 }
 // Blend near-misses into the ridge within the brine reflection footprint.
 if(uDebug==2)return vec3(0.);
 if(reflected)c=mix(vec3(.235,.238,.32),c,band(0.,.012,clearance));
 return c;
}
float edge(vec2 p){
 vec2 catchment=vec2(n(p*.38+16.),n(p*.32-8.))-.5;
 vec2 q=R*(p+1.35*catchment)/1.22+.22*vec2(n(p*.55),n(p*.48+4.))+.052*vec2(n(p*2.),n(p*2.+12.));
 vec2 b=floor(q),f=q-b;
 float a=8.,c=9.;
 for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++){
  vec2 o=vec2(i,j),k=b+o;
  vec2 v=o+.18+.64*vec2(hash(k),hash(k+37.))-f;
  float d=dot(v,v)+.22*hash(k+vec2(22.,-8.));
  c=min(c,max(a,d));a=min(a,d);
 }
 return sqrt(c)-sqrt(a);
}
float pan(vec2 p){
 float basin=band(19.,39.,length(p)+12.*(fb(p*.2)-.5));
 float channel=peak((p.x-.53*sin(p.y*1.9)+1.42)*1.68)*band(1.5,4.7,-p.y);
 float shore=-p.y-.58*p.x+1.34*channel+2.7*(fb(p*.32)-.5);
 return .049-.18*basin-.059*band(2.1,6.,shore)-.12*band(6.,10.,shore)+.082*(fb(p*.55)-.5);
}
// Angular intergrown salt clusters preferentially nucleate along wet margins.
float chips(vec2 p){
 vec2 id=floor(p);
 vec2 u=fract(p)-.5+.24*(vec2(hash(id+12.),hash(id-8.))-.5);
 float k=hash(id),a=5.*k;
 u=abs(mat2(cos(a),sin(a),-sin(a),cos(a))*u);
 float facet=max(max(u.x,u.y*(.89+.38*k)),.63*(u.x+u.y));
 return sat((.165+.14*hash(id+3.)-facet)*13.)*band(.11,.67,k);
}
float height(vec2 p){
 float a=n(p*7.),b=n(p*23.),g=n(p*81.);
 float d=edge(p)+.034*(b-.5)+.016*(g-.5);
 float age=fb(p*.97+3.);
 float lip=peak(d*(6.+9.*age+4.*a));
 vec2 growth=p+.032*vec2(n(p*10.),n(p*8.+13.));
 float cluster=chips(growth*24.)+.62*chips(R*growth*43.)+.32*chips(p*89.);
 float damage=band(.27,.76,n(p*13.+.45)+.31*(g-.5));
 cluster=mix(.29*g+.23*n(p*48.)+.135*n(p*183.),cluster,damage);
 float old=band(.25,.7,n(p*.88+3.)+.28*(a-.5));
 lip*=(.38+.61*old+.18*b)*band(.19,.43,age+.28*(a-.5));
 float scab=band(.39,.87,n(p*2.1)+lip*.55+.18*(b-.5));
 float bed=pan(p);
 float rind=band(.025,.05,bed)*scab;
 float beach=band(.012,.03,bed)*(1.-band(.036,.055,bed));
 float raft=band(.43,.69,fb(p*5.1)+.24*(b-.5))*beach;
 return bed+raft*(.004+.003*cluster+.002*g+.002*n(p*52.))+.0014*b+.0006*g+.006*n(p*4.)+.0025*rind*rind*cluster*band(.27,.69,b)+.0011*rind*n(p*62.)+
   lip*(.020+.016*a+.012*b+.004*g+.012*cluster);
}
vec3 draw(vec3 eye,vec3 v){
 if(v.y>=0.)return horizon(v,eye);
 float tw=max(0.,min(500.,(L-eye.y)/v.y));
 float t=max(0.,(.225-eye.y)/v.y),lo=t;
 int steps=0;
 if(length((eye+t*v).xz)<47.+(tw-t)){
  for(int i=0;i<320;i++){
   steps=i;
   vec3 a=eye+t*v;
   if(length(a.xz)>46. && dot(a.xz,v.xz)>0.){t=tw;lo=tw;break;}
   float g=a.y-height(a.xz);
   if(g<=0.||t>=tw)break;
   lo=t;
   t=min(tw,t+max(.00068,g/(1.65-v.y))*(uReference?.55:1.));
  }
  for(int i=0;i<7;i++){
   float m=.5*(lo+t);
   vec3 a=eye+m*v;
   if(a.y>height(a.xz))lo=m;else t=m;
  }
 }else t=tw;
 vec3 p=eye+t*v;
 vec2 q=p.xz;
 float h=height(q),depth=max(0.,L-h);
 float px=t/uResolution.y;
 vec2 e=vec2(max(.00054,px),0.);
 vec3 N=normalize(vec3(height(q-e)-height(q+e),2.*e.x,height(q-e.yx)-height(q+e.yx)));
 vec3 col;
 if(t>=tw||depth>.0001){
  vec2 b=q*.8;
  float projected=px/max(.01,-v.y)*sqrt(min(1.,uResolution.y/900.));
  float fetch=band(.0,.035,depth)*(1.-band(.045,.24,projected));
  float gust=band(.18,.68,fb(q*.34+21.));
  b+=.34*vec2(fb(q*.76),fb(q*.66+17.));
  float windZone=fb(q*.51+13.);
  float spread=band(.19,.72,windZone);
  float breeze=.26+1.17*gust;
  breeze*=.91+.16*sin(dot(q,vec2(1.2,2.3))-phase);
  vec2 tilt=vec2(.002,.006)*sin(dot(b,vec2(10,17))-phase*2.+n(b)*2.)
           *(.46+spread)+vec2(-.003,.004)*sin(dot(b,vec2(-17,25))-phase*3.+windZone*6.)*(1.35-spread)
           +vec2(.002,.003)*sin(dot(b,vec2(29,21))-phase*4.+n(b*2.));
  tilt+=vec2(.001,.0028)*sin(dot(b,vec2(14,52))-phase*5.+fb(b)*6.)*(1.-band(.018,.079,projected));
  tilt*=1.-.87*band(.022,.098,projected);
  tilt+=vec2(-.0012,.0022)*sin(dot(q,vec2(-3.7,6.2))+2.*windZone-phase)*(1.-spread);
  vec3 wn=normalize(vec3(tilt.x*fetch*breeze,1.,tilt.y*fetch*breeze));
  vec3 ref=reflect(v,wn);
  vec3 bed=mix(vec3(.34,.238,.18),vec3(.014,.207,.207),band(0.,.055,depth));
  bed*=.58+.52*fb(q*4.)+.19*N.y+.14*n(q*36.);
  float contact=band(.001,.013,depth);
  float lee=height(q+sun.xz*.083)-L;
  bed*=1.-.39*band(.0,.027,lee-.083*sun.y);
  bed=mix(vec3(.21,.144,.118),bed,contact);
  vec3 env=horizon(ref,vec3(eye.x,2.*L-eye.y,eye.z));
  float glint=pow(sat(dot(ref,sun)),1150.);
  col=mix(bed,env,.065+.935*pow(1.-sat(-v.y),3.85))+vec3(.45,.27,.13)*glint*fetch;
 }else{
  vec3 base=mix(vec3(.44,.29,.22),vec3(.92,.9,.84),band(.018,.061,h));
  float vis=1.,r=.006;
  for(int i=0;i<19;i++){
   float gap=h+.001+r*sun.y-height(q+r*sun.xz);
   vis=min(vis,sat(.52+gap/(.002+.068*r)));
   r*=1.28;
  }
  float grit=n(q*135.);
  float moist=1.-band(.018,.048,h+.014*(fb(q*9.)-.5));
  float bloom=band(.37,.63,fb(q*3.)+.15*(grit-.5));
  float crust=band(.004,.012,h-pan(q))*(1.-band(.05,.07,h));
  base=mix(base,vec3(.95,.925,.87),crust);
  moist*=1.-.76*crust;
  base=mix(base,vec3(.94,.94,.93),bloom*(.62-.47*moist));
  base*=1.-moist*.38;
  N=normalize(N+vec3(grit-.5,0.,n(q*147.+2.)-.5)*(.14+.21*bloom)*(1.-.75*moist)*(1.-band(.003,.012,px)));
  float shelter=.25*(height(q+.021)+height(q-.021)+height(q+vec2(.021,-.021))+height(q-vec2(.021,-.021)))-h;
  // Fine porous efflorescence on exposed facets, faded at the pixel footprint.
  vec2 pore=R*q*386.;
  float frost=(1.-band(.0006,.0025,px))*(.2+.8*bloom)*(1.-.7*moist);
  N=normalize(N+.42*frost*vec3(n(pore)-.5,0.,n(pore+44.)-.5));
  float cavity=1.-.48*band(.0003,.011,shelter);
  base*=cavity*(.74+.23*grit+.15*n(q*27.)+.17*n(q*5.));
  col=base*(vec3(.194,.306,.511)*(.58+.42*N.y)+vec3(2.92,2.04,1.25)*max(dot(N,sun),0.)*vis);
  col=mix(col,sky(reflect(v,N)),moist*.4*pow(1.-sat(dot(-v,N)),2.));
  col+=vis*vec3(1.8,1.44,.92)*pow(sat(dot(normalize(sun-v),N)),72.)*band(.45,.88,grit);
 }
 if(uDebug==1)return .5+.5*N;
 if(uDebug==2)return vec3(float(steps)/320.,depth,t/3700.);
 return col;
}
void main(){
 vec3 eye=vec3(0,1.75,0),look=vec3(0,0,-9.8);
 if(uView==1||uCamMode==1){eye=vec3(-.68,.337,-2.48);look=vec3(-.22,0,-3.05);}
 if(uView==2){eye=vec3(-9,3.218,-17);look=vec3(6,.15,29);}
 if(length(uEye-uTarget)>.001){eye=uEye;look=uTarget;}
 vec3 f=normalize(look-eye),right=normalize(cross(f,abs(f.y)>.999?vec3(0,0,1):vec3(0,1,0))),up=cross(right,f);
 vec2 uv=(2.*gl_FragCoord.xy-uResolution)/uResolution.y;
 vec3 v;
 sun=normalize(uLight==1||uLightMode==1?vec3(.32,.94,-.34):uLight==2||uLightMode==2?vec3(.84,.12,.42):uLightMode==3?vec3(-.3,.25,-1):vec3(.91,.215,-.36));
 phase=6.2831853*fract(uTime/3.);
 // Rotated four-point integration keeps salt silhouettes and reflected ridges stable.
 vec3 c=vec3(0.);
 for(int i=0;i<4;i++){
  vec2 offset=i==0?vec2(-.375,.125):i==1?vec2(.125,.375):i==2?vec2(.375,-.125):vec2(-.125,-.375);
  vec2 sampleUV=uv+offset*2./uResolution.y;
  v=normalize(f+.5*(sampleUV.x*right+sampleUV.y*up));
  c+=.25*draw(eye+uSlide*right,v);
 }
 if(uDebug==0)c=aces(c);
 if(uLightMode==1)c=vec3(dot(c,vec3(.2126,.7152,.0722)));
 fragColor=vec4(pow(max(c,0.),vec3(1./2.2)),1);
}
