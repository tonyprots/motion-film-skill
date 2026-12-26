#version 300 es
// Hash adapted from David Hoskins, Hash without Sine. See THIRD_PARTY_NOTICES.md.
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-liquids-lib-12-deep-water-swell
// Long-period open-ocean swell passing a small moored spar buoy.
// uResolution: framebuffer dimensions in pixels. Optional uTime: seconds (default 0).
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime;
uniform int uLoop; // 0 continuous time, 1 three-second gallery loop
uniform int uLightMode; // 0 studio, 1 neutral, 2 grazing, 3 backlit
uniform int uCamMode;   // 1 macro
out vec4 fragColor;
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

vec3 sun;
float phase;
vec3 origin;
mat3 basis;
float sat(float x){return clamp(x,0.,1.);}
float sq(float x){return x*x;}
// Deep water: k = omega^2 / g. Second order bound crest plus free wind waves.
vec4 sea(vec2 p){
    vec4 a=p.x*vec4(-.161,.298,-.433,.12)+p.y*vec4(.417,.334,.112,.431)+phase+vec4(.33,1.4,3.1,2.5);
    return a;
}
float height(vec2 p){
    vec4 c=cos(sea(p));
    float h=dot(c,vec4(.53,.213,.094,.11));
    vec4 b=p.x*vec4(.4,-.96,-.28,1.54)+p.y*vec4(1.743,1.508,1.766,.91)+2.*phase+vec4(1.,3.1,5.4,.8);
    return h+.217*h*h-.04+dot(cos(b),vec4(.058,.045,.038,.026));
}
vec2 slope(vec2 p){
    vec2 e=vec2(.003,0);
    return vec2(height(p+e)-height(p-e),height(p+e.yx)-height(p-e.yx))/.006;
}
vec2 wind(vec2 p,float foot){
    vec4 a=sin(sea(p));
    vec2 q=p+vec2(dot(a,vec4(-.18,.14,-.09,.03)),dot(a,vec4(.48,.16,.023,.105)));
    vec2 g=vec2(0);
    for(int i=0;i<11;i++){
        float f=float(i)+3., k=.447*f*f;
        vec4 angle=vec4(-.29,.12,-.91,.76)+.52*sin(f*vec4(3.31,1.75,4.15,2.84));
        vec4 x=sin(angle),z=cos(angle);
        vec4 b=k*(q.x*x+q.y*z)+f*phase+f*vec4(1.75,4.3,2.35,.38);
        vec4 s=sin(b)*vec4(.052,.044,.029,.021)*3.7/f;
        vec2 grad=vec2(dot(x,s),dot(z,s));
        g-=grad*exp(-sq(k*foot*.6));
        q+=grad*2.7/k;
    }
    float gust=terrain(q*.96);
    vec2 v=q*vec2(9.,16.);
    vec2 e=vec2(.08,0.);
    vec2 fine=vec2(noise2(v+e)-noise2(v-e),noise2(v+e.yx)-noise2(v-e.yx));
    vec2 u=v*2.3+4.;
    fine+=.63*vec2(noise2(u+e)-noise2(u-e),noise2(u+e.yx)-noise2(u-e.yx))*exp(-sq(foot*56.));
    return (g+fine*.46*exp(-sq(foot*31.)))*(.51+gust*1.1);
}
vec3 sky(vec3 d){
    float y=max(d.y,0.),r=length(d-sun);
    vec3 col=mix(vec3(.61,.64,.69),vec3(.045,.136,.31),1.-exp(-6.*y));
    col+=vec3(1,.465,.178)*2.1*exp(-5.*r);
    vec2 p=d.xz/(.042+y)*vec2(1.,1.4);
    float deck=terrain(p*.58+4.);
    vec2 v=p*1.55+deck*1.9;
    float n=.62*deck+.24*terrain(v)+.10*terrain(v*3.2)+.04*terrain(v*11.);
    float mask=smoothstep(.37,.67,n)*smoothstep(.006,.15,y);
    float rim=smoothstep(.0,.26,terrain(v+vec2(.05,.21))-n+.09);
    vec3 clouds=mix(vec3(.065,.09,.149),vec3(.42,.45,.49),smoothstep(.72,.99,1.29-n));
    clouds+=vec3(1.,.49,.21)*exp(-3.8*r)*(.36+rim*1.88);
    col=mix(col,clouds,mask*.93);
    return col+vec3(1,.63,.285)*(1.-.86*mask)*(5.*exp(-26.*r)+14.*(1.-smoothstep(.013,.016,r)));
}
float disk(vec2 p,float y,float radius,float halfH,float bevel){
    vec2 d=abs(vec2(p.x,p.y-y))-vec2(radius,halfH)+bevel;
    return min(max(d.x,d.y),0.)+length(max(d,0.))-bevel;
}
float buoy(vec3 q){
    vec2 p=vec2(length(q.xz),q.y);
    float d=disk(p,-.056,.435,.29,.124);
    d=min(d,disk(p,.08,.454,.042,.016));
    d=min(d,disk(p,.256,.211,.049,.012));
    d=min(d,disk(p,.63,.109,.35,.012));
    d=min(d,disk(p,.972,.15,.039,.008));
    d=min(d,disk(p,1.082,.116,.083,.01));
    d=min(d,disk(p,1.178,.144,.028,.011));
    d=min(d,disk(p,1.213,.085,.022,.01));
    // Eight seated fasteners on the mounting flange.
    vec2 f=abs(q.xz);
    float bolt=min(length(f-vec2(.116)),length(vec2(max(f.x,f.y)-.164,min(f.x,f.y))));
    d=min(d,disk(vec2(bolt,q.y),.311,.018,.012,.003));
    d=min(d,disk(p,.581,.113,.009,.003));
    d=min(d,disk(p,.806,.113,.009,.003));
    vec2 corner=abs(q.xz)-vec2(.091);
    return min(d,max(length(corner)-.01,abs(q.y-1.08)-.096));
}
vec3 paint(vec3 q,vec3 ray){
    vec2 e=vec2(.001,0.);
    vec3 n=normalize(vec3(buoy(q+e.xyy)-buoy(q-e.xyy),buoy(q+e.yxy)-buoy(q-e.yxy),buoy(q+e.yyx)-buoy(q-e.yyx)));
    float y=q.y;
    vec3 c=vec3(.95,.096,.009);
    if(y>.606&&y<.783)c=vec3(.97,.88,.67);
    if(abs(y-.08)<.041||abs(y-.976)<.04||y>1.158)c=vec3(.034,.044,.05);
    if((y>.305&&y<.325&&length(q.xz)>.131)||abs(y-.581)<.009||abs(y-.806)<.009)c=vec3(.104,.108,.11);
    if(y>1.009&&y<1.154&&length(q.xz)<.12)return vec3(3.1,.87,.11)*(.71+.29*sin(350.*y))*(.29+.71*sat(-dot(basis*n,ray)));
    float shadow=1.;
    vec3 l=sun*basis;
    float t=.008;
    for(int i=0;i<18;i++){
        float h=buoy(q+n*.003+l*t);
        shadow=min(shadow,sat(12.*h/t));
        t+=max(.004,h);
    }
    n=basis*n;
    float wear=terrain(vec2(atan(q.x,q.z+.00001)*2.,y*36.));
    float salt=terrain(vec2(atan(q.x,q.z+.00001)*19.,y*91.));
    c=mix(c,vec3(.214,.121,.059),smoothstep(.59,.8,salt)*smoothstep(.15,.39,.47-y));
    c*=.74+.26*smoothstep(.0,.046,abs(y-.316));
    c*=.61+.39*smoothstep(.0,.06,abs(y-.934));
    return c*(.25+.19*n.y+.145*n.x+vec3(2.,1.43,.94)*sat(dot(n,sun))*shadow)*(.82+.31*wear)
         +vec3(1,.62,.31)*3.*pow(sat(dot(reflect(ray,n),sun)),84.)*shadow+(.016+.125*pow(1.-sat(-dot(n,ray)),4.))*sky(reflect(ray,n));
}
bool traceBuoy(vec3 pos,vec3 ray,float limit,out vec3 q){
    vec3 v=(pos-origin)*basis,w=ray*basis;
    float t=max(0.,-dot(v,w)-1.32);
    q=v+w*t;
    if(length(v-w*dot(v,w))>1.32)return false;
    for(int i=0;i<65;i++){
        q=v+t*w;
        if(t>limit||length(q)>1.95)break;
        float h=buoy(q);
        if(h<.001)return true;
        t+=h;
    }
    return false;
}
vec3 render(vec2 uv){
    vec3 eye=vec3(0,1.67,0);
    if(uCamMode==1)uv=uv*.419+vec2(-.398,.092);
    vec3 ray=normalize(vec3(uv.x,uv.y-.335,1.85));
    float t=0.;
    bool hit=false;
    if(ray.y<0.)for(int i=0;i<215;i++){
        vec3 p=eye+ray*t;
        float h=p.y-height(p.xz);
        if(h<.0009+.00004*t){hit=true;break;}
        t+=h/(.92*length(ray.xz)-ray.y);
        if(t>390.)break;
    }
    vec3 q;
    if(traceBuoy(eye,ray,hit?t:300.,q))return paint(q,ray);
    if(!hit){
        if(ray.y>=0.)return sky(ray);
        return mix(sky(ray),vec3(.15,.22,.29),.24*smoothstep(0.,.006,-ray.y));
    }
    vec3 p=eye+ray*t;
    vec2 g=slope(p.xz);
    float foot=t/(uResolution.y*(uCamMode==1?2.387:1.))*1.08;
    vec2 s=g+wind(p.xz,foot/max(.41,abs(ray.y-dot(g,ray.xz))));
    vec2 delta=p.xz-origin.xz;
    float distanceToHull=length(delta);
    s+=.046*delta/max(.01,distanceToHull)*cos(distanceToHull*25.-phase*4.)*exp(-3.8*max(0.,distanceToHull-.42));
    vec3 n=normalize(vec3(-s.x,1.,-s.y));
    vec3 r=reflect(ray,n);
    float fres=.021+.979*pow(1.-sat(-dot(ray,n)),5.);
    vec3 refl=mix(vec3(.018,.062,.086),sky(r),smoothstep(-.11,.12,r.y));
    float dist=distanceToHull;
    if(dist<5.&&traceBuoy(p+.003*n,r,5.,q))refl=paint(q,r);
    float crest=smoothstep(-.54,.87,p.y);
    vec3 body=mix(vec3(.002,.015,.036),vec3(.007,.152,.139),crest*crest*max(.14,.92+.6*s.x+.88*s.y));
    float shadow=1.;
    for(int i=1;i<=6;i++){
        float l=.32*float(i*i);
        shadow=min(shadow,smoothstep(-.035,.08,(p.y-height(p.xz+sun.xz*l))/l+sun.y));
    }
    if(dist<4.){
        float visibility=1., travel=.009;
        for(int i=0;i<26;i++){
            float gap=buoy((p+sun*travel-origin)*basis);
            visibility=min(visibility,sat(gap/(.024+.065*travel)));
            if(gap<.001||travel>4.)break;
            travel+=gap;
        }
        shadow*=mix(visibility,1.,smoothstep(2.4,4.,dist));
    }
    float shine=exp(-sq(length(r-sun)/(.039+.001*t)));
    vec3 col=mix(body*(.58+.42*shadow),refl,fres*(.65+.35*shadow))+vec3(1.,.57,.25)*shine*shadow*2.7;
    col*=1.-.68*exp(-max(0.,dist-.42)*5.);
    return mix(col,sky(ray),1.-exp(-.007*max(0.,t-7.)));
}
// ACES fitted curve by Krzysztof Narkowicz
void main(){
    phase=6.283185307*(uLoop==1?fract(uTime/3.):uTime/3.);
    sun=normalize(uLightMode==2?vec3(-.74,.075,1.):uLightMode==3?vec3(.01,.116,1.):vec3(.357,.189,1.));
    vec2 m=vec2(-1.65,7.45)+vec2(.102,-.278)*sin(phase+3.7);
    origin=vec3(m.x,height(m),m.y);
    vec2 g=.66*slope(m);
    vec3 up=normalize(vec3(-g.x,1.,-g.y)),x=normalize(vec3(1.,g.x,0.));
    basis=mat3(x,up,cross(x,up));
    vec2 uv=(2.*gl_FragCoord.xy-uResolution)/uResolution.y;
    vec2 aa=vec2(.27,.52)/uResolution.y;
    vec2 ab=vec2(-aa.y,aa.x);
    vec3 c=(render(uv-aa)+render(uv+aa)+render(uv-ab)+render(uv+ab))*.2075;
    if(uLightMode==1)c=vec3(dot(c,vec3(.2126,.7152,.0722)));
    c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
    fragColor=vec4(pow(min(c,vec3(.987)),vec3(.4545)),1.);
}
