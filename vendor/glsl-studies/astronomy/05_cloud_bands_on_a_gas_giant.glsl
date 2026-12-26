#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime,uOpen;
uniform int uLightMode,uCamMode;
out vec4 fragColor;

mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
float bell(float x){return exp2(-x*x);}
vec4 corners(vec2 p){
    vec4 h=fract(dot(floor(p),vec2(.1031,.11369))+vec4(0,.1031,.11369,.21679));
    h=h*(h+33.33);
    return fract(h*h)*2.-1.;
}
vec3 field(vec2 p){
    vec4 v=corners(p);
    vec2 f=fract(p),d=30.*f*f*(1.-f)*(1.-f);
    f=f*f*f*(10.+f*(6.*f-15.));
    vec2 a=mix(v.xz,v.yw,f.x);
    return vec3(mix(a.x,a.y,f.y),d*vec2(mix(v.y-v.x,v.w-v.z,f.y),a.y-a.x));
}
float n(vec2 p){
    vec4 v=corners(p);
    vec2 f=fract(p); f=f*f*(3.-2.*f);
    vec2 a=mix(v.xz,v.yw,f.x);
    return mix(a.x,a.y,f.y);
}
const mat2 R=mat2(.8,.6,-.6,.8);
float dust(vec2 p){
    float a=0.,w=.55;
    for(int i=0;i<3;i++){a+=w*n(p);p=R*p*2.09+1.7;w*=.58;}
    return a;
}
vec2 curl(vec2 p){
    float w=.01;
    mat2 m=mat2(1.);
    for(int i=0;i<7;i++){
        vec2 g=field(m*p*(.073/w)+float(i)).yz;
        p+=vec2(g.y,-g.x)*m*w;
        w*=.57;m=R*m;
    }
    return p;
}
vec2 roll(vec2 p,vec2 c,vec2 axes,float turns){
    vec2 d=(p-c)/axes;
    if(dot(d,d)>17.)return p;
    return c+axes*(rot(turns*exp2(-dot(d,d)))*d);
}
vec3 aces(vec3 x){return clamp(x*(2.51*x+.03)/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
    float t=fract(uTime/3.),a=6.2831853*t;
    vec2 uv=(gl_FragCoord.xy-.5*uResolution)/uResolution.y;
    if(uCamMode==1)uv=uv*.4+vec2(.101,-.066);
    vec2 xy=rot(-.235)*uv;
    vec2 disk=xy*.74+vec2(.18,-.33);
    float z=sqrt(max(.0001,1.-dot(disk,disk)));
    vec2 p=vec2(atan(disk.x,z)-.31,asin(disk.y)+.445)/.84;
    // Trace the zonal winds in longitude and latitude.
    vec2 axis=vec2(.302,.168);
    float r=length(p/axis);
    vec2 q=curl(p+.0024*vec2(sin(a+20.*p.y),cos(a+12.*p.x)));
    
    float radius=mix(r,length(q/axis),.29);
    float storm=1.-smoothstep(.78,1.08,radius);
    vec2 eddy=roll(q,vec2(-.425,.354),vec2(.076,.055),5.2);
    eddy=roll(eddy,vec2(-.2,.33),vec2(.049,.037),-4.);
    vec2 b=roll(eddy,vec2(-.56,.125),vec2(.14,.09),4.5);
    b=roll(b,vec2(.4,-.21),vec2(.115,.082),-4.);
    b=roll(b,vec2(-.36,-.31),vec2(.12,.07),5.);
    b=roll(b,vec2(.26,.42),vec2(.21,.095),-3.8);
    b=axis*(rot(6.2*exp2(-1.25*radius*radius))* (b/axis));
    float jet=sin(b.y*24.+.6);
    vec2 v=vec2(.12*jet,.006);
    v=mix(v,vec2(b.y*1.8,-b.x*.56)*.82,storm);
    // Staggered backtraces hide the reset of each parcel population.
    float f=fract(t+.5);
    vec2 scale=vec2(5,38);
    float tracer=mix(dust((b-v*(f-.5))*scale),dust((b-v*(t-.5))*scale),.5-.5*cos(a));
    float h=dust(q*62.)+.109*n(q*517.);
    float clouds=n(q*144.+7.)+.52*n(R*q*282.);
    float fine=n(p*390.)+.46*n(R*p*706.);
    float convection=smoothstep(.32,1.28,clouds+.62*h+.25*fine);
    float y=b.y+.018*tracer+.003*h;
    float layer=.6*sin(24.*y)+.38*cos(39.*y-.8)+.28*sin(73.*y)+.2*sin(116.*y)+.6*tracer+.24*h;
    vec3 low=vec3(.045,.088,.12),rust=vec3(.39,.174,.073);
    vec3 col=mix(low,rust,smoothstep(-.85,.02,layer));
    col=mix(col,vec3(.96,.78,.54),smoothstep(-.08,.82,layer));
    float ring=bell((radius-1.13)*9.+.58*tracer);
    col=mix(col,vec3(.86,.84,.72),.52*ring);
    float red=0.;
    if(storm>0.){
        // Embedded vortices fold the pigment before it wraps around the oval.
        vec2 inner=roll(q,vec2(-.102,.032),vec2(.082,.06),3.7);
        inner=roll(inner,vec2(.122,-.04),vec2(.078,.057),-4.4);
        vec2 spiral=rot(5.6*exp2(-1.48*radius*radius))*(inner/axis);
        float plume=dust(spiral*vec2(2.2,4.3));
        red=.56+.32*tracer+.18*h+.46*plume+.085*spiral.y-.31*bell(radius*3.7);
        vec3 eye=mix(vec3(.23,.031,.014),vec3(1.32,.39,.12),smoothstep(.02,.98,red));
        col=mix(col,eye,storm);
    }
    col=mix(col,vec3(1.,.93,.81),convection*(.08+.21*ring-.045*storm)*smoothstep(-.6,.45,h+.65*tracer));
    col*=exp2(.52*h+.37*tracer+.14*clouds+.085*fine);
    
    // Thin high cloud above the darker, deeper belts.
    float caps=0.;
    if(q.y>.2 && q.x<-.06) caps=bell(length((mix(q,p,.62)-vec2(-.425,.354))/vec2(.044,.028)))+
               bell(length((mix(q,p,.55)-vec2(-.2,.33))/vec2(.026,.018)));
    col=mix(col,vec3(1.13,1.06,.92)*exp2(.36*h+.2*clouds),smoothstep(.08,.87,caps));
    if(uOpen>.0)col=mix(col,mix(vec3(.026,.007,.085),vec3(1.,.58,.14),(1.-smoothstep(-1.2,.75,mix(layer,red+.5,storm)+.6*caps+.22*clouds))),uOpen);
    vec3 sun=normalize(vec3(-.72,.44,.82));
    if(uLightMode==2)sun=normalize(vec3(.9,.35,.19));
    if(uLightMode==3)sun=normalize(vec3(-.24,-.84,-.16));
    float mu=dot(vec3(disk,z),sun);
    float slope=dot(vec2(dFdx(h),dFdy(h)),sun.xy);
    float light=.048+1.05*smoothstep(-.26,1.,mu);
    if(uLightMode==1)light=.66;
    light*=exp2(clamp(slope,-.38,.38)*.74);
    col*=light*mix(vec3(.62,.78,1.),vec3(1.,.95,.86),smoothstep(-.2,.4,mu));
    col+=vec3(.09,.17,.29)*((1.-z)*(1.-z)*(.35+light)+.012);
    col=sqrt(aces(col));
    if(uLightMode==1)col=vec3(dot(col,vec3(.2126,.7152,.0722)));
    fragColor=vec4(col,1.);
}
