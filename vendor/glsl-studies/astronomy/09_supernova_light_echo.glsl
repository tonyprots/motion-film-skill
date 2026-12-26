#version 300 es
// 968   Supernova light echo
// Distances in projected frame heights. Observer at infinity along +Z.
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime;
uniform float uOpen; // Increase light-crossing time for a deeper field
uniform int uLightMode;
uniform int uCamMode;
out vec4 fragColor;

// Four adjacent lattice sites, MurmurHash3 finalizer.
vec4 hash4(vec2 i){
    uvec4 a=uvec4(ivec2(i).x)*1597334677u+uvec4(ivec2(i).y)*3812015801u+uvec4(0,1597334677u,3812015801u,1114383182u);
    a=(a^(a>>16))*2246822519u;
    a=(a^(a>>13))*3266489917u;
    return vec4(a^(a>>16))*(1./4294967296.);
}
float n(vec2 p){
    vec2 i=floor(p),f=p-i;
    f=f*f*(3.-2.*f);
    vec4 h=hash4(i);
    return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y)-.5;
}
float fb(vec2 p,int count){
    float v=0.,w=1.;
    for(int i=0;i<6;i++){
        if(i>=count) break;
        v+=w*n(p);
        p=mat2(1.68,1.21,-1.21,1.68)*p+7.42;
        w*=.59;
    }
    return v;
}
float sq(float x){return x*x;}
vec3 stars(vec2 p,float s,float gain,float px){
    vec2 q=p*s;
    vec4 h=hash4(2.*floor(q));
    vec2 d=(fract(q)-.2-.6*h.xy)/s;
    vec2 margin=abs(fract(q)-.5);
    float window=1.-smoothstep(.4,.5,max(margin.x,margin.y));
    float r=dot(d,d),b=h.z*h.z;b*=b;b*=b;
    float w=sq(.00038+.00058*gain*b)+.3*px*px;
    return mix(vec3(.47,.72,1),vec3(1,.65,.39),h.w*h.w)*window*gain*b*
        (exp(-r/w)*.0000016/w+.075*exp(-r/(12.*w)));
}
// Narkowicz ACES fit.
vec3 aces(vec3 c){return clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.,1.);}
void main(){
    float zoom=uCamMode==1?.4:1.;
    float px=zoom/uResolution.y;
    vec2 uv=(gl_FragCoord.xy-.5*uResolution)*px;
    vec2 p=uv+(uCamMode==1?vec2(-.295,.166):vec2(-.058,.014));
    float r=length(p),phase=fract(uTime/3.);
    bool gray=uLightMode==1;
    vec2 a=p/max(r,.001);
    vec2 bend=vec2(fb(p*4.+9.,5),fb(p*4.-13.,5));
    vec2 q=p+.069*bend;
    float f=fb(q*8.,6);
    float dust=fb(q*3.3+5.,5);
    float R=length(q+vec2(.07,-.03));
    float veil=smoothstep(.19,.62,R+.13*dust);
    float sight=exp(-veil*exp(2.4*dust)*1.4);
    vec3 sky=vec3(.004,.006,.014)+vec3(.009,.016,.029)*exp(2.*f);
    sky+=stars(p,71.,.33,px)+stars(p+1.,32.,1.,px)+stars(p+2.,10.,3.,px);
    vec3 col=sky*(.27+.73*sight);
    float rays=fb(a*12.+.32*bend,5);
    float lane=fb(vec2(q.x*3.,(q.y-.55*q.x)*7.)+.22*f,6);
    float screenDust=smoothstep(-.13,.56,lane+.18*f)*smoothstep(.075,.3,r);
    float light= uLightMode==2? .3+1.6*max(0.,dot(a,vec2(-.8,.6))) : 1.;
    light*=exp(.69*rays);
    // Fine cirrus breaks the smooth projected faces into knots.
    float mist=fb(p*107.+bend*1.7+f*1.18,4);
    float knots=mist+.52*n(p*411.+dust*3.);
    float baseDensity=1.8*dust+1.1*f+.94*knots;
    float trans=1.;
    float falloff=.18/(.08+r*r)*mix(.3,1.,sight);
    // Ordered, corrugated sheets. Only the retarded light varies in time.
    for(int i=0;i<4;i++){
        float k=float(i);
        vec2 v=q+.055*(k-1.2)*vec2(.54,-1.)+.045*bend.yx;
        float billow=fb(v*6.2+31.*k,5);
        float z=.135-.095*k+.082*bend.x+.038*billow+.072*p.x;
        // Excess path over the direct ray, constant on a paraboloid.
        float delay=length(vec2(r,z))-z;
        float t=fract(phase-(1.+.26*uOpen)*delay*1.14);
        float gate=smoothstep(0.,.021,t)*(1.-smoothstep(.78,1.,t));
        float flash=exp(-8.*t)*gate;
        float shell=length(v+vec2(.084,-.01))+.019*f+.034*billow;
        vec2 st=vec2(shell*88.+k*52.,v.x*15.+v.y*22.);
        float silk=fb(st,3);
        float rho=exp(2.9*silk+baseDensity+4.05*billow);
        float edge=.105+.091*k;
        float mass=smoothstep(edge-.061,edge+.038,shell)*exp(-8.*abs(shell-edge-.061));
        float optical=rho*mass*.55;
        float opacity=1.-exp(-optical);
        vec3 hue=mix(vec3(.083,.49,.87),vec3(1.,.31,.095),smoothstep(.16,.39,shell+.14*dust+.046*k-.095*billow));
        // Blue leading glint, then warmer scattered light as the pulse fades.
        hue*=mix(vec3(1.08,.91,.76),vec3(.87,1.12,1.45),exp(-12.*t)*gate);
        if(uLightMode==3)hue=mix(hue.zyx,vec3(.44,.67,1.),.32)*exp(-.36*optical)*(1.25-3.*z);
        float beam=light*flash*2.95*(1.+z);
        col+=hue*trans*opacity*(gray?.13+.32*beam:.067+beam)*falloff*(.86+.33*silk+.27*mist);
        trans*=1.-.73*opacity;
    }
    col+=stars(p+4.1,46.,.88,px)*(.28+.72*trans);
    col*=exp(-screenDust*vec3(1.38,1.92,2.38));
    col+=vec3(.047,.014,.008)*screenDust*max(.1,.67+f+.31*mist);
    float flare=exp(-11.*phase)*smoothstep(0.,.018,phase)*(1.-smoothstep(.7,1.,phase));
    vec2 d=abs(mat2(.93,.368,-.368,.93)*p);
    float spike=exp(-min(d.x,d.y)/.00071-r*14.);
    col+=vec3(.56,.79,1.)*(.00021/(r*r+.000009)+1.2*spike*(.85+.15*cos(240.*r))+1.8*exp(-r*90.))*(gray?.13:1.+12.*flare);
    col*=1.-.48*dot(uv,uv);
    if(gray)col=vec3(dot(col,vec3(.27,.61,.12)));
    fragColor=vec4(sqrt(aces(max(col,vec3(.004)))),1.);
}
