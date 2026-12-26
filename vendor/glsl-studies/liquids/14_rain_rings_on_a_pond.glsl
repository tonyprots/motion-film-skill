#version 300 es
// Hash adapted from David Hoskins, Hash without Sine. See THIRD_PARTY_NOTICES.md.
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-liquids-lib-14-rain-rings-on-a-pond
// Woodland pond during light rain. Refracted leaf litter, reflected alder canopy.
// uResolution is the viewport size in pixels. Optional uTime is elapsed seconds (default 0).
precision highp float;
precision highp int;
uniform int uCamMode,uLightMode;
// Filmic curve by Krzysztof Narkowicz. See THIRD_PARTY_NOTICES.md.
uniform vec2 uResolution;
uniform float uTime;
out vec4 fragColor;

float hash(vec2 p) {
    vec3 q = fract(p.xyx * vec3(.1031,.11369,.13787));
    q += dot(q,q.yzx+19.19);
    return fract((q.x+q.y)*q.z);
}
float noise2(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f*f*(3.0-2.0*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
               mix(hash(i+vec2(0,1)),hash(i+1.0),f.x),f.y);
}
vec2 sceneCoord() {
    return (2.0*gl_FragCoord.xy-uResolution)/max(1.0,min(uResolution.x,uResolution.y));
}

float fbm(vec2 p) {
    mat2 twist = mat2(1.68,1.20,-1.20,1.68);
    float sum = 0.0, amplitude = .53;
    for(int i=0;i<4;i++) {
        sum += amplitude*noise2(p);
        p = twist*p+vec2(3.2,7.1);
        amplitude *= .5;
    }
    return sum;
}
float sq(float x) { return x*x; }
mat2 rotate2(float a) {
    return mat2(cos(a),sin(a),-sin(a),cos(a));
}
float edgeMask(float d,float pixel) {
    return 1.0-smoothstep(-pixel,pixel,d);
}

float bell(float x){return exp(-x*x);}
float branch(vec2 p,vec2 a,vec2 b,float w){
    vec2 ab=b-a;
    float t=clamp(dot(p-a,ab)/dot(ab,ab),0.,1.);
    return edgeMask(length(p-a-ab*t)-w*(1.-.64*t),.009);
}
vec3 grove(vec3 r){
    vec2 q=r.xz/max(.32,r.y);
    vec2 p=q+.013*(vec2(fbm(q*16.),fbm(q*22.+12.))-.5);
    float cloud=fbm(q*4.);
    float crown=fbm(p*11.+3.)+.40*fbm(p*49.)-.155;
    float gap=.56+.13*(p.y-.68)-abs(p.x-.073+.11*sin(6.*p.y))*.52;
    float sky=smoothstep(.32,.76,gap+.84*(crown-.48));
    float wood=branch(p,vec2(-.5,.1),vec2(-.22,1.22),.061);
    wood+=branch(p,vec2(-.35,.68),vec2(.14,1.24),.024);
    wood+=branch(p,vec2(-.13,.94),vec2(.31,1.06),.012);
    wood+=branch(p,vec2(.52,.12),vec2(.23,1.27),.049);
    wood+=branch(p,vec2(.415,.54),vec2(.04,.87),.014);
    wood+=branch(p,vec2(.30,.97),vec2(.61,1.22),.021);
    wood+=branch(p,vec2(.167,.76),vec2(.11,.99),.009);
    wood+=branch(p,vec2(.215,.72),vec2(-.21,.62),.009);
    wood+=branch(p,vec2(-.32,.78),vec2(-.51,1.08),.017);
    sky*=1.-.94*min(1.,wood);
    sky+=.046*smoothstep(.39,.72,crown);
    vec2 d=q-(uLightMode==2?vec2(-.44,.64):vec2(.15,.54));
    float sun=exp(-dot(d,d)*25.);
    vec3 light=vec3(1.68,3.45,5.4)*(.63+cloud)+vec3(5.8,4.3,2.5)*sun*(uLightMode==3?3.:1.);
    return mix(vec3(.047,.107,.081)*(.24+1.6*cloud),light,sky);
}
vec3 bed(vec2 p,float aa){
    float mud=fbm(p*6.);
    vec3 col=vec3(.031,.027,.015)*(.23+1.3*mud)*(.52+fbm(p*97.));
    vec2 g=p*1.72;
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
        vec2 id=floor(g)+vec2(i,j);
        float s=hash(id+2.2);
        if(s<.32)continue;
        float size=.165+.29*hash(id+1.5);
        vec2 v=rotate2(6.283*hash(id+6.5))*(g-id-vec2(hash(id+5.4),hash(id+7.9)))/size;
        if(abs(v.x)>1.55||abs(v.y)>.91)continue;
        float x=v.x,y=v.y+.37*(s-.62)*(x*x-.5)+.029*sin(4.*x+s*9.);
        float f=aa*1.72/size;
        float stain=fbm(v*6.+s*31.);
        float w=(.28+.3*hash(id+.9))*pow(max(0.,1.-x*x),.72)*(1.-.31*x);
        float side=abs(y);
        float rib=x-side*(.52+.25*x+side*.38);
        float tooth=fract(rib*(4.+s*3.)+sign(y)*.16+.12*noise2(v*12.));
        float edge=max(abs(x)-1.,side-w*(.92+.075*tooth+.15*(stain-.5))+.064*(1.-s)*smoothstep(.56,.76,noise2(vec2(x*14.,sign(y)*1.4))));
        float stem=max(abs(y)-.014,max(-1.43-x,x+.65));
        col*=1.-.71*edgeMask(min(edge,stem)-.046,.11);
        float vein=bell((tooth-.44)/(.045+f*2.))*.45+bell(y/(.012+f));
        vec3 tone=mix(vec3(.049,.015,.005),vec3(.40,.105,.011),s*s);
        vec3 leaf=tone*(.19+1.36*stain+.32*noise2(v*65.)+.43*y/max(.12,w)+.66*vein);
        leaf*=.54+.46*smoothstep(.28,.47,stain);
        leaf+=vec3(.12,.05,.007)*vein*(1.-.6*side);
        leaf*=.89+.11*cos(6.283*tooth)*smoothstep(.0,.12,side);
        leaf*=1.-.51*smoothstep(.64,.91,noise2(v*29.+s*9.)+.23*noise2(v*75.)-.45*(stain-.31));
        col=mix(col,max(leaf,vec3(.001)),edgeMask(min(edge,stem),f));
    }
    return col*(.49+1.14*smoothstep(.32,.74,fbm(p*2.4+7.)));
}
vec2 impact(vec2 p,vec2 center,float age,float amp,float px){
    vec2 d=p-center;
    float r=length(d);
    // 0.25 m per unit. Broadening envelope, with shorter waves at the front.
    float x=r-.91*age;
    float width=.056+.144*age;
    float wave=bell(x/width)*cos(49.*x+22.*x*x+2.8*age);
    float splash=bell((r-.034)/.024)*exp(-age*16.);
    float fade=smoothstep(0.,.048,age)*(1.-smoothstep(.55,1.32,age));
    return d/max(r,.01)*amp*fade*(.123*wave/(1.+3.7*age)+.43*splash)*bell(px*30.);
}
vec3 render(vec2 uv){
    float t=mod(uTime,3.);
    float phase=t*2.0943951;
    float z=uCamMode==1?.42:1.;
    vec3 ray=normalize(vec3(uv.x*z,.816*4.+.578*uv.y*z,-.578*4.+.816*uv.y*z));
    vec2 p=vec2(0,-3.264)-2.312*ray.xy/ray.z;
    if(uCamMode==1)p+=vec2(-.24,-.19);
    float px=max(length(dFdx(p)),length(dFdy(p)));
    vec2 slope=.016*(vec2(fbm(p*3.+.18*vec2(cos(phase),sin(phase))),fbm(p*4.+.28*vec2(sin(phase),cos(phase))))-.5);
    for(int i=0;i<26;i++){
        float k=float(i);
        vec2 center=vec2(-1.85+3.7*hash(vec2(k,14.)), -1.46+4.25*hash(vec2(k,4.)));
        float start=(k+.62*hash(vec2(k,9.)))*3./26.;
        if(i==0)center=vec2(.72,-.33);
        if(i==2)center=vec2(-.81,.82);
        if(i==6)center=vec2(-.31,-.18);
        if(i==8)center=vec2(.58,.69);
        if(i==9)center=vec2(.42,-.76);
        if(i==13)center=vec2(-.75,.88);
        if(i==16)center=vec2(-.11,-.57);
        if(i==19)center=vec2(.38,.43);
        if(i==22)center=vec2(-.91,-.31);
        if(i==24)center=vec2(.05,1.34);
        // Previous-cycle impacts can remain active across the wrap.
        float age=mod(t-start,3.);
        if(age<1.32)slope+=impact(p,center,age,.62+.66*hash(vec2(k,5.)),px);
    }
    vec3 n=normalize(vec3(-slope,1));
    vec3 b=refract(ray,n,.75019);
    float depth=.32+.17*fbm(p*1.4)+.17*smoothstep(-1.,1.,p.y);
    vec2 hit=p-depth*b.xy/b.z;
    vec3 trans=exp(depth*vec3(2.1,1.18,1.04)/b.z);
    vec3 floorColor=mix(vec3(.004,.024,.022),bed(hit,px),trans);
    float F=.0204+.9796*pow(1.-clamp(dot(n,-ray),0.,1.),5.);
    // A steep wave can sweep across several branches within one pixel.
    vec3 reflected=reflect(ray,n);
    float span=length(fwidth(reflected));
    vec3 canopy=mix(grove(reflected),vec3(.81,1.37,1.81),.67*smoothstep(.019,.103,span));
    vec3 c=mix(floorColor,canopy,F);
    c=c*(2.51*c+.03)/(c*(2.43*c+.59)+.14);
    c=pow(clamp(c,0.,1.),vec3(.45455));
    if(uLightMode==1)c=vec3(dot(c,vec3(.2126,.7152,.0722)));
    return c;
}
void main(){
    vec2 uv=sceneCoord(),a=vec2(.51,-.47)/min(uResolution.x,uResolution.y);
    fragColor=vec4(.5*(render(uv+a)+render(uv-a)),1.);
}
