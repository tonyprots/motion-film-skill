#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-28-corniced-ridge
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// High-alpine corniced divide: wind-sculpted overhanging snow lip with backlit glacial-blue SSS,
// sastrugi wind ripples, fractured lee wind-slab runnels, exposed granite ribs, and spindrift veil.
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
  return .52 * n(p) + .26 * n(R * p * 2.03 + 17.1) + .14 * n(p * 4.19 - 8.3) +
         .08 * n(R * p * 8.37 + 3.1);
}
float fb3(vec2 p) {
  return .58 * n(p) + .28 * n(R * p * 2.05 + 11.2) + .14 * n(p * 4.13 - 4.7);
}
float ridge(vec2 p) { return 1. - abs(2. * fb(p) - 1.); }

uniform float uTime;
uniform int uCamMode,uLightMode;
const float FAR=1550.;
float bell(float a){return exp(-a*a);}
float spine(float z){return 4.8*sin(.117*z)+1.7*sin(.26*z+1.)+4.7*bell((z+12.)/5.)-1.6*bell((z+2.)/3.);}
float crest(float z){return 78.+.19*z+4.7*bell((z-9.)/11.)-.45*bell((z+3.)/4.)-max(0.,abs(z)-14.)*.73+1.05*n(vec2(.15*z,7.))+2.2*bell((z+10.)/4.)+.32*n(vec2(.44*z,3.));}
float span(float z){return 2.55+2.3*bell((z+10.)/4.)+3.1*n(vec2(.147*z,8.))+.43*n(vec2(.64*z,4.))+1.35*bell((z-6.)/2.5)-1.15*bell((z-1.6)/2.);}
float highland(vec2 q){
 float x=q.x-spine(q.y);
 float gouge=band(1.7,6.,x)*n(q*.136+2.);
 x+=gouge*(1.9*fb(q*vec2(.43,.65))+.65*ridge(R*q*1.12));
 float wall=band(1.,9.,x);
 vec2 b=vec2(x,q.y-.22*x+1.3*sin(x*.27));
 float ribs=3.2*abs(2.*n(b*vec2(.061,.18))-1.)+1.35*ridge(b*vec2(.24,.39))+.42*ridge(b*.96);
 float gully=n(vec2(.13*x,b.y*.61));
 float pile=.78*n(b*vec2(.36,.14))+.4*sq(gully)+.3*n(b*vec2(.23,1.32));
 float outcrop=band(.31,.69,n(q*.095));
 float chute=b.y+.68*n(q*.47);
 float flute=abs(n(vec2(chute*.97,.25*x))- .45);
 float fin=band(.32,.71,n(vec2(chute*.32,x*.076)));
 return wall*(.48*flute+fin*(1.15*ridge(b*vec2(.23,.78))+.49*ridge(b*1.4)+.14*ridge(q*4.)))+crest(q.y)-(.34*x+.71*sqrt(x*x+1.7))+wall*mix(pile-.56,ribs-1.65,outcrop)
       +.52*n(q*.36)+.12*ridge(q*vec2(.34,1.12))+.17*fb(R*q*1.6);
}
float join(float a,float b,float k){float h=max(0.,k-abs(a-b));return min(a,b)-.25*h*h/k;}
float clearance(vec3 p){
 float d=p.x-spine(p.z),h=p.y-crest(p.z);
 float g=p.y-highland(p.xz);
 if(d>3.){
  vec2 block=vec2(p.z+.27*p.x,p.y+.45*p.x+.26*p.z);
  float joint=abs(n(block*vec2(1.36,1.73))-.48);
  float crags=band(.33,.64,n(p.xz*.31+12.));
  g+=band(3.,9.,d)*(.14*joint+.049*ridge(block*2.7))*(.21+.79*crags);
 }
 if(d>9.||d< -10.)return g;

 // Narrow outer edge tapers into an undercut slab.
 float w=span(p.z),r=d/w;
 // Drifts run across the crest. Harder sastrugi persist windward.
 float flow=.24*sin(.72*p.z)+.23*n(p.xz*.86);
 vec2 wind=vec2(.96*p.x+.16*p.z,1.7*p.z+.24*p.x+flow*2.);
 float scour=band(.23,.72,n(p.xz*.41+7.))*(1.-band(.08,.98,r));
 float sail=band(.36,.77,n(wind*vec2(.53,.61)));
 float ripples=(.14+.86*scour)*(.15*sail+.056*sq(n(wind*1.36)));
 ripples+=.048*sq(n(p.xz*vec2(1.6,2.5)+flow*1.5));
 vec2 grit=R*p.xz;
 ripples+=.022*sq(n(grit*vec2(4.,5.)+flow))*(.23+scour);
 ripples+=.0085*ridge(grit*6.)*band(.23,.67,n(wind*.52));
 float cut=band(.4,.6,n(vec2(.7*p.z+.12*p.x,12.)));
 // Tension crack opens into the nearby break at the free edge.
 float crack=p.z+8.3+.34*p.x+.31*n(p.xz*1.63)+.039*fb(p.xz*4.);
 float rift=.235*bell(crack/(.086+.11*n(p.xz*1.6)))*band(.24,.49,r);
 float roof=rift+.21*cut*sq(max(0.,r))-.12*fb(wind*vec2(.5,.84))-.009*ridge(R*p.xz*4.)*scour-ripples-.095*n(vec2(p.x*.52,p.z*.82))-.065*n(p.xz*.93)+h-.63+.25*sq(r-.19)+.068*sq(min(d,0.));
 float base=-h-2.62+1.8*r+.42*n(vec2(.6*p.z,d*.7));
 float fracture=bell((p.z+8.6+.12*p.x)/.78)+.55*bell((p.z-.56)/.39);
 w-=.37*bell(crack/.21)+fracture*(.93+.22*n(p.zy*3.));
 float shear=band(.34,.69,n(vec2(.86*p.z,5.)));
 w-=.86*cut+.54*bell((p.z+4.2)/.5)+shear*.46*band(-.55,.35,-h);
 vec2 bedding=vec2(p.z*2.1+.56*p.x,6.2*(p.y-.48*crest(p.z))+.76*n(p.xz));
 w+=.042*(ridge(bedding)-.5);
 float cap=-join(-roof,join(w-d+.065*(fb(p.zy*vec2(2.,4.))-.5),-base,.65),.39);
 return join(g,cap,1.1);
}
float rangeH(vec2 q){
 float r=length(q);
 float saddle=bell((q.x-80.+.19*q.y)/155.);
 float a=fb(q*.0036)+.052*ridge(q*.061)*band(.27,.7,n(q*.013))-.23*band(20.,310.,q.x)-.28*saddle;
 float spur=max(0.,1.-abs(q.x-380.+.03*q.y+57.*fb(q*.009))*.006-abs(q.y-715.)*.0034);
 a+=.14*spur+.13*ridge(q*.013)*spur-.24*bell((q.x+132.)/215.);
 return -142.+band(125.,470.,r)*(5.+245.*a+(1.-.65*saddle)*(39.*ridge(q*.009)+16.*ridge(q*.033))+32.*bell((q.x+382.)/120.));
}
float field(vec3 p){
 float r=length(p.xz);
 if(r<90.)return clearance(p);
 if(r<200.)return min(clearance(p)+.038*sq(max(0.,r-116.)),p.y-rangeH(p.xz));
 return p.y-rangeH(p.xz);
}
vec3 sky(vec3 v){
 return mix(vec3(1.1,1.14,1.17),vec3(.013,.065,.154),band(-.22,.255,v.y));
}
float drift(vec3 o,vec3 v,float t){
 float a=6.2831853*fract(uTime/3.);
 float sum=0.;
 float dt=min(.54,t/96.);
 for(int i=0;i<96;i++){
  vec3 p=o+v*(float(i)+.5)*dt;
  float x=p.x-spine(p.z)-.48*span(p.z);
  if(x<0.||x>19.)continue;
  float z=p.z-.084*x;
  float release=mix(crest(z),.5*(crest(z-.8)+crest(z+.8)),band(0.,8.,x)*.7);
  float y=p.y-release-.91-.28*x+.011*x*x;
  float plume=(.39+.61*band(.25,.8,n(vec2(.43*z,2.1))))*band(0.,2.6,x)*(.01+.99*band(-1.,5.,p.z))*(1.-band(5.,19.,x))*band(.16,.71,n(vec2(.29*p.z,2.6)));
  float phi=.36*p.x-a;
  // Groups of grains lift off together, thinning between gusts.
  float gust=.21+1.54*band(-.78,.88,cos(phi+.18*z+.65*n(vec2(z*.5,1.))));
  vec2 eddy=vec2(cos(phi),sin(phi));
  vec2 q=vec2(z*.87,p.y*1.45-.22*p.x)+eddy*1.45;
  q+=.66*vec2(cos(2.*phi+.4*z),sin(2.*phi+.4*z));
  float curl=fb3(q+.23*fb(q*2.4));
  // Snow moves 17.45 m per cycle, folding around the same wind axis.
  float w=fb3(q*1.71+vec2(1.,3.)*curl+eddy.yx*1.3);
  w+=.14*sin(2.*phi+5.*curl+.65*z)+.08*sin(4.*phi+4.*w+z);
  sum+=gust*plume*bell((y+.95-1.9*curl)/(.32+.062*x))*band(.24,.76,w+.38*(curl-.5));
 }
 return 1.-exp(-sum*.192*dt);
}
vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  return clamp(m2 * (a / b), 0., 1.);
}
void main(){
 vec3 o=vec3(5.4,84.8,-18.),target=vec3(4.5,81.,1.);
 if(uView==1||uCamMode==1){o=vec3(5.5,81.7,-13.);target=vec3(2.,79.,-9.);}
 if(uView==2){o=vec3(-23.,99.,38.);target=vec3(0.,79.,0.);}
 if(length(uEye-uTarget)>.001){o=uEye;target=uTarget;}
 vec3 f=normalize(target-o),right=normalize(cross(abs(f.y)>.999?vec3(0,0,1):vec3(0,1,0),f)),up=cross(f,right);
 o+=right*uSlide;
 vec2 uv=(2.*gl_FragCoord.xy-uResolution)/uResolution.y;
 vec3 v=normalize(f+.445*(uv.x*right+uv.y*up));
 vec3 L=normalize(uLight==1?vec3(.32,.94,-.34):uLight==2||uLightMode==2?vec3(.82,.17,.42):uLightMode==3?vec3(-.4,.54,1.):vec3(-.92,.32,.31));
 float t=0.,lo=0.;int steps=0;bool hit=false;
 int budget=uReference?2200:1500;
 for(int i=0;i<budget;i++){
  vec3 p=o+t*v;
  if(t>FAR||(p.y>290.&&v.y>=0.))break;
  float g=field(p);
  if(g<=0.){hit=true;break;}
  lo=t;steps=i;
  t+=max(.00048+t*.00032,min(g*(t<120.?.23:.16),t<120.?5.:23.))*(uReference?.55:1.);
 }
 vec3 c=sky(v);
 if(hit){
  for(int i=0;i<7;i++){float m=.5*(lo+t);if(field(o+m*v)>0.)lo=m;else t=m;}
  vec3 p=o+t*v;
  float px=t*.89/uResolution.y;
  vec2 e=vec2(max(.009,px*1.32),0.);
  vec3 N=normalize(vec3(field(p+e.xyy)-field(p-e.xyy),field(p+e.yxy)-field(p-e.yxy),field(p+e.yyx)-field(p-e.yyx)));
  // Granular wind crust and split rock, projected into the tangent plane.
  vec2 grain=vec2(p.x+.3*p.y,p.z-.74*p.y);
  float detail=(1.-band(.012,.075,px));
  float trap=bell((p.x-spine(p.z)-8.)*.14)*band(.33,.68,n(p.xz*vec2(.19,.38)));
  float retention=fb(p.xz*.43+vec2(.2,-.37)*p.y);
  float snow=band(.34,.72,N.y+.17*trap+.47*(retention-.45)+.14*(fb(p.xz)-.5));
  snow=mix(snow,1.,band(-5.,-2.,p.y-crest(p.z))*(1.-band(75.,100.,length(p.xz))));
  vec2 uvIce=R*(p.xz+vec2(.31,-.85)*p.y);
  vec3 grains=vec3(n(uvIce*41.),n(R*uvIce*34.+7.),n(p.xy*33.+p.z))-.5;
  grains-=N*dot(grains,N);
  float frost=band(.18,.7,fb(p.xz*2.1+.36*p.y));
  N=normalize(N+grains*mix(.32,.058+.079*frost,snow)*detail*(1.-band(.008,.037,px)));
  float crust=detail*(fb(uvIce*14.)-.5)*(.27+.73*frost);
  float vis=1.,s=.034+.74*px;
  for(int i=0;i<42;i++){
   float g=field(p+N*(.026+.34*px)+L*s);
   vis=min(vis,sat(.5+g/(.04+s*.104+.28*px)));
   if(vis<.01||s>95.)break;
   s+=max(.025+.119*s,.36*g);
  }
  float cavity=1.;
  if(t<100.){
   for(int j=1;j<=4;j++){
    float radius=float(j*j)*.19;
    float room=field(p+radius*normalize(N+vec3(.0,.63,.0)));
    cavity-=.17*sat(1.-room/radius);
   }
  }
  vec3 albedo=mix(vec3(.295,.264,.244)*(.58+.84*mix(.5,fb(grain*3.),detail)),vec3(.91,.976,1.),snow);
  c=albedo*(vec3(.12,.225,.39)*(.74+.37*N.y+.18*N.z)+vec3(3.62,2.46,1.48)*vis*max(0.,dot(N,L)));
  c*=cavity*(1.+.19*crust);
  c+=vec3(.016,.076,.108)*snow*band(.6,1.,1.-N.y)*bell((p.y-crest(p.z))*.52)*bell(t*.02);
  c=mix(c,mix(vec3(.286,.448,.702),vec3(.49,.65,.824),band(410.,1430.,t)),1.-exp(-t*.0023));
  if(uDebug==1)c=.5+.5*N;
  if(uDebug==2)c=vec3(float(steps)/float(budget),0.,t/FAR);
 }else if(uDebug==2)c=steps==budget-1?vec3(1,0,1):vec3(0);
 if(uDebug==0)c=aces(mix(c,vec3(2.12,2.05,1.93),drift(o,v,hit?t:FAR)));
 if(uLightMode==1)c=vec3(dot(c,vec3(.2126,.7152,.0722)));
 fragColor=vec4(pow(max(c,0.),vec3(1./2.2)),1.);
}
