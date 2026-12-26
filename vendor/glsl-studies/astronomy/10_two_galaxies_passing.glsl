#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime,uOpen;
uniform int uLightMode,uCamMode;
out vec4 fragColor;
const float tau=6.283185307;
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
vec3 hash(vec2 x){
 uvec3 q=uvec3(ivec3(x.xyx))*uvec3(1597334677u,3812015801u,2798796415u);
 q=(q+q.yzy + uvec3(3u,5u,7u)*q.zxx)*2246822519u;
 return vec3((q^(q>>16u))*3266489917u)*(1./4294967296.);
}
float n(vec2 p){
 vec2 i=floor(p),f=p-i;f=f*f*(3.-2.*f);
 uvec2 key=uvec2(ivec2(i))*uvec2(1597334677u,3812015801u);
 uvec4 k=(key.x+key.y+uvec4(0u,1597334677u,3812015801u,1114383182u))*2246822519u;
 vec4 h=vec4((k^(k>>16u))*3266489917u)*(1./4294967296.);
 return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y)-.5;
}
float cloud(vec2 p){
 float a=0.,w=1.;
 for(int i=0;i<5;i++){a+=w*n(p);p=mat2(1.74,1.13,-1.13,1.74)*p;w*=.67;}
 return a;
}
float stars(vec2 p,float size){
 vec2 i=floor(p);vec3 h=hash(i);
 vec2 d=(p-i-.2-.6*h.xy)/size;
 return max(0.,exp(-dot(d,d))-.001)*h.z*h.z;
}
vec4 disk(vec2 q,float id,float t,float tide){
 // Inverse tidal stretch along the receding side, with delayed curvature.
 vec2 b=q;
 float x=max(q.x,0.);
 q.y+=x*x*(.97+.24*sin(t+id));
 q.x/=1.+x*tide*1.14;
 q=rot(.34*id)*q;
 q.y*=id>0.?1.55:1.18;
 float r=length(q);
 if(r>=1.)return vec4(0.,0.,0.,1.);
 // Separate the two-armed density wave from the advected star field.
 vec2 p=rot(3.35*log(.16+r)-.31*sin(t)-.085+id)*q+id*5.;
 vec2 m=rot(-.52*sin(t)+1.3*log(.25+r))*q+id*9.;
 float a=cloud(m*10.);
 float f=cloud(m*38.);
 float g=cloud(m*117.);
 float l=p.y-id*5.+.131*a+.049*f;
 float arm=exp(-abs(l)*10.);
 float spur=exp(-abs(l+.14-.12*f)*23.);
 arm+=.32*spur;
 float density=exp(-r*2.8)*(1.-smoothstep(.63,1.,r));
 float lane=exp(-abs(l-.059-.026*g)*19.)*smoothstep(.05,.24,r);
 float dust=lane*exp2(3.8*f+2.*g+.9*a);
 vec3 tr=exp(-dust*vec3(.9,1.4,2.));
 float cl=exp2(2.2*a+2.5*f+1.5*g);
 float s=stars(m*87.,.108)+stars(m*193.,.14)*.8+stars(m*374.,.17);
 vec3 blue=id>0.?vec3(.35,.49,1.):vec3(.24,.5,1.);
 vec3 light=blue*(.047+arm*(.18+cl*.82))*(.67+s*5.);
 light+=vec3(1.,.09,.21)*arm*max(0.,g+f*.45-.26)*cl*2.6;
 float u=length(b*vec2(1.,1.28));
 vec3 core=vec3(1.,.49,.19)*(.26*exp(-r*6.)*(1.-smoothstep(.8,1.,r))+1.45*exp(-u*16.)+6.*exp(-u*61.));
 if(uLightMode==1)core*=.38;
 if(uLightMode==2)light*=vec3(1.9,1.2,.64)*(.92+.7*sin(q.y*6.));
 if(uLightMode==3){core*=.34;light*=vec3(.65,1.,1.65);tr*=tr;}
 return vec4((light*density+core)*tr,exp(-density*dust*3.));
}
vec3 aces(vec3 x){return x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);}
void main(){
 float t=tau*((uTime-3.*floor(uTime/3.))/3.-.4)+.12;
 vec2 v=(2.*gl_FragCoord.xy-uResolution)/uResolution.y;
 vec2 c=rot(.47)*vec2(.49*cos(t),mix(.204,.4,uOpen)*sin(t));
 vec2 uv=uCamMode==1?v*.4-c+.06:v;
 vec2 axis=normalize(rot(.47)*vec2(cos(t),.69*sin(t)));
 mat2 R=mat2(axis.x,-axis.y,axis.y,axis.x);
 float tide=.77+.28*sin(2.*t+.4);
 vec4 A=disk(-R*(uv+c),-1.,t,tide);
 vec4 B=disk(R*(uv-c)*1.21,1.,t,tide);
 float z=smoothstep(-.24,.24,sin(t));
 vec3 col=A.rgb*mix(1.,B.a,z)+B.rgb*mix(A.a,1.,z);
 float sky=stars(uv*19.,.031)+.18*stars(uv*53.,.052);
 col+=vec3(.56,.72,1.)*sky+vec3(.003,.005,.011)*exp2(.74*cloud(uv*2.));
 // Foreground stars with compact diffraction and scattering wings.
 vec2 cell=uv*4.3;
 vec3 h=hash(floor(cell)+72.);
 vec2 d=abs(fract(cell)-.24-.52*h.xy);
 float d2=dot(d,d);
 float lum=smoothstep(.72,1.,h.z);
 col+=mix(vec3(.35,.65,1.),vec3(1.,.63,.33),h.x)*lum*lum*(1.-smoothstep(.17,.24,max(d.x,d.y)))*
 (2.8*exp(-d2*32000.)+.11*exp(-d2*1200.)+.19*exp(-min(d.x,d.y)*510.-max(d.x,d.y)*25.));
 col=pow(aces(col),vec3(.45455))+.016;
 if(uLightMode==1)col=vec3(dot(col,vec3(.299,.587,.114)));
 fragColor=vec4(col,1.);
}
