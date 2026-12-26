#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-14-reef-pass
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// A breached Pacific coral atoll surrounding a turquoise lagoon, with a vegetated sand cay.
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
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
const mat2 R = mat2(.8, .6, -.6, .8);
float fb(vec2 p) {
  return .54 * n(p) + .27 * n(R * p * 2.03 + 17.) + .13 * n(p * 4.19 - 8.) +
         .06 * n(R * p * 8.37);
}
float ridge(vec2 p) { return 1. - abs(2. * fb(p) - 1.); }


uniform int uCamMode;
uniform int uLightMode;
uniform float uLoop;
const float FAR=6000.;
const vec3 EYE=vec3(-168,354,-559), LOOK=vec3(-20,0,-69);
const vec3 CLOSE=vec3(157,64,-331), CLOOK=vec3(95,0,-219);
const vec3 REVERSE=vec3(-416,315,465), RLOOK=vec3(0,0,24);
const vec3 SUN=vec3(-.39,.63,.86);
float phase;
float rim(vec2 p){
 vec2 a=p*vec2(.825,1);
 vec2 d=a/max(length(a),1.);
 return length(a)-235.-32.*sin(3.4*d.x+2.*d.y)-58.*(fb(d*4.)-.5)-6.*(fb(p*.049)-.5);
}
float channels(vec2 p){
 return max(exp(-sq((p.y-18.-.19*(p.x+290.)+9.*sin(p.x*.04))/42.))*band(150.,240.,-p.x),
 exp(-sq((p.x-66.+.48*(p.y-222.))/39.))*band(130.,187.,p.y));
}
float beachDistance(vec2 p){
 vec2 q=p-vec2(109,-220);
 float y=q.y-.125*q.x-.0026*q.x*q.x-5.*sin(q.x*.043);
 float spit=length(vec2((q.x-88.)*.18,y+7.+.29*(q.x-88.)-9.*exp(-sq((q.x-118.)/21.))))-9.+.038*(q.x-88.);
 float core=length(vec2((q.x+19.)*.32,y))-31.+.095*q.x+8.*exp(-sq((q.x-8.)/20.))*band(-18.,16.,y)-6.*exp(-sq((q.x+72.)/18.))+5.*(fb(p*.032)-.5);
 float blend=max(0.,9.-abs(core-spit));
 float bank=min(core,spit)-blend*blend/36.+2.*(fb(p*.087)-.5);
 float endcap=max(q.x-149.,-q.x-154.);
 return max(bank,endcap)+sq(max(0.,22.-abs(bank-endcap)))/88.;

}
float berm(vec2 p){
 float b=-beachDistance(p);
 return min(3.35,b*(.13+.076*(fb(p*.064)-.5)))+.21*band(0.,3.,b)*(fb(p*.32)-.5);
}
// Interleaved clumps of coastal scrub. Neighboring cells share continuous lobes.
float clump(vec2 p){
 vec2 cell=floor(p);
 float top=0.;
 for(int y=0;y<2;y++)for(int x=0;x<2;x++){
   vec2 id=cell+vec2(x,y);
   vec2 off=vec2(hash(id),hash(id+31.))-.5;
   vec2 d=(p-id-.37*off)*vec2(.95,1.15);
   float a=hash(id+78.);
   top=max(top,sqrt(max(0.,1.-dot(d,d)/( .21+.33*a)))*(.47+.53*a));
 }
 return top;
}
float land(vec2 p){
 float h=berm(p);
 if(h<.42)return h;
 float shelter=fb(p*.043)+.22*fb(p*.145)-.35*band(115.,202.,p.x);
 float shrub=band(.53,1.54,h+.84*(fb(p*.24)-.5))*band(.25,.49,shelter);
 float crown=band(1.25,2.25,h)*band(.38,.74,shelter);
 vec2 wind=vec2(.084,.046)*sin(phase+.39*p.x+.17*p.y);
 float tops=clump(R*(p+wind)*.157+ .36*vec2(n(p*.086),n(p*.13)));
 return h+shrub*(.4+1.8*fb(p*.63))+crown*(.56+(1.5+3.2*n(p*.061))*tops+1.13*fb((p+wind)*.52));
}
// Test the closest approach of a ray to a tapered midrib or bole.
void blade(vec3 p,vec3 ray,vec3 a,vec3 b,vec2 radius,float tone,inout vec3 hit){
 vec3 d=b-a, k=a-p;
 vec3 span=d-ray*dot(ray,d);
 float u=sat(-dot(span,k)/max(.00001,dot(span,span)));
 vec3 c=k+d*u;
 float z=dot(c,ray),w=mix(radius.x,radius.y,u);
 float gap=length(c-ray*z)-w;
 float aa=clamp(.56*z/uResolution.y,.17,.38);
 float cover=1.-band(-aa,aa,gap);
 if(z>0. && z<hit.x && cover>0.){
   hit.y=mix(hit.y,tone,cover/max(.00001,cover+hit.z));
   hit.z=max(hit.z,cover);
 }
}
vec3 grove(vec3 p,vec3 ray,float limit){
 vec3 hit=vec3(limit,0,0);
 for(int j=0;j<31;j++){
   vec2 id=vec2(float(j),71.);
   float r=hash(id),k=hash(id+6.);
   float x= j<12? 131.+r*29.:j<23?29.+r*42.:78.+r*23.;
   float y=-222.+(k-.5)*32.+.16*(x-110.)+9.*sin(.092*x);
   vec3 root=vec3(x,0,y);
   vec3 delta=root-p;
   if(length(delta-ray*dot(delta,ray))>23.)continue;
   root.y=berm(root.xz)-.18;
   if(root.y<.79)continue;
   float mature=band(.9,2.6,root.y);
   float height=4.1+6.7*hash(id+13.)+4.8*mature;
   float gust=.24*sin(phase+.053*x+.09*y);
   float damage=(1.-mature)*.54+.29*hash(id+26.);
   vec3 tip=root+vec3(5.*k-3.7,height,6.*r-3.);
   vec3 mid=mix(root,tip,.46)+vec3(.42*r,.0,-.61*k);
   blade(p,ray,root,mid,vec2(.18,.133),-1.,hit);
   blade(p,ray,mid,tip,vec2(.133,.115),-1.,hit);
   delta=tip-p;
   if(length(delta-ray*dot(delta,ray))>6.)continue;
   for(int i=0;i<17;i++){
     float a=float(i)*2.4+6.*r+.26*sin(float(i)*13.+y);
     float seed=hash(id+float(i)*3.);
     float tear=damage*band(-.65,.9,cos(a))*hash(id+float(i)+21.);
     float len=(2.45+2.68*seed)*(.59+.03*height)*(1.-tear);
     if(tear>.43)continue;
     vec3 dir=vec3(cos(a),0,sin(a))*len;
     float lift=2.05-.27*float(i)-1.1*seed;
     vec3 old=tip;
     for(int m=1;m<=5;m++){
       float t=float(m)/5.;
       vec3 end=tip+dir*t+vec3((gust+.12*sin(phase+a))*t*t,t*(lift+4.6*(1.-t)),0);
       blade(p,ray,old,end,vec2(.04)+.294*sin(3.14*vec2(t-.2,t))*(.6+.6*seed)*(1.-.45*tear),.025+.23*seed-.21*cos(a)+.31*t+.15*k,hit);
       old=end;
     }
   }
 }
 return hit;
}
vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  // Bright tropical Pacific trade-wind sky
  vec3 zenith = vec3(.055, .24, .60);
  vec3 horizon = vec3(.68, .82, .88);
  vec3 c = mix(horizon, zenith, pow(sat(y), .50));
  c += vec3(.38, .28, .14) * pow(s, 8.) * (1. - .5 * sat(y));
  vec2 q = v.xz / (y + .06) + .014*vec2(sin(phase),cos(phase));
  q = R * q * vec2(.75, 1.32) + vec2(42., 14.);
  float cloud = .64 * fb(q * .78) + .26 * fb(q * 2.9) + .10 * n(q * 11.);
  float vapor = band(.48, .70, cloud) * band(.01, .18, y);
  vec3 cDark = vec3(.58, .66, .74);
  vec3 cLit = vec3(1.18, 1.14, 1.06);
  c = mix(c, mix(cDark, cLit, band(.48, .68, cloud) * (.55 + .45 * s)), vapor * .92);
  c += vec3(.55, .42, .22) * pow(s, 32.) + vec3(3.0, 2.6, 2.0) * band(.9997, .99996, s);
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
  vec3 v = normalize(f + .485 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLight == 2 || uLightMode==2 ? vec3(.80, .20, .42) : uLightMode==3 ? vec3(-.4,.28,.9) : SUN);

  phase=6.2831853*fract(uTime/3.);
  float sea=eye.y/max(-v.y,.00001);
  float t=sea;
  vec3 color=sky(v,sun), normal=vec3(0,1,0);
  float depth=0.;
  int steps=0;
  vec3 key=vec3(1.95,1.825,1.51);
  // Bound primary land tests to the emergent bank.
  vec3 inv=sign(v+vec3(1e-12))/max(abs(v),vec3(1e-8));
  vec3 a=(vec3(-46,0,-286)-eye)*inv,b=(vec3(276,24,-95)-eye)*inv;
  vec3 l=min(a,b),h=max(a,b);
  float start=max(0.,max(l.x,max(l.y,l.z))), end=min(sea,min(h.x,min(h.y,h.z)));
  float prev=start;
  for(int i=0;i<300;i++){
    if(start>end) break;
    vec3 p=eye+v*start;
    float g=p.y-land(p.xz);
    steps=i;
    if(g<=0.){
      for(int j=0;j<6;j++){
        float m=.5*(start+prev);
        vec3 o=eye+m*v;
        if(o.y>land(o.xz))prev=m;else start=m;
      }
      t=start;break;
    }
    prev=start;
    start+=max(uReference?.075:.15,g*.23);
    if(start>end && prev<end)start=end;
  }
  vec2 q=eye.xz+t*v.xz;
  float px=t/uResolution.y;
  if(t<sea){
    float z=eye.y+t*v.y;
    vec2 e=vec2(max(.09,px*.55),0);
    normal=normalize(vec3(land(q-e)-land(q+e),2.*e.x,land(q-e.yx)-land(q+e.yx)));
    float cover=band(.11,.59,z-berm(q));
    vec3 leaf=mix(vec3(.014,.05,.023),vec3(.188,.307,.061),.31*fb(q*.49)+.55*n(q*.072)+.14*n(R*q*.18));
    vec3 base=mix(vec3(1.05,.884,.604)*(.44+.56*band(.05,.62,z+.25*(fb(q*.35)-.5))),leaf,cover);
    float sh=1.;
    for(int i=1;i<=14;i++){
      float d=.21*float(i)+.05*float(i*i);
      sh=min(sh,band(-.16,.16,z+sun.y*d-land(q+sun.xz*d)));
    }
    // A discontinuous wrack line near the last high-water mark.
    float wrack=band(.54,.77,fb(q*.41)+.26*(n(q*2.)-.5))*exp(-sq((z-.46+.23*(n(q*.52)-.5))/.125));
    base*=1.-.6*wrack;
    float canopyLight=.76+.59*fb(q*1.58+z*.52);
    base*=mix(.89+.1*n(q*2.4)+.12*n(q*.38),canopyLight,cover);
    color=base*(vec3(.34,.45,.59)*(.56+.44*normal.y)+key*sh*max(0.,dot(normal,sun)));
    float wash=1.-band(.0,.18,z);
    color=mix(color,vec3(1.21,1.24,1.17),wash*(.24+.34*n(q*.72)+.21*sin(phase+6.*fb(q*.034))));
  }else if(sea<FAR){
    float r=rim(q), pass=channels(q), f=fb(q*.034);
    float fan=fb(vec2(q.x*.023,q.y*.009)+fb(q*.011)*2.);
    // Scour beside the pass, with a recurved submerged flood delta.
    vec2 bar=q-vec2(-161,-64);
    bar.y+=.54*bar.x-.004*bar.x*bar.x+16.*(f-.5);
    float delta=length(bar*vec2(.24,1.));
    float shoals=1.-band(1.,36.,delta+25.*(fan-.5));
    float bank=r+72.*(fan-.5)+15.*(f-.5);
    float ribs=fb(q/max(length(q),1.)*64.+vec2(1.7*f,1.4*fan));
    bank+=band(-52.,-4.,r)*3.4*(ribs-.5);
    float bommie=band(.552,.68,f+.36*(fb(q*.146)-.5))*band(-169.,-89.,r)*(1.-band(-67.,-34.,r));
    float platform=band(-112.,-16.,bank)*(1.-band(7.,54.,bank));
    depth=mix(15.5-10.7*bommie+8.*(fan-.5),34.,band(-10.,30.,r))*(1.-platform)+platform*(1.1+3.65*f+1.2*(ribs-.5))+pass*22.;
    depth=mix(depth,1.4+1.9*f,shoals*(1.-pass));
    float beach=berm(q);
    float edge=max(0.,beachDistance(q));
    depth=mix(min(5.,edge*.16),depth,band(11.,52.,edge));
    vec2 radial=q/max(length(q),1.);
    vec2 bottom=q+refract(v,vec3(0,1,0),.75).xz*min(depth,6.);
    float current=fb(bottom*.014+33.);
    vec2 axis=radial+vec2(-radial.y,radial.x)*(.6*current-.36);
    float spur=band(-42.,7.,r)*band(.19,.56,current);
    float groove=mix(fb(bottom*.133+fb(bottom*.04)*2.),fb((bottom-axis*.69*r)*.195),spur);
    float apron=band(.42,.64,current+.28*(fan-.5));
    float gardens=band(.33,.61,fb(bottom*.059)+.36*(groove-.5));
    float head=band(.36,.64,fb(bottom*.31)+.49*(groove-.5)+.37*(gardens-.5)+.52*(apron-.5))*platform*band(.15,1.4,-beach);
    depth+=1.36*platform*(1.-gardens)*band(2.,16.,edge)-.89*head;
    depth=max(.44*band(0.,6.,edge),depth);
    head=max(head,.96*bommie*band(.22,.65,groove))*(1.-band(.12,.68,pass));
    vec3 rock=mix(vec3(.032,.036,.016),vec3(.29,.163,.084),.47*fb(bottom*.49)+.53*gardens);
    vec3 bed=mix(vec3(.91,.84,.61),rock,head);
    float focusing=1.-abs(2.*n(bottom*.62+vec2(.15*sin(phase),.21*cos(phase)))-1.);
    bed*=1.+.26*(sq(sq(focusing))-.3)*exp(-.27*depth)*(1.-band(.22,.82,px));
    // Crossing swell and shorter wind waves, filtered by projected wavelength.
    float swell=.37*q.x-.32*q.y+7.2*fb(q*.061)+phase;
    float filterWidth=px/max(.09,-v.y);
    vec2 drift=vec2(cos(phase),sin(phase));
    vec2 w=R*q*vec2(.57,1.04);
    vec2 slope=(vec2(n(w+drift*.36),n(w*.85-drift*.45+37.))-.5)*.085*(1.-band(.45,2.6,filterWidth));
    slope+=.061*(vec2(n(w*.26+drift*.19),n(w*.21-drift*.16+41.))-.5)*(1.-band(2.,8.,filterWidth));
    slope+=(.015*cos(swell)*vec2(.77,-.65)+.012*cos(.16*q.x-.94*q.y+2.*phase+8.*f)*vec2(.16,-.99))*(1.-band(.85,5.,filterWidth))*(.36+.64*band(-60.,20.,r));
    normal=normalize(vec3(slope.x,1,slope.y));
    float path=depth/max(.58,-refract(v,normal,.75).y);
    vec3 tr=exp(-vec3(.525,.181,.136)*path);
    vec3 vol=mix(vec3(.008,.397,.419),vec3(.004,.038,.116),band(4.5,27.,path));
    vec3 ref=reflect(v,normal);
    float fres=.022+.93*pow(1.-sat(dot(-v,normal)),5.);
    color=mix(bed*tr*(.3+key*sun.y)+vol*(1.-tr),sky(ref,sun),fres*.76);
    // Bores travel in over the outer ledge, interrupted by the passes.
    float exposed=band(-.75,.38,dot(q/max(1.,length(q)),vec2(.84,-.53)));
    float front=min(.6*r+.4*bank-9.,edge-18.-13.*fan);
    float patchiness=fb(q*.026+8.);
    float damage=fb(q*.012+29.);
    float shoal=front+10.*(damage-.5)+5.*(patchiness-.5);
    float surge=shoal+4.*(f-.5)+.86*n(q*.4);
    float breaker=.5+.5*cos((.48+.13*(damage-.5))*surge+phase+2.4*n(q*.046));
    float lace=fb(q*.49+.34*drift+radial*.47*sin(.48*surge+phase));
    lace=mix(lace,.5,band(1.2,4.8,filterWidth)*.71);
    float breakZone=exp(-sq(surge/(3.+12.*damage)))*(1.-band(.04,.54,pass))*(.09+.91*exposed)*band(.28,.62,patchiness+.65*(damage-.5))*(1.-band(5.,25.,depth));
    float foam=breakZone*band(.61,1.09,lace+.58*breaker*breaker)*(.43+.57*band(.22,.58,n(q*.073)));
    float backwash=exp(-sq((shoal+9.)/8.))*band(.41,.81,lace+.21*breaker);
    foam+=.19*exposed*backwash*band(.31,.74,damage)*(1.-band(.04,.54,pass));
    float runup=exp(-sq(edge/1.8))*(.5+.5*sin(phase+f*6.));
    foam+=.24*runup*band(.32,.62,lace);
    float swash=exp(-sq((edge-1.05-.95*sin(phase+f*6.))/.75));
    foam=max(foam,swash*band(.24,.63,lace)*(.19+.61*gardens));
    float glitter=pow(max(0.,dot(ref,sun)),152.);
    color+=key*glitter*.21;
    color=mix(color,vec3(2.04,2.36,2.49),foam);
  }
  if(t<sea || (q.x>0. && q.x<235. && q.y> -310. && q.y< -145.) || (max(l.x,max(l.y,l.z))<=min(h.x,min(h.y,h.z)) && end>0.)){
    vec3 palm=grove(eye,v,t);
    float shade=depth<5.?grove(eye+t*v+.04*sun,sun,54.).z:0.;
    color*=1.-.53*shade*exp(-depth*.8);
    vec3 foliage=mix(vec3(.013,.048,.021),vec3(.29,.439,.058),sat(palm.y));
    color=mix(color,palm.y<0.?vec3(.14,.093,.057):foliage,palm.z);
  }
  if(v.y<0.){
    vec3 air=vec3(.49,.73,.98);
    if(sea>=FAR && t==sea)color=mix(vec3(.004,.038,.116),sky(reflect(v,vec3(0,1,0)),sun),.76*(.022+.93*pow(1.+v.y,5.)));
    color=mix(color,air,1.-exp(-t/12300.));
    color=mix(color,sky(vec3(v.x,.001,v.z),sun),band(4200.,16000.,t));
  }
  if(uDebug==1)color=.5+.5*normal;
  else if(uDebug==2)color=vec3(float(steps)/300.,sat(depth),sat(t/FAR));
  else color=aces(color);
  if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  fragColor=vec4(pow(max(color,0.),vec3(1./2.2)),1);
}
