#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime,uOpen;
uniform int uLightMode,uCamMode;
out vec4 fragColor;
const float TAU=6.28318530718;
const mat2 tilt=mat2(.943858,-.33035,.33035,.943858);
vec4 hash4(vec4 x){
 uvec4 a=floatBitsToUint(x+4096.);
 a=(a^(a>>13u))*0x85ebca6bu;
 a=(a^(a>>16u))*0xc2b2ae35u;
 return vec4(a^(a>>16u))*2.3283064e-10;
}
float noise3(vec3 p){
 vec3 i=floor(p),f=p-i; f=f*f*(3.-2.*f);
 vec4 q=dot(i,vec3(1,113,1571))+vec4(0,1,113,114);
 vec4 h=mix(hash4(q),hash4(q+1571.),f.z);
 vec2 a=mix(h.xy,h.zw,f.y);
 return mix(a.x,a.y,f.x)-.5;
}
float n(vec2 p){
 vec2 i=floor(p),f=p-i; f=f*f*(3.-2.*f);
 vec4 h=hash4(dot(i,vec2(1,413))+vec4(0,1,413,414));
 vec2 a=mix(h.xy,h.zw,f.y);
 return mix(a.x,a.y,f.x)-.5;
}
float field(vec2 p){
 vec4 h=hash4(dot(floor(p),vec2(1,413))+vec4(0,132,431,745));
 vec2 d=fract(p)-.17-.66*h.xy;
 return exp(-dot(d,d)*360.)*h.z*h.z*h.z*step(.76,h.w);
}
vec3 sky(vec2 p){
 float dust=n(p*4.)+.55*n(p*11.)+.32*n(p*27.)+.14*n(p*79.);
 return vec3(.003,.004,.008)+vec3(.003,.005,.01)*exp(2.*dust)
 +vec3(.44,.57,.8)*(.42*field(p*47.)+field(p*21.));
}
float sq(float x){return x*x;}
vec3 disk(vec2 p,float r,bool hot,float c,float s,float px,vec3 bg){
 vec2 v=p/r;
 float d=length(v),x=d-1.,w=px/r;
 vec3 tone=hot?vec3(.26,.58,1.3):vec3(1.,.22,.034);
 if(x>1.32)return bg;
 if(x>-.6*w){
 vec2 dir=v/max(d,.00001);
 float y=max(x,0.);
 dir+=y*vec2(-dir.y,dir.x)*(.23*n(dir*5.+c)+.08*s);
 float a=n(dir*6.+c)+.5*n(dir*19.+s)+.26*n(dir*47.)+.18*n(dir*139.);

 float halo=exp(-y*4.5)*.091+exp(-y*31.)*.22+exp(-y*185.)*.54;
 // Magnetic loops fan outward above active regions.
 float arcs=0.;
 if(x>-.01 && x<.38){
   float b=n(35.*v+c)+.55*n(87.*v+s)+.3*n(191.*v);
   float foot=n(dir*11.+s)+.45*n(dir*41.+c);
   arcs=exp(-y*26.+b*3.2+foot*2.7+a*1.6)*.146;
   // Sheared arcade above the equatorial belt. Nest field lines
   // around a drifting axis and break them into incandescent knots.
   vec2 axis=hot?vec2(-.97,.243):vec2(.89,.456);
   if(dot(axis,dir)>.76){
     float h=hot?.54+.27*s:.91+.19*c;
     float u=dot(dir,vec2(-axis.y,axis.x))-.12*s;
     float j=u+.54*y+.034*b+.052*n(v*13.+s);
     float l=length(vec2(.75*j,y/h+.036));
     float strands=n(vec2(l*119.,u*5.+c))+.53*n(vec2(l*285.,u*9.+s));
     arcs+=exp(-sq((l-.196)/.063)+strands*3.8-y*9.+1.82*b)*(.23+.42*smoothstep(-.2,.2,u));
   }
 }
 bg+=tone*(halo*exp(a*1.07)+arcs)*(uLightMode==1?.028:1.)*(1.-smoothstep(.88,1.32,x));
 }
 if(x>w)return bg;
 float mu=sqrt(max(0.,1.-d*d));
 // Rotate the visible hemisphere about the orbital pole.
 float inc=mix(.102,.69,uOpen),ci=sqrt(1.-inc*inc);
 vec2 yz=mat2(ci,inc,-inc,ci)*vec2(v.y,mu);
 vec3 q=vec3(v.x*c-yz.y*s,yz.x,v.x*s+yz.y*c)+float(hot)*7.;
 vec3 flow=vec3(noise3(q*4.),noise3(q*4.+11.),noise3(q*4.+37.));
 q+=.15*flow;
 q+=.031*vec3(noise3(q*18.),noise3(q*18.+19.),noise3(q*18.-57.));
 float m=noise3(q*8.)+.54*noise3(q*17.)+.35*noise3(q*39.);
 float cells=noise3(q*101.);
 float grain=cells+.64*noise3(q*216.)+.32*noise3(q*422.);
 grain*=.27+.73*smoothstep(.0,1.,mu/(180.*w));
 float f=m*.93+grain*.96+.53*noise3(q*54.);
 float limb=.041+.959*mu*mu;
 vec3 col=(hot?vec3(.66,1.29,2.45):vec3(.87,.147,.015))*limb*exp(f*vec3(.79,1.14,1.58));
 col*=1.-.89*smoothstep(.34,.54,m+.16*grain-.07+.21*flow.y);
 // Cool lanes and bright fractured plages around magnetic knots.
 float activeB=smoothstep(.18,.39,m+.21*flow.y);
 col*=1.-.28*exp(-sq((cells+.28)/.089))*mu;
 col+=tone*activeB*exp(-sq((grain-.19)/.127))*limb*.64;
 col+=tone*1.3*exp(-sq((m+.31+.12*grain)/.073))*smoothstep(.06,.39,-flow.x)*limb;
 col+=tone*.16*exp(-mu*3.+grain);
 if(uLightMode==2)col*=.14+1.7*max(0.,-.87*v.x+.45*v.y+.27*mu);
 if(uLightMode==3)col*=.056+2.*exp(-mu*7.);
 col+=tone*exp(-abs(x)*115.)* (.46+.28*grain);
 if(uLightMode==1)col=vec3((hot?.51:.27)*limb*exp(.75*f));
 return mix(col,bg,smoothstep(-.6*w,.6*w,x));
}
// ACES fit by Krzysztof Narkowicz.
vec3 film(vec3 x){return clamp(x*(2.51*x+.03)/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
 float t=TAU*fract(uTime/3.)-2.137;
 float s=sin(t),c=cos(t);
 vec2 sep=.735*vec2(s,mix(.102,.69,uOpen)*c);
 float z=uCamMode==1?2.5:1.;
 vec2 p=((gl_FragCoord.xy-.5*uResolution)/uResolution.y)*tilt/z;
 if(uCamMode==1)p+=sep*.16;
 float px=1./(uResolution.y*z);
 vec2 h=p+.42*sep,k=p-.58*sep;
 // Skip the background and hidden surface under opaque cores.
 bool insideH=length(h)<.278-px, insideK=length(k)<.202-px;
 vec3 col=vec3(0.);
 if(!insideH && !insideK)col=sky(p);
 if(c>0.){
 if(!insideK)col=disk(h,.278,true,c,s,px,col);
 col=disk(k,.202,false,c,s,px,col);
 }else{
 if(!insideH)col=disk(k,.202,false,c,s,px,col);
 col=disk(h,.278,true,c,s,px,col);
 }
 col=sqrt(film(col+vec3(.0012,.0013,.0016)));
 if(uLightMode==1)col=vec3(dot(col,vec3(.2126,.7152,.0722)));
 fragColor=vec4(col,1.);
}
