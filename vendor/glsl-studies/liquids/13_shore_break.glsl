#version 300 es
// Hash adapted from David Hoskins, Hash without Sine. See THIRD_PARTY_NOTICES.md.
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-liquids-lib-13-shore-break
// An oblique water-level view of a plunging shore breaker and its entrained air tube.
// uResolution: framebuffer dimensions in pixels. Optional uTime: seconds (default 0).
precision highp float;
precision highp int;
uniform int uCamMode,uLightMode;
// ACES fit by Krzysztof Narkowicz, see THIRD_PARTY_NOTICES.md.
uniform vec2 uResolution;
uniform float uTime;
out vec4 fragColor;
const float PI=3.14159265;
vec2 frame() {
    return (2.*gl_FragCoord.xy-uResolution)/min(uResolution.x,uResolution.y);
}

float hash(vec2 p) {
    vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
    q+=dot(q,q.yzx+33.33);
    return fract((q.x+q.y)*q.z);
}
float noise2(vec2 p) {
    vec2 i=floor(p),f=fract(p);
    f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
               mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
float terrain(vec2 p) {
    mat2 m=mat2(1.62,1.19,-1.19,1.62);
    return .54*noise2(p)+.27*noise2(m*p+7.1)+.13*noise2(m*m*p+19.)+
           .06*noise2(m*m*m*p-8.3);
}

float smoothUnion(float a,float b,float k) {
    float h=max(k-abs(a-b),0.)/k;
    return min(a,b)-.25*k*h*h;
}
// Phase measured in radians. The view follows the moving wave.
float a;
float sq(float x){return x*x;}
float sat(float x){return clamp(x,0.,1.);}
float gauss(float x){return exp(-x*x);}
float axis(float z){
 return -.088*z-.84*smoothstep(1.8,4.1,z)+.064*sin(2.1*z-a)+.018*sin(6.7*z-2.*a);
}
float height(float z){
 return .47-1.68*smoothstep(4.4,7.6,z)-.22*(1.-smoothstep(-3.4,-1.,z))+.09*sin(a-1.1*z-.8)+.036*sin(4.1*z-a)+.012*sin(11.*z-2.*a);
}
float tip(float z){
 float fold=smoothstep(-2.95,.25,z+.31*sin(a-.5));
 return -3.89*smoothstep(1.5,5.,z)+mix(-1.24,1.74+.67*sin(a-1.32*z+.1),fold)+.043*sin(14.*z-3.*a)+.027*sin(31.*z-4.*a);
}
float field(vec3 p){
 float z=p.z,x=p.x-axis(z),y=p.y-height(z),b=tip(z);
 // The trough flares outward at the base and the falling sheet carries forward.
 x-=min(y,0.)*min(y,0.)*mix(1.14,.54,smoothstep(-.35,.35,x));
 float r=length(vec2(x,max(y,0.)*.95));
 float h=atan(x,max(.00001,y));
 if(y<0.)h=mix(-1.5708,1.5708-y*1.56,smoothstep(-.28,.28,x));
 float lip=smoothstep(-.9,1.25,h);
 float ripple=.009*sin(23.*z+5.*h-3.*a)+.005*sin(53.*z+8.*h-4.*a);
 float inside=.59+.054*sin(3.*z-a)+ripple+.028*sin(6.*y+4.3*z-a);
 inside+=.009*sin(23.*y+10.*z-2.*a)*sin(13.*z-3.*a);
 float outside=inside+mix(.31,.097,lip)+max(-x-.58,0.)*.55+.026*sin(5.*z-2.*a)*lip;
 float wall=-smoothUnion(outside-r,r-inside,.04);
 wall=-smoothUnion(-wall,(b-h)*.61,.077);
 // Fill the back of the wave below the shoulder.
 float back=-smoothUnion(-y-.13-.68*smoothstep(2.,4.5,z),-x-inside-.22-.76*smoothstep(2.,5.,z),.26);
 wall=smoothUnion(wall,back,.24);
 float surf=.026*sin(3.8*x+2.*z+a)+.017*sin(6.1*z-4.1*x-2.*a)+.009*sin(12.*x+7.*z-3.*a);
 float impact=(1.-smoothstep(2.65,5.1,z))*smoothstep(1.6,2.22,b)*gauss((x-.72)*3.8);
 surf+=impact*(.17+.064*sin(13.*z+7.*x-4.*a)+.04*sin(39.*z-6.*a));
 wall=max(wall,p.y-1.8+2.*smoothstep(4.,7.5,z));
 return smoothUnion(p.y-surf,wall,.23);
}
vec3 normal(vec3 p){
 vec2 k=vec2(.0015,-.0015);
 return normalize(k.xyy*field(p+k.xyy)+k.yyx*field(p+k.yyx)+k.yxy*field(p+k.yxy)+k.xxx*field(p+k.xxx));
}
vec3 sun;
vec3 sky(vec3 d){
 float m=max(d.y,0.);
 vec3 c=mix(vec3(1.25,1.17,1.01),vec3(.045,.185,.38),1.-exp(-7.*m));
 vec2 q=d.xz/(.065+m);
 float f=terrain(q*vec2(.93,2.4)+4.)+.09*terrain(16.*q);
 c=mix(c,vec3(.86,.9,1.),smoothstep(.47,.77,f)*.73);
 return c+vec3(.48,.34,.21)*pow(max(dot(sun,d),0.),16.);
}
// Two staggered material tracks allow one-way transport through the loop.
float current(vec2 p,vec2 v){
 float t=fract(a/(2.*PI)),s=fract(t+.5);
 return mix(terrain(p-v*t),terrain(p+19.-v*s),sq(cos(PI*t)));
}
vec3 coast(vec3 d){
 vec3 c=sky(d);
 float x=d.x/d.z;
 float ridge=.002+.092*smoothstep(.025,.4,x)*(.36+terrain(vec2(16.*x,3.))+.16*terrain(vec2(130.*x,2.)));
 float hill=.037*smoothstep(.06,.29,x)*(.38+terrain(vec2(23.*x,1.))+.13*noise2(vec2(x*330.,2.)));
 c=mix(c,vec3(.51,.59,.65),1.-smoothstep(ridge-.002,ridge+.002,d.y));
 c=mix(c,vec3(.24,.32,.34)+.07*terrain(d.xy*175.),1.-smoothstep(hill-.001,hill+.001,d.y));
 c=mix(c,vec3(.88,.65,.41),smoothstep(.03,.19,x)*(1.-smoothstep(.001,.005,d.y)));
 vec2 chop=vec2(x*27.,d.y*441.);
 float swell=current(chop,vec2(1.,6.));
 float glitter=current(chop*3.+swell*2.,vec2(1.,11.));
 vec3 water=mix(vec3(.34,.46,.51),vec3(.048,.175,.202),smoothstep(.0,.052,-d.y));
 water+=smoothstep(0.,.035,-d.y)*(.27*(swell-.5)+.43*smoothstep(.55,.79,glitter+.4*(swell-.5)));
 return mix(max(water,vec3(.02)),c,smoothstep(-.006,.001,d.y));
}
// Backlit mist is integrated only between the lens and the first water surface.
vec3 mist(vec3 ro,vec3 d,float limit,vec3 c){
 float tau=0.;
 for(int i=0;i<30;i++){
  float z=-1.96+.156*float(i);
  float t=(z-ro.z)/d.z;
  if(t>limit)break;
  vec3 p=ro+t*d;
  float x=p.x-axis(z),h=height(z),b=tip(z);
  float drift=p.y-h-.79;
  float plume=gauss((x-.22+drift*.8)*2.4)*gauss((drift-.035)*6.5)*smoothstep(-.35,.45,b);
  float kick=gauss((x-.77-p.y*.74)*4.7)*gauss((p.y-.17)*5.3)*smoothstep(1.76,2.37,b);
  float density=(plume*.83+kick*.84)*smoothstep(0.,.21,limit-t);
  if(density>.006){
   vec2 st=vec2(x,p.y)+z*vec2(.41,-.18);
   float wind=current(st*11.,vec2(-3.,5.));
   float drops=current(84.*st+wind*2.,vec2(-12.,21.));
   tau+=density*(.018+.49*smoothstep(.48,.78,wind+.62*(drops-.5))+1.95*smoothstep(.72,.84,drops));
  }
 }
 return mix(c,vec3(1.91,1.95,1.96),1.-exp(-tau));
}
vec3 render(vec2 uv){
 vec3 ro=vec3(.91,.49,-4.42);
 vec3 f=normalize(vec3(-.175,.041,1.)),rt=normalize(cross(vec3(0,1,0),f));
 vec3 d=normalize((uCamMode==1?6.3:2.68)*f+rt*uv.x+cross(f,rt)*uv.y);
 float t=.01,prev=0.;bool hit=false;
 for(int i=0;i<195;i++){
  vec3 p=ro+d*t;
  float l=field(p);
  if(l<.001){hit=true;break;}
  if(t>18.||p.y>2.)break;
  prev=t;t+=max(.0003,.51*l);
 }
 if(!hit)return mist(ro,d,20.,coast(d));
 for(int j=0;j<5;j++){
  float k=(prev+t)*.5;
  if(field(ro+d*k)>.001)prev=k;else t=k;
 }
 vec3 p=ro+t*d,n=normal(p);
 float x=p.x-axis(p.z),z=p.z,y=p.y-height(z),b=tip(z);
 float crest=smoothstep(.57,1.13,p.y);
 float shore=smoothstep(.1,.65,x);
 float splash=(1.-smoothstep(2.65,5.1,z))*gauss((x-.81)*2.12)*smoothstep(1.53,2.18,b);
 float sea=1.-smoothstep(.06,.36,p.y);
 vec2 q=vec2(z,atan(x,max(y,.001))*.65+min(y,0.)*sign(x)*(-1.));
 q=mix(q,vec2(z,x),sea);
 q+=.125*vec2(current(q*4.,vec2(.7,1.)),current(q*5.+7.,vec2(.7,1.)));
 vec2 flow=vec2(-.62,4.);
 vec2 fine=q*vec2(23.,8.);
 float w=current(fine,flow);
 float w2=current(fine*2.8,flow*2.8);
 float disturb=.37+.21*sea+.36*shore;
 vec2 small=vec2(z+.43*x,p.y+.55*x);
 float grain=current(small*118.,vec2(1.,-19.));
 n+=vec3(grain-.5,noise2(63.*small+3.*w)-.5,w2-.5)*.16;
 n=normalize(n+disturb*vec3(w-.5,w2-.5,noise2(fine+6.*w)-.5));
 vec3 ref=reflect(d,n);
 float fres=.021+.979*pow(1.-sat(dot(-d,n)),5.);
 float shade=smoothstep(-.3,.93,x+.53*p.y+.12*w);
 float openSky=smoothstep(-.11,.5,ref.y)*smoothstep(-.6,.2,ref.x+x*.75);
 vec3 env=mix(vec3(.011,.096,.135),sky(ref)*.45,openSky);
 vec3 body=mix(vec3(.002,.046,.065),vec3(.012,.175,.16),shade);
 body+=vec3(.017,.29,.18)*(.55+.77*max(0.,dot(-n,sun)))*crest*(.56+w)*(.6+.4*n.y);
 body*=.6+.7*w;
 vec3 c=mix(body,env,fres);
 c+=vec3(2.9,2.46,1.99)*pow(max(0.,dot(ref,sun)),250.)*openSky;
 vec2 foamUV=vec2(z+.35*x,p.y+.67*x)+.088*vec2(w,w2);
 float froth=current(foamUV*7.,vec2(-3.,-6.));
 float air=current(foamUV*36.,vec2(-9.,-21.));
 float foam=crest*.26+shore*(1.-sea)*.5+sea*(.63*splash+.26*shore);
 foam+=.13*sea*shore+.42*(grain-.44)+.28*(noise2(foamUV*234.)-.5);
 foam+=.27*gauss((b-atan(x,max(y,.001)))*7.)*crest;
 foam=smoothstep(.64,1.02,foam+.79*(froth-.35)+.54*(air-.4));
 c=mix(c,vec3(1.44,1.63,1.81)*(.29+shade*.45+.54*max(0.,dot(n,sun)))*(.5+air),foam);
 vec3 haze=mix(coast(d),vec3(.24,.42,.48),smoothstep(.1,.39,p.y));
 c=mix(c,haze,smoothstep(7.,15.,t));
 return mist(ro,d,t,c);
}
void main(){
 a=2.*PI*fract(uTime/3.);
 sun=normalize(uLightMode==2?vec3(1.,.17,.3):uLightMode==3?vec3(-.31,.32,1.):vec3(.46,.58,1.));
 vec2 e=vec2(.39,-.21)/min(uResolution.x,uResolution.y);
 vec3 c=.5*(render(frame()+e)+render(frame()-e));
 c=clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.,1.);
 if(uLightMode==1)c=vec3(dot(c,vec3(.2126,.7152,.0722)));
 fragColor=vec4(pow(c,vec3(.4545)),1.);
}
