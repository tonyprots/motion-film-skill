#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-05-basalt-headland
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Marine undercutting of a columnar basalt headland, sea stack & reef in North Atlantic swell.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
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


float time;
float cloudLayer(vec2 q,float phase){
 vec2 wind=vec2(.114,.028)*phase;
 return .66*fb((q-wind)*.78)+.24*fb((q-wind)*2.9)+.10*n((q-wind)*10.);
}
vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  // Dramatic North Atlantic coastal sky with silver-lined marine clouds
  vec3 zenith = vec3(.026,.105,.23);
  vec3 horizon = mix(vec3(.64, .74, .80), vec3(.86, .80, .72), pow(s, 3.));
  vec3 c = mix(horizon, zenith, pow(sat(y), .48));
  c += vec3(.42, .30, .16) * pow(s, 7.) * (1. - .55 * sat(y));
  vec2 q = v.xz / (y + .055);
  q = R * q * vec2(.89, 1.16) + vec2(20., 9.); q+=.22*fb(q*1.5);
  float phase=fract(uTime/3.);
  float cloud=mix(cloudLayer(q,phase),cloudLayer(q,phase-1.),band(.0,1.,phase));
  cloud+=.107*(fb(q*7.)-.5);
  float vapor = band(.37, .62, cloud) * band(.01, .16, y);
  vec3 cDark = mix(vec3(.099,.16,.235), vec3(.62, .62, .64), pow(s, 3.));
  vec3 cLit = vec3(.83, .78, .69);
  c = mix(c, mix(cDark, cLit, band(.45, .68, cloud) * (.55 + .45 * pow(s, 2.))), vapor * .93);
  c += vec3(.58, .42, .20) * pow(s, 28.) + vec3(2.8, 2.3, 1.7) * band(.99965, .99995, s);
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
uniform int uCamMode;
uniform int uLightMode;
const float farT=165.;
// Two intersecting cooling fronts. Continuous piecewise affine mapping
// lets the same clipping code follow a joint through a change of dip.
vec2 plane(vec3 p){
 float a=p.z-12.+.19*p.x;
 return p.xz+vec2(-.53,.35)*max(0.,p.z-27.-.92*p.y)-vec2(-.53,0.)*max(0.,p.z-27.)+vec2(.054,-.04)*p.y+vec2(-.29,.115)*(abs(a+.54*p.y)-abs(a-.54*p.y))
       +vec2(.11,-.08)*max(0.,2.6-p.y+.18*p.x-.049*p.z);
}
vec2 site(vec2 id){
 return id+.5+vec2(.20*mod(id.y,2.)-.10,0)+.38*(vec2(hash(id),hash(id+51.))-.5);
}
vec2 nearest(vec2 q){
 vec2 b=floor(q),owner=b;
 float best=4.;
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
  vec2 k=b+vec2(i,j),d=site(k)-q;
  if(dot(d,d)<best){best=dot(d,d);owner=k;}
 }
 return owner;
}
float shore(vec2 q){
 float coast=q.x-3.+5.*sin(q.y*.163-.9)+4.*sin(q.y*.041)-12.*band(24.,45.,q.y);
 vec2 blade=R*(q-vec2(-14.4,18.));
 float stack=3.6-max(abs(blade.x)*1.29+.27*abs(blade.y),.70*abs(blade.y+.46*blade.x));
 stack=max(stack,1.4-length((blade+vec2(.28,4.6))*vec2(1.45,.74)));
 // Remnant low sill follows a diagonal weakness across the bench.
 vec2 sill=R*(q-vec2(-9.,-.5));
 float reef=.75-length((sill-vec2(.6,.1))*vec2(.39,1.65));
 reef=max(reef,.12-length((sill-vec2(4.,-.43))*vec2(.57,1.8)));
 reef=max(reef,-.25-length((sill+vec2(2.37,.42))*vec2(.65,1.26)));
 return max(max(stack,reef),coast)+2.6*(fb(q*.34)-.5);
}
float crown(vec2 q){
 float d=shore(q),r=hash(q+3.);
 float mass=7.8-5.1*band(29.,40.,q.y)+3.37*band(55.,69.,q.y)+5.9*fb(q*.123)+1.88*sin(q.y*.25);
 float scar=band(.38,.66,fb(q*.29+11.));
 float rim=band(.7,3.9,d+.84*scar);
 float inland=mass-4.3*(1.-band(.5,2.9,abs(q.y-9.+.28*q.x)))-2.1*band(.4,.59,fb(q*.32))+1.55*band(4.,7.,d)-4.3*scar*(1.-band(2.,5.,d));
 vec2 blade=R*(q-vec2(-14.4,18.));
 float fin=clamp(5.48-.52*blade.y-1.46*abs(blade.x)-3.*scar-2.6*band(.16,1.49,blade.x)-1.3*band(2.4,4.4,-blade.y),1.,10.);
 float isle=1.-band(-11.,-7.,q.x);
 float bench=-2.35+3.29*band(-3.,.7,d);
 if(q.y<5.&&q.x< -5.)return bench+.37*(r-.5)-.23-.097*(q.x+9.);
 return bench+mix(1.12*band(-1.,1.6,d)+inland*rim,fin*band(-.12,3.2,d),isle)
   +(r-.5)*mix(2.4,.84,band(2.,5.,d))*band(-2.5,.0,d);
}
float bed(vec2 p){return crown(site(nearest(p)));}
// Swell and crossing wind sea, phase locked to a three second period
float breaker(vec2 q){
 float a=dot(q,vec2(.43,.19))-time+1.3*n(.13*q);
 float d=shore(q);
 return band(-3.4,-.6,d)*(1.-band(.8,2.1,d))*band(.16,.99,sin(a));
}
float wave(vec2 q){
 float a=dot(q,vec2(.43,.19))-time+1.3*n(.13*q);
 return .46*breaker(q)+.34*sin(a)-.074*cos(2.*a)+.12*sin(dot(q,vec2(.29,-.42))-time)
 +.054*sin(dot(q,vec2(1.63,.59))-2.*time)+.032*sin(dot(q,vec2(1.23,-1.41))-2.*time);
}
float ocean(vec3 o,vec3 v){
 float t=0.;
 if(o.y>1.1){if(v.y>=0.)return farT;t=(1.1-o.y)/v.y;}
 for(int i=0;i<220;i++){
  if(t>=farT)return farT;
  vec3 p=o+t*v;
  float d=p.y-wave(p.xz);
  if(d<(uReference?.00008:.0006))return t;
  t+=d/((p.y>1.3?.65:1.19)+max(-v.y,0.));
 }
 return farT;
}
// Walk across cell bisectors. Each crown and each riser has an explicit intersection.
// Clip a ray interval against an outward facing plane with signed origin offset b.
void clipFace(float b,vec3 normal,vec3 v,inout vec2 span,inout vec3 face){
 float k=dot(normal,v);
 if(abs(k)<1e-7){if(b>0.)span.y=-1.;return;}
 float t=-b/k;
 if(k>0.)span.y=min(span.y,t);
 else if(t>span.x){span.x=t;face=normal;}
}
vec2 tilt(vec2 id){return vec2(hash(id+83.),hash(id+47.))-.5;}
// Small spalls recess the plane along the incoming ray. Stay within the
// clipped volume, so chipped outlines always expose the next real surface.
float fracture(vec3 p,vec2 id){
 vec2 local=p.xz-site(id);
 float r=hash(id+9.);
 float level=p.y+dot(local,tilt(id)*1.21)+.46*n(vec2(p.y*.81,r*47.))
        +.104*n(p.xz*4.+p.y)+.032*n(p.xz*14.-p.y);
 return fract(level/(.76+1.62*r)+hash(id+43.))-.5;
}
float spall(vec3 p,vec2 id){
 vec2 s=p.xz+vec2(.51,1.03)*p.y;
 float wear=1.-band(1.,5.,p.y);
 float seam=abs(fracture(p,id));
 float breach=band(.31,.67,n(s*1.48+id));
 return .005+.026*n(s*8.)+.049*breach+.083*(1.-band(.0,.073,seam))*(.32+breach)
        +.028*wear*n(s*3.);
}
// Angular debris apron in a second, finer fracture system.
float apron(vec2 q){
 float d=shore(q);
 float lobe=band(.36,.73,fb(.26*q+16.));
 lobe*=.31+.69*band(-9.,-3.,q.x);
 lobe+=.79*(1.-band(1.,5.,length(q-vec2(-2.,10.))));
 return min(3.1,-1.29+.51*(d+1.9)+lobe*1.36+.49*(hash(8.+q)-.5));
}
float segmentTrace(bool debris,vec3 o,vec3 v,float limit,out vec3 N,out vec2 id,out float h,out float steps){
 vec2 org=o.xz,dir=v.xz,lean=vec2(0);
 float t=0.;
 steps=0.;h=-3.;id=vec2(0.);N=vec3(0,1,0);
 if(o.y>20.){if(v.y>=0.)return farT;t=(20.-o.y)/v.y;}
 id=nearest(org+t*dir);
 N=vec3(0,1,0);
 for(int k=0;k<300;k++){
  steps=float(k);
  float y=o.y+t*v.y;
  if(t>=limit||(y>20.01&&v.y>=0.))break;
  vec2 c=site(id);
  h=debris?apron(c*.45):crown(c);
  float endT=limit;
  vec2 next=id,face=vec2(1,0);
  vec2 span=vec2(-100.,limit);
  vec3 normal=N;
  vec2 slope=tilt(id)*(.72+.68*(1.-band(2.,6.,h)))+.12*vec2(.6,.8)*(1.-band(.3,2.8,h));
  if(c.x< -9.&&c.y>8.)slope*=.63;
  if(debris)slope=tilt(id)*(.34+.4*hash(id+3.));
  if(!debris&&c.y<5.&&c.x< -5.)slope*=.44;
  vec3 cap=vec3(slope.x,1.-dot(lean,slope),slope.y);
  float top=o.y-h+dot(org-c,slope);
  clipFace(top,cap,v,span,normal);
  for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
   if(i==0&&j==0)continue;
   vec2 l=id+vec2(i,j),d=site(l)-c;
   float denom=dot(d,dir),dist=dot(c+.5*d-org,d);
   if(denom>1.e-7){
    float a=dist/denom;
    if(a<endT&&a>t+.000001){endT=a;next=l;face=-d;}
   }
   if(span.x<span.y){
    float inv=inversesqrt(dot(d,d));
    vec3 side=vec3(d.x,-dot(lean,d),d.y)*inv;
    float chip=hash(l+id*7.);
    float bevel=.025+chip*chip*(.29+.14*(1.-band(1.,6.,h)));
    if(debris)bevel=.048+.16*chip;
    float wall=(debris?.008:.009)-dist*inv;
    clipFace(wall,side,v,span,normal);
    clipFace(wall+bevel+top*.64,side+cap*.64,v,span,normal);
    // The wave notch widens toward the submerged foot.
    if(!debris)clipFace(wall+.094*(1.38-o.y),side-vec3(0,.094,0),v,span,normal);
   }
  }
  if(span.x<min(endT,span.y)){
   vec3 faceN=normalize(normal);
   float rate=max(.12,-dot(faceN,v));
   float at=max(t,span.x);
   float finish=min(endT,span.y);
   for(int m=0;m<7;m++){
    float gap=spall(o+v*at,id)-(at-span.x)*rate;
    if(gap<.0008)break;
    at+=gap/(rate+.48);
    if(at>=finish)break;
   }
   if(at<finish){N=faceN;return at;}
  }
  t=max(t,endT);id=next;
  N=normalize(vec3(face.x,-dot(face,lean),face.y));
 }
 return farT;
}
float massif(vec3 o,vec3 v,float limit,out vec3 N,out vec2 id,out float h,out float steps){
 float start=0.;
 N=vec3(0,1,0);id=vec2(0);h=-3.;
 float a=o.z-12.+.19*o.x, b=v.z+.19*v.x;
 float cuts[5];
 vec3 roots=vec3(-a-.54*o.y,-a+.54*o.y,2.6-o.y+.18*o.x-.049*o.z);
 vec3 rate=vec3(b+.54*v.y,b-.54*v.y,v.y-.18*v.x+.049*v.z);
 for(int i=0;i<3;i++)cuts[i]=abs(rate[i])<1.e-7?limit:roots[i]/rate[i];
 cuts[3]=abs(v.z)>.000001?(27.-o.z)/v.z:limit;
 cuts[4]=abs(v.z-.92*v.y)>.000001?(27.+.92*o.y-o.z)/(v.z-.92*v.y):limit;
 steps=0.;
 for(int i=0;i<6;i++){
  float endT=limit;
  for(int j=0;j<5;j++)if(cuts[j]>start)endT=min(endT,cuts[j]);
  vec3 p=o+v*start,m=o+v*((start+endT)*.5);
  float w=m.z-12.+.19*m.x;
  float l=sign(w+.54*m.y),r=sign(w-.54*m.y);
  vec2 g=vec2(-.29,.115);
  vec2 slip=m.y<2.6+.18*m.x-.049*m.z?vec2(.11,-.08):vec2(0);
  vec2 dx=.18*slip+vec2(1,0)+.19*g*(l-r);
  vec2 dz=-.049*slip+vec2(0,1)+g*(l-r);
  vec2 dy=vec2(.054,-.04)+g*.54*(l+r)-slip;
  vec2 rake=m.z>27.+.92*m.y?vec2(-.53,.35):vec2(0);
  dz+=rake-(m.z>27.?vec2(-.53,0.):vec2(0));
  dy-=.92*rake;
  vec2 q=plane(p),d=dx*v.x+dy*v.y+dz*v.z;
  float k;
  float t=segmentTrace(false,vec3(q.x,p.y,q.y),vec3(d.x,v.y,d.y),endT-start,N,id,h,k);
  steps+=k;
  if(t<endT-start){
   N=normalize(vec3(dot(N.xz,dx),N.y+dot(N.xz,dy),dot(N.xz,dz)));
   return start+t;
  }
  if(endT>=limit)break;
  start=endT;
 }
 return farT;
}
float trace(vec3 o,vec3 v,float limit,out vec3 N,out vec2 id,out float h,out float steps){
 float t=massif(o,v,limit,N,id,h,steps);
 float start=0.,endT=min(min(t,limit),64.);
 if(o.y>4.2){
  if(v.y>=0.)return t;
  start=(4.2-o.y)/v.y;
 }
 if(v.y>0.)endT=min(endT,(4.2-o.y)/v.y);
 if(start>=endT)return t;
 vec3 m;vec2 key;float z,k;
 vec3 scale=vec3(1./.45,1.,1./.45);
 float s=segmentTrace(true,(o+start*v)*scale,v*scale,endT-start,m,key,z,k);
 if(s>=endT-start)return t;
 N=normalize(m*scale);id=key+vec2(2000.);h=z;
 return s+start;
}
float shadow(vec3 p,vec3 L){
 vec3 m;vec2 id;float h,steps;
 return trace(p,L,35.,m,id,h,steps)<35.?0.:1.;
}
vec3 rock(vec3 p,vec3 N,vec2 id,float h,vec3 L,vec3 v,float vis){
 bool debris=id.x>1000.;
 if(debris)id-=vec2(2000.);
 vec2 q=debris?p.xz/.45:plane(p),c=site(id);
 float r=hash(id+9.),edge=2.,second=2.;
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
  if(i==0&&j==0)continue;
  vec2 d=site(id+vec2(i,j))-c;
  float f=dot(c+.5*d-q,normalize(d));
  second=min(second,max(edge,f));edge=min(edge,f);
 }
 // Use a face tangent and bitangent even on tipped slabs.
 vec3 T=normalize(abs(N.y)>.97?cross(N,vec3(0,0,1)):cross(N,vec3(0,1,0)));
 vec3 B=cross(N,T);
 vec2 st=vec2(dot(T,p),dot(B,p))+id;
 float pores=fb(st*18.),rough=fb(st*3.3);
 float stain=fb(st*vec2(3.,.47));
 float grain=n(st*53.)-.5;
 float rind=fb(st*vec2(14.,9.)+vec2(rough,pores)*.8);
 float etch=band(.46,.66,rind+.13*grain);
 grain+=.39*(etch-.5);
 float crack=fracture(vec3(q.x,p.y,q.y),id);
 float split=abs(crack)+.057*band(.43,.79,n(st*1.33));
 float joint=N.y>.78?edge:min(split,second*.56);
 float seam=band(.004,.046,joint+.042*(pores-.5));
 float run=fb(st*vec2(9.,.91)+stain*.42);
 float channel=band(.35,.66,run+.13*(rind-.5))*band(.12,.57,h-p.y);
 float flake=fb(st*vec2(8.,4.)+rough);
 vec3 m=normalize(N+vec3(flake-.5,pores-.5,rough-.5)*(.61+.8*(1.-seam))
    +vec3(0,sign(crack)*(1.-band(.01,.053,split))*.41,0));
 float pit=band(.6,.78,fb(st*21.)+.13*grain)*band(.38,.72,rough);
 float scar=band(.45,.73,flake+.21*pores-.13);
 m=normalize(m+T*(scar-.5)*.36+B*(grain*.24-pit*.46));
 vec3 base=mix(vec3(.042,.053,.067),vec3(.108,.092,.083),band(.29,.73,.6*stain+.4*r));
 base*=(.82+.36*etch)*(1.-.46*channel)*(1.-.63*pit)*(.87+.33*scar);
 base*=(.76+.48*(rough-.5)+.35*(pores-.5)+.32*grain)*(.29+.71*seam);
 float lichen=band(.60,.79,pores*.25+.4*stain+.35*fb(q*.47+p.y*.11)+.1*grain)*band(2.,4.,p.y);
 base=mix(base,vec3(.31,.175,.043),lichen*.49);
 float soil=band(7.8,10.,p.y)*band(.28,.61,.5*rough+.5*fb(q*.42));
 float lip=1.-band(.06,.56,h-p.y+.25*(stain-.5));
 float moss=soil*sat(N.y+.08+.46*lip)*band(.21,.61,fb(q*.22+3.)+.25*(stain-.5));
 base*=1.-.26*soil*(1.-lip)*band(.39,.67,stain);
 base=mix(base,vec3(.089,.115,.029)*(.51+pores+.37*grain),moss);
 // Salt crust collects near the upper wash limit, in fractured pockets.
 float wash=p.y+.31*stain+.17*rough+.12*grain;
 float spray=band(.42,.86,wash)*(1.-band(1.1,1.88,wash));
 float crust=band(.56,.76,.38*pores+.41*stain+.21*rough+.26*grain);
 base=mix(base,vec3(.48,.43,.35),spray*crust*.49);
 float kelp=band(.31,.7,run+.12*grain)*(1.-band(.45,1.16,wash));
 base=mix(base,vec3(.062,.054,.016),kelp*.88);
 float wet=1.-band(.68,1.82,p.y+.76*(stain-.5)+.18*grain);
 base*=1.-.59*wet;
 vec3 bounce=vec3(.47,.635,.83)*(.69+.31*m.y);
 float ao=debris?.71:.42+.58*band(0.,2.8,p.y);
 for(int i=1;i<=4;i++){
  float k=float(i)*.36;
  vec3 test=p+N*k+vec3(0,k*.72,0);
  ao*=1.-.21*band(0.,k,bed(plane(test))-test.y);
 }
 vec3 direct=vec3(3.65,2.88,2.07)*vis;
 float impact=breaker(p.xz);
 float up=wave(p.xz)+impact*(.04+.39*rough)+.11*flake;
 float washFoam=(1.-band(-.08,.14,p.y-up))*band(.14,.53,impact+.32*pores);
 vec3 stone=base*(bounce*ao+direct*sat(dot(m,L)))+
 wet*ao*(vec3(.072,.102,.138)*band(-.31,.49,reflect(v,m).y)*(.68+.64*run)
   +vec3(.031,.045,.061)*(1.-sat(dot(-v,m))))*(.72+.56*pores);
 return mix(stone,vec3(.58,.735,.79)*(.54+.44*vis)*(.38+pores),washFoam);
}
vec3 sea(vec3 p,vec3 L,vec3 v,float vis,float t,out vec3 N){
 vec2 q=p.xz,e=vec2(.025,0.);
 float a=dot(q,vec2(.43,.19))-time+1.3*n(.13*q);
 vec2 flow=q+.41*vec2(cos(a),.45*cos(a)+.28*sin(time));
 float footprint=t/(max(.05,abs(v.y))*uResolution.y);
 float farSea=band(.065,.81,footprint);
 vec2 chop=(vec2(fb(flow*3.),fb(flow*3.+9.))-.5)*(1.-.9*farSea);
 N=normalize(vec3((wave(q-e)-wave(q+e))*20.,1.,(wave(q-e.yx)-wave(q+e.yx))*20.)+
 vec3(chop.x,0,chop.y)*.68);
 N=normalize(mix(N,vec3(0,1,0),.56*farSea));
 vec3 ref=reflect(v,N);
 float fres=.046+.81*pow(1.-sat(dot(-v,N)),3.6);
 float d=-shore(q);
 vec3 body=mix(vec3(.006,.048,.069),vec3(.036,.245,.215),band(-.3,.65,p.y)*.64+.35*band(-10.,0.,-d));
 vec3 refl=sky(ref,L);
 vec3 rn;vec2 rid;float rh,count;
 float path=trace(p,ref,46.,rn,rid,rh,count);
 if(path<46.)refl=mix(vec3(.026,.036,.048)+vec3(.16,.124,.09)*sat(dot(rn,L)),refl,max(.26*farSea,band(10.,46.,path)));
 refl=mix(refl,vec3(.40,.54,.61),.38*farSea);
 if(ref.y<0.)refl=mix(refl,body,band(.0,.31,-ref.y));
 vec3 col=mix(body*(.42+.58*vis),refl,fres);
 float surge=1.-band(-.61,3.39,d-.72*sin(a)-.6*p.y+1.4*(fb(flow)-.5));
 vec2 z=flow+chop*.42+.06*vec2(sin(time*2.+q.y),cos(time+q.x));
 float lace=.63*fb(z*1.7)+.37*fb(z*6.);
 float foam=band(.568-.035*farSea,.79+.12*farSea,lace+surge*.39+.136*band(.25,.56,p.y)-.08*band(2.,8.,d));
 float bubbles=mix(fb(z*12.),.5,band(.05,.42,footprint));
 float voids=band(.25,.57,bubbles*.44+lace*.56);
 float contact=band(-.95,1.6,d+.45*chop.x);
 float shelter=0.;
 for(int i=0;i<5;i++){
  vec2 ray=vec2(cos(float(i)*1.256637),sin(float(i)*1.256637));
  float obstruction=max(bed(plane(p)+.29*ray),apron(q+.27*ray))-p.y;
  shelter+=band(.0,.85,obstruction)*.2;
 }
 float hit=breaker(q);
 foam=max(foam,band(.43,.86,hit+.53*lace)*band(.13,.42,hit));
 foam=max(foam,band(.06,.68,shelter)*band(.27,.57,lace));
 float light=(.49+.51*vis)*(.53+.47*contact)*(1.-.67*shelter);
 vec3 froth=vec3(.82,.973,1.04)*light*(.16+.86*lace+.71*bubbles);
 return mix(col,froth*(1.+hit*.46),foam*(.32+.68*voids));
}
// Wind-blown spray on the seaward side of exposed rock. Integrate only
// the last metres of air in front of the first solid/water intersection.
float sprayAir(vec3 p,vec3 v){
 float optical=0.;
 for(int i=0;i<13;i++){
  vec3 a=p-v*(.085+.17*float(i));
  if(a.y>2.9||a.y<-.45)continue;
  vec2 q=a.xz-vec2(.28,.09)*a.y;
  float pulse=breaker(q);
  if(pulse<.07)continue;
  float stop=max(bed(plane(vec3(q.x,.72,q.y))+vec2(.52,.17)),apron(q+vec2(.43,.13)));
  float impact=band(.08,1.06,stop)*pulse;
  vec2 s=vec2(q.x-.62*q.y,a.y-impact*1.8);
  float filaments=fb(s*vec2(8.,3.)+1.36*fb(s*3.))+.17*(n(s*26.)-.5);
  float height=max(.002,impact*(1.09+1.82*filaments));
  optical+=impact*(1.-band(height*.32,height+.18,a.y))*band(.09,.65,filaments);
 }
 return 1.-exp(-.39*optical);
}
vec3 sampleCoast(vec2 coord){
 time=6.2831853*fract(uTime/3.);
 vec3 o=vec3(-19,6.2,-14),target=vec3(-4,6.2,13);
 if(uView==1||uCamMode==1){o=vec3(-9,3.2,3);target=vec3(-2,1.7,10);}
 if(uView==2){o=vec3(-12,7,39);target=vec3(-6,4,14);}
 if(distance(uEye,uTarget)>.001){o=uEye;target=uTarget;}
 vec3 f=normalize(target-o),rt=normalize(cross(abs(f.y)>.999?vec3(0,0,1):vec3(0,1,0),f)),up=cross(f,rt);
 o+=rt*uSlide;
 vec2 uv=(2.*coord-uResolution)/uResolution.y;
 vec3 v=normalize(f+.49*(uv.x*rt+uv.y*up));
 vec3 L=normalize(uLightMode==2?vec3(-1,.16,.43):uLightMode==3||uLight==2?vec3(.37,.23,1):uLight==1||uLightMode==1?vec3(-.4,.92,-.3):vec3(-.94,.56,-.12));
 float tw=ocean(o,v),h,steps;vec3 N;vec2 id;
 float tr=trace(o,v,tw,N,id,h,steps);
 float t=min(tr,tw);
 vec3 col=sky(v,L);
 if(t<farT){
  vec3 p=o+v*t;
  bool land=tr<tw;
  float bias=.0;
  if(land){
   bool debris=id.x>1000.;
   vec2 uvRock=debris?p.xz/.45:plane(p);
   bias=.084+1.3*spall(vec3(uvRock.x,p.y,uvRock.y),debris?id-vec2(2000.):id);
  }
  float vis=shadow(land?p+N*bias:p,L);
  if(land)col=rock(p,N,id,h,L,v,vis);
  else col=sea(p,L,v,vis,t,N);
  if(p.y<3.6&&t<68.)col=mix(col,vec3(.79,.91,.96),sprayAir(p,v)*(1.-band(43.,68.,t)));
  float mist=1.-exp(-.00138*t-.000056*t*t-.0014*t*exp(-.31*max(0.,p.y)));
  col=mix(col,vec3(.64,.74,.80),max(mist,band(110.,165.,t)));
  if(uDebug==1)col=.5+.5*N;
  if(uDebug==2)col=vec3(steps/200.,land?0.:sat((p.y-bed(p.xz))/2.),t/farT);
 }else if(v.y<0.)col=mix(vec3(.64,.74,.80),sky(v,L),1.-band(.0,.032,-v.y));
 if(uDebug==0)col=aces(col*1.12);
 if(uLightMode==1||uLight==3)col=vec3(dot(col,vec3(.2126,.7152,.0722)));
 return pow(max(col,0.),vec3(1./2.2));
}
void main(){
 vec3 sum=vec3(0);
 for(int i=0;i<2;i++){
  sum+=sampleCoast(gl_FragCoord.xy+(float(i)-.5)*vec2(.49,.46));
 }
 fragColor=vec4(.5*sum,1);
}
