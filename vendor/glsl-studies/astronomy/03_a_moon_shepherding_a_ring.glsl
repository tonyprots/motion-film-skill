#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime,uOpen;
uniform int uLightMode,uCamMode;
out vec4 color;
const float tau=6.2831853;
float sq(float x){return x*x;}
float bell(float x){return exp2(-x*x);}
uint bits(vec2 p){
 uvec2 a=uvec2(ivec2(p));
 uint h=a.x*1597334677u+a.y*3812015801u;
 h=(h^(h>>16))*2246822519u;
 h=(h^(h>>13))*3266489917u;
 return h^(h>>16);
}
float hash(vec2 p){return float(bits(p))*2.32830644e-10;}
float noise(vec2 p){
 vec2 i=floor(p),f=p-i; f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
// Radial optical depth, sampled only along the local ring normal.
float line(float y,float seed){
 float i=floor(y),f=y-i;
 return mix(hash(vec2(i,seed)),hash(vec2(i+1.,seed)),f*f*(3.-2.*f));
}
float strata(float y){
 return line(y*24.,1.)*.45+line(y*101.,4.)*.28+line(y*410.,3.)*.19+line(y*1070.,1.)*.08;
}
// Height and its two partial derivatives in a single traversal.
vec3 relief(vec2 p){
 vec2 i=floor(p),f=p-i,u=f*f*(3.-2.*f);
 float a=hash(i),b=hash(i+vec2(1,0)),c=hash(i+vec2(0,1)),d=hash(i+1.);
 vec2 slope=vec2(mix(b-a,d-c,u.y),mix(c-a,d-b,u.x));
 return vec3(mix(mix(a,b,u.x),mix(c,d,u.x),u.y)-.5,6.*f*(1.-f)*slope);
}
vec3 craters(vec2 p,float k){
 vec2 i=floor(p),f=p-i;
 float h=hash(i),r=.056+.274*h*h;
 vec2 v=f-.5-.26*(vec2(hash(i+31.),hash(i-15.))-.5);
 float d=length(v)/r;
 if(d>1.48)return vec3(0.);
 float lip=.092*bell((d-1.)*7.);
 float t=clamp((d-.33)/.67,0.,1.);
 float slope=-67.93*(d-1.)*lip+2.42*t*(1.-t);
 return vec3(r*(lip-.27*(1.-t*t*(3.-2.*t)))/k,slope*v/max(.00001,d*r));
}
vec3 terrain(vec2 p){
 mat2 m=mat2(2.6,0.,0.,2.6);
 vec2 q=p*2.6+3.8;
 vec3 a=vec3(0.);
 float s=.06;
 for(int i=0;i<7;i++){
 vec3 h=relief(q);
 a+=s*vec3(h.x,h.yz*m);
 mat2 spin=mat2(1.73,1.13,-1.13,1.73);
 m=spin*m;q=spin*q;s*=.53;
 }
 p+=a.x*.42;
 return a+craters(p*1.65+.45,1.65)+craters(p*4.2+8.,4.2)+craters(p*12.,12.)*.79+craters(p*32.,32.)*.75;
}
float grit(vec2 p,float scale,float t){
 p*=scale;
 float period=floor(scale*(.24+.045*hash(vec2(floor(p.y),3.))));
 p.x+=t*period;
 vec2 i=floor(p);i.x=mod(i.x,period);
 uint random=bits(i);
 vec2 f=fract(p)-.5-.56*(vec2(uvec2(random,random>>8)&255u)/255.-.5);
 float r=float(random>>16)/65535.;
 return smoothstep(.0,.038,.039-dot(f,f))*r*r*r;
}
vec3 film(vec3 x){
 x=max(x,vec3(0));
 return sqrt((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14));
}
void main(){
 float t=fract(uTime/3.),a=tau*t;
 float zoom=uCamMode==1?2.5:1.;
 vec2 uv=(gl_FragCoord.xy-.5*uResolution)/uResolution.y;
 vec2 p=mat2(.93969,-.34202,.34202,.93969)*uv/zoom;
 vec2 moon=vec2(.145-.057*sin(a+.45),.013+.024*sin(a-1.));
 p+=uCamMode==1?moon-vec2(.067,.045):vec2(.0,.005);
 float x=p.x-moon.x;
 float y=p.y+.205*p.x*p.x;
 
 float side=y<0.?-1.:1.;
 float downstream=x*side;
 float delay=downstream*(19.+side*2.);
 float wake=smoothstep(-.03,.16,downstream)*exp(-1.7*max(downstream,0.));
 float ang=delay-a+2.4+side*.7;
 float wave=(.098+.048*uOpen)*wake*sin(ang+.18*sin(ang));
 float edge=side<0.?.117:.188;
 float b=abs(y)-edge;
 float w=b+side*wave*exp(-max(b+.046,0.)*7.);
 // Fine secondary ripples at the lip shear away from the main crest.
 float z=side*w+.011*wake*bell((w-.018)*16.)*sin(ang*2.+w*57.);

 z+=.0023*(noise(vec2(p.x*28.,z*78.))-.5);

 vec3 bg=vec3(.0016,.0026,.0056)+vec3(.009,.007,.005)*bell((p.y-.38)*4.);
 vec3 c=bg;
 vec3 sun=normalize(uLightMode==2?vec3(-.91,.26,-.19):uLightMode==3?vec3(.1,.48,-1.):vec3(.54,.87,.19));
 vec2 rel=p-moon;
 if(w>-.14 && w<.395){
 float radial=z*(side<0.?1.:1.46);
 float s=strata(radial),m=strata(radial*2.1+1.);
 float lane=smoothstep(-.006,.006,w)*(.09+1.18*smoothstep(.16,.65,s));
 lane+=.31*bell((w+.018)*215.)+.13*bell((w+.045)*360.);
 lane*=1.-.95*bell((w-(side<0.?.116:.174))*95.)-.66*bell((w-.086)*350.);
 lane*=1.-smoothstep(.24,.31,w);
 lane+=.42*bell((w-.313)*46.)+.12*bell((w-.36)*130.);
 float ridge=bell(w*26.);
 float light=.65+ridge*wake*(.6+1.9*cos(ang));
 vec2 normal=normalize(vec2(-sun.y,sun.x));
 float shadow=smoothstep(.081,.134,abs(dot(rel,normal))+max(-dot(rel,sun.xy),0.)*.035);
 shadow=mix(1.,shadow,smoothstep(.0,.09,-dot(rel,sun.xy)));
 vec3 ice=mix(vec3(.33,.43,.55),vec3(1.,.691,.435),smoothstep(.21,.77,m));
 if(side>0.)ice*=vec3(.39,.50,.64);
 float dust=grit(vec2(-side*p.x,z),125.,t)+grit(vec2(-side*p.x,z),257.,t)*1.5+grit(vec2(-side*p.x,z),441.,t)*1.33;
 c+=ice*(lane+.017*ridge)*(.28+dust*.84)*max(.09,light)*(.095+.905*shadow)*(uLightMode==3?1.7:1.);
 // Loose blocks above the dense sheet catch light outside its core.
 float fringe=bell((w+.006)*25.);
 if(fringe>.001){
 vec2 cell=vec2(-side*p.x,z)*67.;
 float row=hash(vec2(floor(cell.y),19.));
 float period=17.+floor(row*6.);
 cell.x+=period*t+37.*row;
 vec2 id=floor(cell);
 id.x=mod(id.x,period);
 float seed=hash(id+17.);
 vec2 g=fract(cell)-.5-.62*(vec2(hash(id+12.),hash(id-19.))-.5);
 g.x*=-side;
 float r=.029+.102*seed*seed;
 float ds=length(g)-r;
 float vis=1.-smoothstep(-.046,.046,ds);
 float lit=clamp(.42+.69*dot(g,sun.xy)/r,.05,1.);
 c+=vec3(1.,.88,.69)*fringe*(.1+.9*shadow)*seed*smoothstep(.63,.97,seed)*(vis*lit*.91+.012*bell(ds*6.));
 }
 }
 vec2 q=rel/vec2(.114,.097);
 float d=length(q);
 if(d<1.15){
 vec2 map=q*(1.+.17*dot(q,q))+vec2(.036*sin(a),.025*cos(a))*max(0.,1.-dot(q,q));
 vec3 field=terrain(map);
 float h=field.x;
 float D=d-h*.89-.056*bell((q.y+.07*q.x)*7.);
 vec3 n=vec3(q,sqrt(max(.001,1.-D*D)));
 vec2 g=field.yz*.78;
 vec3 N=normalize(n-vec3(g*sqrt(n.z),0.));
 float diffuse=max(dot(N,sun),0.)*smoothstep(-.24,.23,dot(n,sun));
 vec3 rock=vec3(1.,.825,.623)*diffuse*.79+vec3(.017,.026,.042)*(.43+max(0.,dot(N,normalize(vec3(-.84,-.49,.1)))));
 rock*=clamp(.78+6.*h+.22*(noise(map*73.)-.5),.3,1.28);
 float aa=7./(zoom*uResolution.y);
 c=mix(c,rock,1.-smoothstep(1.-aa,1.+aa,D));
 }
 c*=1.-.45*dot(uv,uv);
 c=film(c)+.018;
 if(uLightMode==1)c=vec3(dot(c,vec3(.2126,.7152,.0722)));
 color=vec4(c,1);
}
