#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime, uOpen;
uniform int uLightMode, uCamMode;
out vec4 fragColor;

// Chris Wellons lowbias32, four lattice corners at once.
vec4 random4(uvec4 h){
    h ^= h>>16u; h*=0x7feb352du;
    h ^= h>>15u; h*=0x846ca68bu;
    return vec4(h^(h>>16u))*(1./4294967296.);
}
uint key(vec2 p){return uint(int(p.x))*71317u+uint(int(p.y))*1597334677u;}
float n(vec2 p){
    vec2 i=floor(p),f=p-i;
    vec4 h=random4(key(i)+uvec4(0,71317,1597334677,1597405994));
    f=f*f*(3.-2.*f);
    return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y)-.5;
}
const mat2 M=mat2(1.72,1.13,-1.13,1.72);
float cloud(vec2 p,int octaves){
    float a=.6,s=0.;
    for(int i=0;i<octaves;i++){s+=a*n(p);p=M*p;a*=.58;}
    return s;
}
float bell(float x){return exp(-x*x);}
vec3 stars(vec2 p,float size,float gain){
    vec4 h=random4(key(floor(p))+uvec4(76,83,54,35));
    vec2 v=(fract(p)-.5+(h.xy-.5)*.66)*size;
    float d=dot(v,v);
    return mix(vec3(.48,.72,1.),vec3(1.,.69,.42),h.w)*gain*
           pow(h.z,8.)*(exp(-d)+.05*exp(-d*.1));
}
// Narkowicz ACES approximation
vec3 film(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
    vec2 p=(2.*gl_FragCoord.xy-uResolution)/uResolution.y;
    p=uCamMode==1?p*.4+vec2(.68,.41):p+vec2(.08,.025);
    float r=length(p);
    float t=6.2831853*fract(uTime/3.)-2.513274;
    // The two poles sweep an inclined plane. Outer grains receive an earlier phase.
    float a=t-.155*(r-.8);
    vec2 axis=vec2(cos(a),sin(a)*.82);
    axis=mat2(.857,.515,-.515,.857)*normalize(axis);

    vec2 q=mat2(.84,-.543,.543,.84)*p*vec2(.91,1.26);
    float R=length(q);
    vec2 w=vec2(cloud(q*2.7+4.,6),cloud(q*3.2-8.,6));
    vec2 v=q+.36*w;
    float f=cloud(v*6.,5);
    float g=cloud(q*16.+w*3.+f,4);
    float d=R-.87+.31*f+.16*w.y+.081*g;
    float lace=cloud(v*vec2(15.,11.)+vec2(0.,d*47.),3);
    float body=bell(d*4.6);
    float rim=bell((d+.06*lace)*36.)+.55*bell((d-.067+.1*g)*78.);
    float mass=body*exp(3.8*f+2.8*lace+1.9*g);
    float tau=mass*.68+bell((d+.11)*9.)*exp(4.*g-3.*f)*.52;
    float tr=exp(-tau);
    float light=uLightMode==2?1.6+1.65*q.y-1.45*q.x+2.*g:uLightMode==3?.4:1.;
    vec3 sky=vec3(.002,.004,.009)+vec3(.012,.028,.05)*exp(4.*w.x+1.6*f)*bell(R);
    sky+=stars(p*19.,36.,.48)+stars(p*47.+37.,17.,.135)+stars(p*6.+6.,83.,1.9);
    vec3 gas=mix(vec3(.042,.14,.19),vec3(.59,.162,.041),smoothstep(-.26,.26,w.x+f+.12));
    vec3 col=sky*tr+gas*(.14*mass+rim*body*.71)*sqrt(tr)*max(.1,light);
    col+=vec3(.08,.26,.41)*bell((d+.16)*12.)*exp(3.*lace)*tr*.48;
    if(uLightMode==3)col+=vec3(.68,.19,.055)*body*tr;
    // Folded outer shock, warm leading edge and cool recombination layer
    float fold=R-.99+.24*f+.09*w.y+.036*g;
    float strand=bell((fold+.007*lace)*128.)+.32*bell(fold*39.);
    col+=vec3(.87,.33,.082)*strand*exp(3.*w.y+3.*lace)*tr*.45;
    col+=vec3(.12,.44,.58)*bell((fold+.25+.05*lace)*59.)*tr*exp(4.*g)*.33;
    float x=dot(p,axis),y=abs(dot(p,vec2(-axis.y,axis.x)));
    float veil=cloud(24.*q+3.*w+vec2(3.*g,13.*d),4);
    float soot=bell((d+.085+.22*veil)*8.)*exp(6.*veil-1.7*g);
    float shadow=exp(-.54*soot);
    col=col*shadow+vec3(.021,.01,.007)*(1.-shadow);
    // Cull outside the faintest scattering skirt, then sample the beam midplane.
    float flash=0.;
    if(y<.56*abs(x)+.01 && r>.17){
        float z=x*.57236*sin(a)/length(vec2(cos(a),sin(a)*.82));
        float radial=sqrt(R*R+z*z);
        float width=.026*abs(x)+.0005;
        float b=y/width;
        float beam=bell(b)+.135*bell(b*.42)+.024*bell(b*.16);
        float shell=d+radial-R;
        float dust=bell((shell+.105)*5.25)*exp(4.*g+2.*lace+f+1.8*veil);
        flash=(1.-exp(-dust))*beam*(.23+tr)*smoothstep(.25,.55,radial)
                    *mix(shadow,1.,.24+.36*z)*(1.+.67*z)*(.97+.22*sign(x));
        float knots=n(143.*q+2.*w);
        flash*=.48+.86*shadow+.52*knots;
    }
    float source=.00044/(r*r+.000018)+.15*bell(9.*r);
    source+=.12*bell(540.*p.y)*bell(6.*p.x);
    col+=vec3(.18,.59,1.)*(flash*6.5+source*(1.+.2*cos(2.*t)))*(uLightMode==1?.11:1.);
    col=mix(col,sky*tr+vec3(.13,.46,.76)*(flash*6.+source)*(uLightMode==1?.11:1.),uOpen);
    if(uLightMode==1)col=vec3(dot(col,vec3(.38,.49,.13)));
    fragColor=vec4(min(vec3(1.),sqrt(film(col))+.018),1.);
}
