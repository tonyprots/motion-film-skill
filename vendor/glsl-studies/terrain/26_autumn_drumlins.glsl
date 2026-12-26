#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-26-autumn-drumlins
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Autumn hardwood stands mantle streamlined glacial till drumlins in golden October light.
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
vec2 hash2(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.xx + a.yz) * a.zy);
}
float n(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
const mat2 R = mat2(.8, .6, -.6, .8);
float fb(vec2 p) {
  return .52 * n(p) + .26 * n(R * p * 2.03 + 17.1) + .14 * n(p * 4.19 - 8.3) +
         .08 * n(R * p * 8.37 + 3.1);
}
float fb3(vec2 p) {
  return .58 * n(p) + .28 * n(R * p * 2.05 + 11.2) + .14 * n(p * 4.13 - 4.7);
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
float phase;
float hill(vec2 q,vec2 center,float w,float l,float h){
 vec2 d=q-center;
 d.x-=(.13+.18*(hash(center)-.5))*d.y;
 d.x+=.082*w*sin(d.y*.023+center.x*.42);
 d.y/=l;
 d.x/=w*clamp(1.-.42*d.y,.55,1.2);
 d.y*=d.y<0.?1.28+.34*hash(center+3.):.69+.26*hash(center+4.);
 return h*sq(max(0.,1.-dot(d,d)));
}
float ground(vec2 p){
 vec2 q=p+vec2(14.*n(p*.009),9.*n(p*.012+7.));
 q.x+=.75*q.y;
 float h=hill(q,vec2(104,110),88.,318.,43.)
 +hill(q,vec2(-127,60),102.,280.,49.)
 +hill(q,vec2(310,212),87.,296.,41.)
 +hill(q,vec2(-255,-115),115.,290.,38.)
 +hill(q,vec2(52,-191),94.,190.,41.)
 +hill(q,vec2(-50,386),88.,205.,36.)
 +hill(q,vec2(554,403),107.,411.,49.)+hill(q,vec2(87,560),129.,355.,48.)
 +hill(q,vec2(314,720),94.,271.,44.);
 // Lateral drainage on the flank, a residual spur and a shallow flooded saddle.
 float run=q.y-107.+7.*sin(.056*q.x)+3.*n(p*.082);
 h-=4.6*exp(-sq(run/15.)-sq((q.x-53.)/38.));
 h+=hill(q,vec2(60,42),46.,116.,8.);
 h-=4.1*exp(-sq((q.x-2.)/26.)-sq((q.y+93.)/24.));
 float far=band(280.,800.,length(p));
 return h+7.*n(p*.006)+2.*n(p*.024)+.85*n(p*.085)+.32*n(R*p*.31)
 -3.55*exp(-sq((q.x-33.)/47.)-sq((q.y+34.)/40.))
 -4.1*exp(-sq((q.x+86.)/44.)-sq((q.y+94.)/38.))
 -8.6*exp(-sq((q.x+32.+17.*sin(.047*q.y)+15.*n(p*.037))/76.)-sq((q.y-18.)/137.))
 +far*(9.+96.*fb3(p*.002)+68.*band(780.,1450.,length(p))*fb3(p*.0014+8.));
}
float stand(vec2 p,float h){
 return band(.415,.585,fb3(p*.010+13.)+.12*n(p*.047)-.22*band(9.,36.,h)*(1.-band(330.,580.,length(p))))*band(1.,5.,h);
}
float tuft(vec3 p){
 vec2 q=p.xz+floor(p.y)*vec2(13.,47.);
 return mix(n(q),n(q+vec2(13.,47.)),smoothstep(0.,1.,fract(p.y)));
}
float scene(vec3 a,out vec3 wood){
 vec2 p=a.xz;
 float h=ground(p);
 float sod=h;
 float wet=1.-band(1.,4.,abs(h));
 sod+=wet*(1.68*(n(p*.134)-.5)+.67*(n(p*.31)-.5)+.23*(n(R*p*.88)-.5));
 if(abs(a.y-h)<2.){
  float reed=band(-.85,.15,sod)*(1.-band(.28,1.9,sod))*band(.31,.79,fb3(p*.16)+.23*(n(p*.72)-.5));
  sod+=(.12+.44*band(.45,.75,n(p*.26))*stand(p,h))*(.46*n(R*p*1.8)+.54*n(p*5.2));
  vec2 stalk=p-vec2(.22+.063*sin(phase-dot(p,vec2(.35,.13))),.096)*max(a.y-sod,0.);
  sod+=reed*(.15+.67*n(R*stalk*3.7)+.54*n(stalk*9.));
 }
 float d=a.y-max(0.,sod);
 wood=vec3(0);
 if(d>23.)return d-18.;
 vec2 z=R*p/6.8,cell=floor(z+.5);
 float closest=100.;
 vec2 wind=vec2(0.);float spread=1.;
 for(int k=0;k<9;k++){
  vec2 id=cell+vec2(k%3,k/3)-1.;
  vec2 root=transpose(R)*(id+.84*(hash2(id+31.)-.5))*6.8;
  float seed=hash(id+7.);
  if(dot(root-p,root-p)>62.)continue;
  float base=ground(root);
  if(base<1.)continue;
  float age=stand(root,base);
  if(age<.145)continue;
  float grove=n(root*.023+2.);
  float gap=band(.53,.82,fb3(root*.044-8.)+.13*(seed-.5));
  float exposure=band(6.,38.,base)*band(.22,.68,n(root*.031));
  if(hash(id+12.)<.018+.52*gap+.13*band(.42,.73,grove))continue;
  float size=(.48+.55*seed)*sqrt(age)*(.96+.12*grove)*(1.-.37*gap-.2*exposure);
  float lift=(7.2+3.6*grove+1.8*hash(id-41.))*size*mix(.55,1.,band(.18,.65,size));
  vec3 delta=a-vec3(root.x,base+lift,root.y);
  float gust=phase-dot(root,vec2(.094,.033));
  vec2 sway=vec2(.068,.029)*(sin(gust)+.31*sin(2.*gust+seed*5.))*band(-lift,-.1,delta.y)*size;
  delta.xz-=sway;
  delta.xz-=max(0.,delta.y+4.)*(hash2(id-13.)-.5)*.24;
  float split=hash(id+1.);
  delta.x*=.88+.31*split;
  delta.z*=1.16-.26*split;
  float crown=length(delta*vec3(1,.68+.49*hash(id),1))-(3.74+.87*split)*size;
  vec2 axis=normalize(hash2(id+14.)-.499);
  vec3 fork=vec3(axis.x,.65+1.28*split,axis.y);
  crown=min(crown,length(delta-fork*2.36*size)-(3.28-1.92*gap-.65*split)*size);
  crown=min(crown,length(delta+vec3(axis.x,-.21,axis.y)*3.1*size)-(2.26+1.48*grove)*size);
  crown=min(crown,length(delta-vec3(2.9*size*(split-.3),-2.6*size,1.9*size))-3.17*size);
  float rise=max(0.,a.y-base);
  vec2 bend=axis*.072*rise;
  float trunk=max(length(p-root-bend)-(.16+.19*exp(-rise*1.6)+.099*sat(-delta.y/lift))*size,delta.y);
  vec3 stem=a-vec3(root.x,base+lift*.29,root.y);
  vec3 limb=vec3(-axis.x,1.86,-axis.y)*size*3.1;
  stem.xz-=axis*.072*lift*.29;
  trunk=min(trunk,length(stem-limb*sat(dot(stem,limb)/dot(limb,limb)))-.145*size);
  float dist=min(crown,trunk);
  if(dist<closest){
   closest=dist;wind=sway;spread=min(1.,1.65*size);
   wood=vec3(root,dist==crown?1.:-1.);
  }
 }
 if(wood.z>0.&&closest<3.){
  a.xz-=wind;
  vec3 b=vec3(R*(p-wind),a.y);
  float spray=.62*tuft(b*.75)+.38*tuft(a*1.28);
  closest+=spread*smoothstep(-.1,1.,closest+2.)*(2.55*(spray-.5)+1.38*(tuft(b*2.65)-.5)+.59*(tuft(a*5.3)-.5));
 }
 if(closest>d){wood.z=0.;return d;}
 return closest;
}
float D(vec3 a){vec3 wood;return scene(a,wood);}
vec3 sky(vec3 v){
 float y=max(0.,v.y);
 vec2 q=v.xz/(y+.073);
 float u=phase/6.2831853;
 vec2 base=q*vec2(.86,1.06)+16.;
 vec2 drift=vec2(.19,.038);
 float cloud=mix(fb(base-u*drift),fb(base+(1.-u)*drift),band(0.,1.,u));
 float glow=sat(.76-.65*v.x);
 vec3 air=mix(vec3(1.65,1.13,.665),vec3(.083,.215,.435),band(-.037,.156,y));
 float edge=band(.4,.69,cloud);
 return mix(air,mix(vec3(1.93,1.46,1.05),vec3(.39,.428,.535),edge),band(.42,.59,cloud)*band(0.,.076,y))+.27*glow;
}
vec3 render(vec2 pixel){
 phase=6.2831853*fract(uTime/3.);
 vec3 eye=vec3(-128,125,-266),aim=vec3(11,27,56);
 if(uCamMode==1||uView==1){eye=vec3(-60,41,-73);aim=vec3(24,11,12);}
 if(uView==2){eye=vec3(164,115,295);aim=vec3(-8,12,25);}
 if(length(uEye-uTarget)>.001){eye=uEye;aim=uTarget;}
 vec3 f=normalize(aim-eye),r=normalize(cross(abs(f.y)>.999?vec3(0,0,1):vec3(0,1,0),f)),up=cross(f,r);
 eye+=uSlide*r;
 vec2 uv=(2.*pixel-uResolution)/uResolution.y;
 vec3 v=normalize(f+(uCamMode==1?.32:.42)*(uv.x*r+uv.y*up));
 vec3 sun=normalize(uLight==1?vec3(.32,.94,-.34):uLight==2||uLightMode==2?vec3(.82,.18,.42):uLightMode==3?vec3(.13,.24,1.):vec3(-.85,.32,.59));
 float t=0.,lo=0.;
 int steps=0;
 bool hit=false;
 for(int i=0;i<400;i++){
  steps=i;
  vec3 a=eye+t*v;
  if(t>2400.||(a.y>192.&&v.y>=0.))break;
  float d=D(a);
  if(d<0.){hit=true;break;}
  lo=t;
  t+=max((uReference?.45:1.)*max(.095,t*.001),max(.42*d,.6*(d-15.)));
 }
 vec3 col=sky(v);
 if(hit){
  for(int j=0;j<7;j++){
   float m=(lo+t)*.5;
   vec3 a=eye+m*v;
   if(D(a)>0.)lo=m;else t=m;
  }
  vec3 p=eye+t*v;
  vec2 q=p.xz;
  vec3 wood; scene(p,wood); float y=p.y;
  float px=.84*t/uResolution.y;
  vec2 e=vec2(max(.17,px*.87),0); vec3 X=e.xyy,Y=X.yxy,Z=X.yyx;
  vec3 N=normalize(vec3(0,1.e-6,0)+vec3(D(p+X)-D(p-X),D(p+Y)-D(p-Y),D(p+Z)-D(p-Z)));
  float sh=1.,s=.56;
  for(int i=0;i<37;i++){
   vec3 b=p+sun*s;
   float d=D(b);
   sh=min(sh,band(-.17,.12+.065*s,d));
   if(sh<.01)break;
   s+=max(.23+.086*s,d*.45);
  }
  float a=fb3(q*.022+2.)+.11*(n(q*.45)-.5);
  vec2 flow=vec2(q.x+.66*q.y,q.y)+6.*vec2(n(q*.05),n(q*.039+4.));
  float swath=fb3(flow*vec2(.026,.087));
  a+=.31*(1.-N.y)-.21*N.x+.43*(swath-.54)-.15*band(.5,.84,n(q*.019));
  vec3 field=mix(vec3(.058,.092,.028),vec3(.30,.213,.074),band(.26,.78,a)*band(.05,6.,y));
  field*=.87+.23*fb3(q*.41);
  float marsh=(1.-band(.18,2.,y))*band(.23,.72,fb3(q*.16));
  field=mix(field,vec3(.143,.108,.037)*(.52+.91*n(q*3.6)),marsh);
  field*=.76+.48*n(q*3.7);
  if(wood.z==0.&&y>.02){
   float contact=sat(D(p+vec3(0,1.65,0))/1.65);
   field*=.33+.67*contact;
   field=mix(field,vec3(.117,.062,.021)*(.45+.75*n(q*2.)),.52*stand(q,y));
  }
  vec2 site=wood.xy;
  float maturity=n(site*.035+16.);
  float flush=tuft(p*.43)*.19+.14*n(site*.22);
  vec3 leaf=mix(vec3(.194,.047,.017),vec3(.47,.245,.043),band(.34,.66,fb3(site*.018+6.)+.39*(maturity-.5)+.29*(hash(site)-.5)+.11*(n(q*.76)-.5)+flush-.14));
  leaf=mix(leaf,vec3(.039,.079,.038),band(.52,.71,fb3(site*.027+9.)));
  leaf*=.74+.36*maturity;
  float canopy=abs(wood.z); if(wood.z<0.)leaf=mix(vec3(.083,.051,.031),vec3(.28,.22,.16),n(site*.17)*n(q*6.));
  vec3 albedo=mix(field,leaf,canopy)*(.8+.4*n(q*.92));
  if(wood.z>0.){
   vec3 bulk=normalize(vec3(q.x-wood.x,p.y-ground(wood.xy)-7.,q.y-wood.y));
   N=normalize(N+bulk*(.65+.91*band(.13,.8,px))+vec3(0,.23,0));
   albedo*=(.72+.57*tuft(p*3.2))*(.74+.39*band(-.55,.65,bulk.y));
  }
  if(wood.z>0.){
   float blur=band(.09,.85,px);
   sh=mix(sh,.48,.22+.33*blur);
   albedo*=mix(1.,.78,blur);
  }
  if(wood.z>0.)albedo*=.82+.38*tuft(p*5.8);
  float light=max(dot(N,sun)+.13*canopy,0.);
  col=albedo*(vec3(.317,.406,.558)*(.66+.34*N.y)+vec3(2.95,2.16,1.27)*sh*light);
  if(y<.01&&canopy==0.){
   // Capillary wave packets cross the flooded swale.
   q+=1.65*vec2(n(q*.27),n(R*q*.32+5.));
   float fetch=band(.18,.79,fb3(q*.096));
   float w1=dot(q,vec2(.85,2.35))-2.*phase+4.*n(q*.117);
   float w2=dot(q,vec2(-1.85,3.6))-3.*phase+3.*n(q*.24);
   float w3=dot(q,vec2(.62,6.12))-4.*phase+6.*n(q*.29);
   vec2 slope=.012*vec2(.42,1.)*cos(w1)+.010*vec2(-.55,1.)*cos(w2)+.007*vec2(.1,1.)*cos(w3);
   slope=(.55+1.58*fetch)*slope+.012*vec2(cos(dot(q,vec2(4.,3.))-4.*phase),cos(dot(q,vec2(.3,4.7))-3.*phase));
   q=p.xz;
   vec3 rv=reflect(v,normalize(vec3(slope.x,1.,slope.y)));
   vec3 refl=sky(rv);
   float u=.15; float margin=100.;
   for(int i=0;i<92;i++){
    vec3 a=p+rv*u;
    if(a.y>66.)break;
    vec3 id;
    float gap=scene(a,id);
    if(u>8.)margin=min(margin,gap/u);
    if(gap<.02){
     vec3 c=mix(vec3(.16,.045,.017),vec3(.48,.27,.06),band(.34,.66,fb3(a.xz*.025+6.)));
     if(id.z==0.)c=vec3(.24,.21,.105);
     refl=c*(.44+.46*n(a.xz*.38))+.034;
     break;
    }
    u+=max(.42,.63*gap);
   }
   if(margin>0.&&u>8.)refl=mix(refl,vec3(.24,.19,.13),.62*(1.-band(0.,.014,margin)));
   float depth= -ground(q);
   refl=mix(refl,vec3(.168,.211,.245),.23*band(.085,.42,px));
   col=mix(mix(vec3(.067,.062,.024),vec3(.01,.037,.047),band(0.,.85,depth)),refl,.117+.84*pow(1.-sat(rv.y),4.));
  }
  float valley=exp(-max(y,0.)*.046)*band(275.,610.,t)*(.28+.66*fb(q*.009));
  vec3 air=mix(vec3(.352,.425,.587),vec3(.93,.798,.645),band(860.,1900.,t));
  col=mix(col,air,1.-exp(-pow(t/1070.,2.32)-valley));
  if(uDebug==1)col=N*.5+.5;
  if(uDebug==2)col=vec3(float(steps)/400.,canopy,t/2400.);
 }else if(uDebug==2)col=vec3(0);
 if(uDebug==0)col=aces(col*1.15);
 col=pow(max(col,0.),vec3(1./2.2));
 if(uLightMode==1)col=vec3(dot(col,vec3(.2126,.7152,.0722)));
 return col;
}
void main(){
 vec3 sum=vec3(0.);
 for(int i=0;i<2;i++){
  sum+=render(gl_FragCoord.xy+vec2(.238,.217)*(i==0?1.:-1.));
 }
 fragColor=vec4(sum*.5,1.);
}
