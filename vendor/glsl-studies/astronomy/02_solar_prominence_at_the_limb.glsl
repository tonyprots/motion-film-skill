#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime, uOpen;
uniform int uCamMode,uLightMode;
out vec4 fragColor;
const float TAU=6.283185307;
float t,phase;
vec2 orbit;
float n(vec2 p){
    uvec2 i=uvec2(ivec2(floor(p)));
    uint h=i.x*1597334677u+i.y*3812015801u;
    uvec4 a=h+uvec4(0u,1597334677u,3812015801u,1114383182u);
    a=(a^(a>>16))*2246822519u;
    vec2 f=fract(p); f=f*f*(3.-2.*f);
    vec2 v=mix(vec2(a.xz),vec2(a.yw),f.x);
    return mix(v.x,v.y,f.y)*(2./4294967296.)-1.;
}
float fb(vec2 p){
    mat2 m=mat2(1.67,1.27,-1.27,1.67);
    float f=n(p);p=m*p;
    f+=.56*n(p);p=m*p;
    f+=.32*n(p);p=m*p;
    return f+.19*n(p);
}
float sq(float x){return x*x;}
float flow(vec2 p,float speed){
    return mix(n(p-vec2(speed*phase,0)),n(p+vec2(speed*(1.-phase),0)),smoothstep(0.,1.,phase));
}
// Inverse field coordinates in each emitting sheet, from lift to drainage.
vec2 arch(vec2 p,float seed,float twist){
    vec2 q=vec2(p.x-.25*p.y,p.y*.745);
    float r=length(q);
    if(abs(r-.365)>.31)return vec2(0.);
    float s=atan(max(.001,q.y+.018),-q.x);
    float a=s+seed;
    float d=r-.365-.057*sin(s*2.+twist)-.013*sin(s*5.-twist*.7);
    d-=.009*sin(6.*s+twist+t)*sin(s);
    float w=.024+.042*sin(s)*(.78+.31*cos(s*3.+twist));
    float edge=abs(d)/(w*3.1+.014);
    if(edge>=1.)return vec2(0);
    d+=.012*fb(vec2(a*3.,d*13.)+.14*orbit);
    vec2 curl=vec2(a*10.,d*38.)-.18*orbit;
    d+=.003*n(curl)+.0014*n(curl*3.1);
    float b=d/w;
    float lane=n(vec2(a*1.4,d*66.));
    float pulse=flow(vec2(a*2.8,d*18.),2.);
    float halo=(1.-smoothstep(.79,1.,edge))*exp2(-.51*b*b+lane+.85*pulse);

    float fine=flow(vec2(a*4.,d*186.),4.);
    float hair=flow(vec2(a*12.,d*480.),8.);
    float frost=n(vec2(a*58.,d*685.)+.22*orbit);
    float mass=exp2(-1.7*b*b+2.5*lane+2.25*fine+1.95*hair+2.35*pulse+.96*frost);
    return vec2(mass,halo);
}
// Soft distant arcade needs only the broad density bands.
vec2 distant(vec2 p){
    vec2 q=vec2(p.x-.25*p.y,p.y*.745);
    float r=length(q);
    if(abs(r-.36)>.255)return vec2(0);
    float s=atan(max(.001,q.y+.018),-q.x);
    float d=r-.365-.057*sin(2.*s+2.2)-.013*sin(5.*s-1.54);
    d+=.013*n(vec2(s*6.,d*29.)+.15*orbit);
    float b=d/(.028+.032*sin(s));
    float f=exp2(-.64*b*b+n(vec2(s*2.+17.,d*65.))+.8*n(vec2(s*4.,d*21.)+.24*orbit));
    return vec2(f*f,f);
}
vec3 aces(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
    phase=fract(uTime/3.); t=TAU*phase;orbit=vec2(cos(t),sin(t));
    vec2 uv=(gl_FragCoord.xy-.5*uResolution)/uResolution.y;
    vec2 p=uCamMode==1?uv*.4+vec2(.195,.121):uv;
    float x=p.x+.045;
    float y=p.y+.239+.225*p.x+.245*p.x*p.x;
    float h=max(y,0.);
    float hot=exp2(-sq((x+.354)*10.))+.77*exp2(-sq((x-.34)*12.))+.39*exp2(-sq((x-.52)*15.));
    float haze=exp2(-h*9.+.72*n(vec2(x*5.,h*3.)+.05*orbit));
    float e=.029*haze;
    float glow=.018*haze;
    if(y>-.019){
        vec2 pos=vec2(x,y);
        vec2 rear=distant(pos*vec2(1.09,1.33)+vec2(.046,0));
        vec2 mid=arch(pos,0.,-.6);
        vec2 front=arch(pos*vec2(.89,1.15)-vec2(.04,0),21.,1.95);
        float tr=exp2(-.44*front.x);
        float emit=.062*rear.x+.26*mid.x;
        e+=mix(emit*tr+.24*front.x,emit,uOpen);
        glow+=.032*(rear.y+mid.y+front.y*(1.-uOpen));
    }
    float root=hot*exp2(-h*14.);
    e+=.35*root;
    glow+=.24*root;
    if(y<.15){
        vec2 v=vec2(x+(x*.45+.07)*y,y);
        float warp=fb(v*19.+.075*orbit);
        float sp=n(vec2(v.x*270.+warp*2.,y*28.)+.17*orbit);
        float jets=exp2(-h*63.+1.6*warp+1.7*sp+.92*n(v*420.));
        float surface=1.-smoothstep(-.004,.006,y-.004*warp-.003*sp);
        e+=.17*jets*(1.+hot)*(1.-smoothstep(.098,.15,y));
        if(y<.019){
            vec2 tex=vec2(x,sqrt(max(.0001,-y)));
            float grain=fb(tex*48.+.08*orbit);
            float cells=fb(tex*169.+grain+.12*orbit);
            float disk=(.119+.32*hot)*exp2(.75*warp+.9*grain+.8*cells);
            // Foreshortened ribbons extend from the magnetic footpoints onto the disk.
            float ribbon=x+.016*warp+.009*grain-.13*tex.y;
            float plage=exp2(-sq((ribbon+.354)*26.))+.6*exp2(-sq((ribbon-.331)*31.));
            disk+=plage*exp2(y*37.+cells+.6*grain)*2.9;
            e=mix(e,disk,surface);
        }
        glow+=.08*exp2(-abs(y)*29.);
    }
    float dust=n(p*735.);
    e*=1.+.136*dust;
    vec3 rgb=vec3(1.,.209,.047)*e+vec3(1.,.103,.024)*glow;
    if(uLightMode==2)rgb=vec3(.9,.39,.12)*e*(.65+.68*smoothstep(-.6,.5,x))+vec3(.54,.14,.03)*glow;
    if(uLightMode==3)rgb=vec3(1.,.14,.052)*(.58*e+2.5*glow);
    vec3 color=sqrt(aces(rgb))+vec3(.028,.018,.025);
    if(uLightMode==1)color=vec3(.028+sqrt(aces(vec3(e*.38)).x)*.9);
    fragColor=vec4(min(color,vec3(1.)),1.);
}
