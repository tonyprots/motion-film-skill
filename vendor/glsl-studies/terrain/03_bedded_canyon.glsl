#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-03-bedded-canyon
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Differential erosion: Colorado-Plateau bedded sandstone canyon with desert varnish & jointing.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uView, uLight, uDebug;
uniform float uSlide;    // lateral camera translation in metres
uniform bool uReference; // finer primary traversal for intersection checks
uniform vec3 uEye, uTarget;
out vec4 fragColor;

float sat(float x) { return clamp(x, 0., 1.); }
float band(float a, float b, float x) { return smoothstep(a, b, x); }

float hash(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.x + a.y) * a.z);
}
float n(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
const mat2 R = mat2(.8, .6, -.6, .8);
float fb(vec2 p) {
  return .54 * n(p) + .27 * n(R * p * 2.03 + 17.) + .13 * n(p * 4.19 - 8.) +
         .06 * n(R * p * 8.37);
}
float ridge(vec2 p) { return 1. - abs(2. * fb(p) - 1.); }

uniform float uTime;
uniform int uCamMode, uLightMode;
const float FAR=2400.;
float trunk(float z){return 54.*sin(z*.012)+23.*sin(z*.025+.8);}
float bed(vec2 q){return .028*q.x+2.3*sin(.013*q.y);}
float cleft(float x){return abs(2.*x-1.);}
float broken(vec3 p){
    vec2 a=vec2(p.x+.54*p.z,p.y-.21*p.z);
    vec2 b=vec2(p.z-.64*p.x,p.y+.38*p.x);
    return n(a)+n(b)-1.;
}
// Broken talus in fans and low vegetation on damp alluvial shelves.
vec2 bankCover(vec2 q,float d){
    float fan=band(.38,.74,n(q*.081+7.))*band(10.,22.,d);
    float rubble=band(.46,.89,n(q*.69)+.21*n(q*2.1))*fan;
    float grove=band(.38,.64,n(q*.113))*band(15.,20.,d)*(1.-band(21.,31.,d));
    float crown=band(.49,.81,n(R*q*.56)+.24*n(q*2.))*grove;
    return vec2(rubble,crown);
}
// Tilted blocks partly buried in fan sediment. Keep all corners inside the cell.
float slab(vec2 q,float size){
    vec2 id=floor(q/size);
    float seed=hash(id+16.);
    vec2 a=fract(q/size)-.5+.09*(vec2(hash(id),hash(id+9.))-.5);
    float theta=3.1*seed;
    vec2 u=vec2(cos(theta),sin(theta));
    a=vec2(dot(a,u),dot(a,vec2(-u.y,u.x)));
    float edge=min(.32-abs(a.x),(.11+.109*seed)-abs(a.y));
    edge=min(edge,.42-abs(a.x+.93*a.y));
    return size*max(0.,min(3.*edge,.13+.14*seed+.34*a.x))*band(.24,.72,seed);
}
float shore(vec2 q){
    float x=q.x-trunk(q.y);
    float bend=sin(q.y*.012)+1.8*sin(q.y*.025+.8);
    float bar=length(vec2(x+clamp(3.*bend,-1.,1.)*10.,(q.y-32.)*.26));
    float shoal=length(vec2(x-6.6+.14*(q.y+12.)+1.1*n(.28*q),(q.y+12.)*.35));
    float cobbles=band(6.,13.,abs(x))*band(.28,.66,n(q*.099+4.))
                 *(slab(q*.91,4.6)+.82*slab(R*q,2.2));
    float base=.23*(abs(x)-19.-3.*sin(.064*q.y))+1.64*n(.082*q+14.)+.61*n(.18*q)+.19*n(.63*q)+.11*n(q*2.3)
         +2.14*(1.-band(0.,10.,bar))+cobbles;
    float gravel=.19+.24*n(q*.44)+.28*slab(q,2.5);
    return max(base,gravel-.12*shoal-.029*shoal*shoal+.21*(n(q*.16)-.5));
}
float rock(vec3 p){
    vec2 q=p.xz;
    float y=p.y-.005*p.z;
    float h=y-bed(q);
    float d=abs(p.x-trunk(p.z));
    float floorD=y-7.;
    if(d<57. && y<55.)floorD=y-mix(min(7.,shore(q)),7.,band(35.,56.,d));
    if(y<55. && d<55.){
        vec2 cover=bankCover(q,d);
        floorD-=(1.-band(35.,55.,d))*(1.26*cover.x+1.58*cover.y);
    }
    float broad=n(.014*q+15.);
    float g=n(R*q*.043+8.);
    // Persistent joint corridors cut across successive beds.
    float fracture=cleft(n(vec2(p.z+.38*p.x,p.x-.27*p.z)*.087));
    float small=n(q*.82);
    float erosion=36.*broad+17.*g+(2.+5.*broad)*band(.0,.47,fracture)+2.9*n(q*.31)
        +1.1*small+.48*n(R*q*1.93);
    float fluting=band(.47,.81,n(vec2(.141*p.z-.082*p.x,.043*p.x)));
    erosion+=(2.+7.*g)*fluting*band(34.,83.,h);
    h+=1.45*g+.93*small+1.3*n(q*.184);
    float friable=n(.011*q+8.)+.24*g;
    float radius=12.+.124*y+min(27.,max(y,0.)*1.38)
        +10.*band(24.,32.,h)+3.*band(38.,39.,h)
        +(5.+24.*friable)*band(46.,63.,h)+(1.+9.*g)*band(65.,69.,h)
        +1.2*band(74.,74.8,h)+.45*band(81.,81.5,h)
        +2.3*g*band(88.,90.,h)+.75*band(97.,97.3,h)
        +(9.+16.*broad)*band(98.,114.,h)+4.*band(116.,118.,h);
    // Maintain a through channel even at the narrowest spur.
    // Tributaries following intersecting joint sets, hanging above the river.
    float east=p.x-trunk(p.z);
    float fork=abs(p.z-58.-.33*p.x+15.*abs(.018*p.x-2.6))*.91+.23*abs(east)+9.;
    float slot=abs(p.z-231.+.57*p.x)*.86+.32*abs(east)+32.;
    float west=abs(p.z-65.+.48*p.x)+.34*abs(east)+7.;
    float wash=abs(p.x-32.-.28*(p.z-205.)+11.*abs(p.z*.021-5.))*.84
               +.16*abs(p.z-185.)+29.;
    float drainage=min(d,min(wash,east>0.?min(fork,slot):west));
    // Irregular hard ribs survive between softer intervals.
    float spall=n(.051*q+5.);
    radius+=2.9*spall*band(71.,73.,h)+4.1*(1.-spall)*band(84.,90.,h);
    radius+=2.4*band(.37,.67,g)*band(58.,59.,h);
    float shelf=max(radius+erosion-23.,16.+.34*y)-drainage;
    float remnant=n(.006*q+11.)+.13*n(.021*R*q)+.009*g;
    vec2 b=q-vec2(159.,284.);
    float spur=max(abs(b.x+.32*b.y)-42.,abs(b.y-.19*b.x)-58.);
    float fault=abs(p.x-94.-.21*(p.z-220.)+13.*broad)+max(0.,175.-p.z);
    shelf=max(shelf,.71*radius-37.-fault+1.18*erosion+7.*broad);
    shelf+=band(34.,84.,y)*(24.*(n(q*.018+3.)-.5)+8.*g);
    shelf+=band(62.,72.,h)*band(.39,.65,broad)*14.;
    float notch=abs(b.x-11.+.23*b.y)+.28*abs(b.y+12.);
    float crown=spur+erosion*.62-40.+.12*y+15.*band(48.,65.,h)
              +13.*band(101.,112.,h)+6.*g+2.*band(134.,137.,h);
    crown=max(crown,.29*(h-113.)-notch+7.*g);
    float rim=y-112.-21.*remnant-4.*g-.61*small-1.32*n(q*.178);
    float retreat=76.*(.49-remnant)+.42*(radius-64.)+erosion*.53-14.;
    shelf=max(shelf,max(min(retreat, (y-65.)*.72+.42*p.z),rim));
    if(y<55. && d>15.){
        float fan=band(17.,43.,d);
        float runout=max(0.,min(d,drainage+15.)-18.);
        float talus=min(12.+20.*broad,runout*(.18+.28*broad)+g*7.+3.*n(q*.14));
        float debris=(slab(R*q,10.)+slab(q+12.,4.3)+1.22*small)*band(.23,.6,g);
        floorD-=fan*(talus+debris)*.78;
    }
    return min(floorD,min(shelf,max(crown,y-145.-5.*g-small-17.*band(-12.,3.,-b.x+.14*b.y))));
}
float cirrus(vec2 q) {
  q+=vec2(.89,.44)*fb(q*1.5);
  return .54*fb(q*.74)+.28*fb(q*2.8)+.18*fb(q*9.5);
}
vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  vec3 zenith = vec3(.012, .135, .34);
  vec3 horizon = mix(vec3(.72, .74, .78), vec3(.92, .76, .58), pow(s, 2.5));
  vec3 c = mix(horizon, zenith, pow(sat(y), .19));
  c += vec3(.45, .28, .12) * pow(s, 7.) * (1. - .55 * sat(y));
  vec2 q = v.xz / (y + .055);
  q = R * q * vec2(.68, 1.42) + vec2(12., 9.);
  q*=vec2(.94,.81);
  float wind=fract(uTime/3.);
  vec2 flow=vec2(.092,.016);
  float cloud=mix(cirrus(q-flow*wind),cirrus(q-flow*fract(wind+.5)),
                  .5+.5*cos(6.2831853*wind));
  float vapor=band(.48,.75,cloud)*band(.01,.16,y);
  vec3 cCol = mix(vec3(.68, .66, .68), vec3(1.16, 1.04, .88), band(.50, .70, cloud) * (.55 + .45 * pow(s, 2.)));
  c = mix(c, cCol, vapor * .72);
  c += vec3(.60, .40, .18) * pow(s, 28.) + vec3(3.0, 2.4, 1.6) * band(.99965, .99995, s);
  return c;
}

vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  return clamp(m2 * (a / b), 0., 1.);
}

vec3 normalAt(vec3 p,float e){
    vec2 k=vec2(1.,-1.);
    vec3 grad=k.xyy*rock(p+k.xyy*e)+k.yyx*rock(p+k.yyx*e)
                   +k.yxy*rock(p+k.yxy*e)+k.xxx*rock(p+k.xxx*e);
    return dot(grad,grad)>1.e-14?normalize(grad):vec3(0,1,0);
}
float shadow(vec3 p,vec3 s){
    float vis=1., t=.24;
    for(int i=0;i<380;i++){
        vec3 q=p+t*s;
        if(q.y-.005*q.z>169.)break;
        float d=rock(q);
        vis=min(vis,band(-.04,.044,d/t));
        if(vis<.001)break;
        t+=max(.056+.008*t,.17*d);
    }
    return vis;
}
float relief(vec3 p){
    float z=p.y-.005*p.z-bed(p.xz);
    float a=p.z+.42*p.x;
    float f=broken(p*4.4);
    return .24*broken(p*vec3(1.31,.78,1.31))+.29*n(vec2(a*.22,z*1.72))
        +.053*f+.019*broken(p*13.)+.08*n(vec2(a*1.08,z*7.8+.52*f))
        -.095*max(0.,1.-5.*cleft(n(vec2(p.z-.44*p.x,z*.31)*1.32+.1*f)));
}
vec3 stone(vec3 p,inout vec3 N,float px){
    float z=p.y-.005*p.z-bed(p.xz);
    float a=p.z+.47*p.x;
    vec2 uv=vec2(a,z);
    float grain=broken(p*6.)*(1.-.74*band(.08,.42,px))+.55*broken(p*18.)*(1.-band(.03,.19,px));
    float seep=fb(uv*vec2(.28,.024))+.13*fb(uv*vec2(2.,.16))+.061*grain;
    float w=z+1.3*fb(uv*.065)+.09*grain;
    float s=fb(vec2(.024*a,w*.56));
    s=mix(s,.5,.57*band(.24,.92,px));
    float facies=fb(.017*p.xz+8.);
    float buff=band(45.,57.,w)*(1.-band(60.,71.,w))*(.11+.83*band(.28,.75,facies))
              +(.41+.41*facies)*band(100.,116.,w);
    vec3 col=mix(vec3(.317,.112,.063),vec3(.61,.274,.13),buff);
    float lamina=n(vec2(a*.34,w*3.3+1.4*fb(uv*.28)));
    col*=.23+.97*s+.38*mix(lamina,.5,band(.09,.42,px))+.29*grain;
    col=mix(col,vec3(.042,.018,.019),band(.51,.87,seep)*(.34+.59*facies)*(1.-band(.35,.8,N.y)));
    vec3 sand=vec3(.48,.235,.113)*(.22+fb(p.xz*.64)+.46*grain);
    float bank=p.y-.005*p.z;
    vec2 cover=bankCover(p.xz,abs(p.x-trunk(p.z)));

    float scrub=band(.035,.48,cover.y)*band(.22,1.1,bank)*(1.-band(4.,7.,bank));
    col=mix(col,sand,band(.61,.91,N.y));
    col=mix(col,vec3(.073,.078,.028)*(.86+grain+.5*n(p.xz*1.7)),scrub);
    float e=max(.023,px*.69);
    vec2 k=vec2(1.,-1.);
    vec3 grad=(k.xyy*relief(p+k.xyy*e)+k.yyx*relief(p+k.yyx*e)
              +k.yxy*relief(p+k.yxy*e)+k.xxx*relief(p+k.xxx*e))/(4.*e);
    N=normalize(N-.61*(grad-N*dot(N,grad)));
    col=mix(col,vec3(.62,.408,.232)*(.87+.28*grain),.79*band(.26,.78,n(.093*p.xz))*(1.-band(.25,1.3,bank)));
    col*=.39+.61*band(.06,.5,bank);
    return max(col,.005);
}
vec3 river(vec3 p,vec3 v,vec3 sun,float vis){
    vec2 q=p.xz;
    // Two periodic travelling scales, advected down the channel (-Z).
    float phase=6.2831853*fract(uTime/3.);
    float across=q.x-trunk(q.y);
    float t0=fract(uTime/3.), t1=fract(t0+.5);
    float speed=mix(5.2,1.9,band(2.,15.,abs(across)));
    vec2 channel=vec2(across,q.y)+.46*vec2(fb(q*.26),fb(q*.32+4.));
    vec2 scale=vec2(.51,.84);
    float wave=mix(fb((channel+vec2(0,speed*t0))*scale),
                   fb((channel+vec2(0,speed*t1))*scale),.5+.5*cos(phase))-.5;
    wave+=.055*sin(phase+q.y*2.3+fb(q)*4.);
    vec3 ray=reflect(v,normalize(vec3(.27*wave,1.,.235*wave+.027*sin(q.y*3.4+2.*phase+across))));
    vec3 c=sky(ray,sun);
    float t=.22;
    for(int j=0;j<260;j++){
        vec3 a=p+ray*t;
        if(a.y-.005*a.z>170.)break;
        float d=rock(a);
        if(d<.06){
            vec3 N=normalAt(a,.48);
            c=vec3(.33,.113,.061)*(.39+1.5*max(dot(N,sun),0.)*shadow(a+N*.26,sun));
            break;
        }
        t+=max(.2,.25*d);
    }
    float depth=max(0.,rock(p));
    float ripple=band(.125,.315,wave)*(1.-band(.35,2.6,depth));
    vec3 body=mix(vec3(.021,.078,.064),vec3(.18,.139,.081),exp(-depth*1.67));
    float foam=band(.16,.34,wave+.11*n(channel*.42))*(.19+.81*ripple);
    return body*(.62+vis)*(1.+.76*wave)+foam*vec3(.28,.34,.31)
         +c*(.22+.65*pow(1.-sat(-v.y),4.))+.085*vec3(.78,.89,1.)*ripple;
}
vec3 sampleCanyon(vec2 pixel){
    vec3 eye=vec3(-60,97,-168), look=vec3(33,47,98);
    if(uView==1){eye=vec3(-42,40.44,-105);look=vec3(-85,112.83,-10);}
    if(uView==2){eye=vec3(71,154,357);look=vec3(-63,64.,35);}
    if(uCamMode==1){eye=vec3(-25,75,-86);look=vec3(80,69,-57);}
    if(length(uEye-uTarget)>.001){eye=uEye;look=uTarget;}
    vec3 f=normalize(look-eye),r=normalize(cross(abs(f.y)>.999?vec3(0,0,1):vec3(0,1,0),f));
    eye+=uSlide*r;
    vec2 uv=(2.*pixel-uResolution)/uResolution.y;
    vec3 v=normalize(f+(uCamMode==1?.32:.49)*(uv.x*r+uv.y*cross(f,r)));
    vec3 sun=vec3(-.91,.69,-.31);
    if(uLight==1||uLightMode==1)sun=vec3(.32,.94,-.34);
    if(uLight==2||uLightMode==2)sun=vec3(.84,.17,.38);
    if(uLightMode==3)sun=vec3(-.16,.36,.96);
    sun=normalize(sun);
    float t=0.,lo=0.;
    int steps=0;
    bool hit=false;
    float slope=v.y-.005*v.z;
    for(int i=0;i<1500;i++){
        steps=i;
        vec3 p=eye+t*v;
        if(t>FAR||(p.y-.005*p.z>169.&&slope>=0.))break;
        float d=min(rock(p),p.y-.005*p.z);
        if(d<=0.){hit=true;break;}
        lo=t;
        t+=max(.018+t*.00027,min(24.,d*.19))*(uReference?.5:1.);
    }
    vec3 color=sky(v,sun);
    if(hit){
        for(int j=0;j<10;j++){
            float m=.5*(lo+t);
            vec3 p=eye+m*v;
            if(min(rock(p),p.y-.005*p.z)>0.)lo=m;else t=m;
        }
        vec3 p=eye+t*v;
        float px=t/uResolution.y;
        bool water=rock(p)>0.;
        vec3 N=water?vec3(0,1,0):normalAt(p,max(.032,px*.56));
        float ao=1.;
        for(int j=1;j<=5;j++){
            float s=.12*exp2(1.48*float(j));
            ao-=.145*(1.-sat(rock(p+N*s)/s));
        }
        float vis=shadow(p+N*.115,sun);
        vec3 albedo=stone(p,N,px);
        vec3 indirect=vec3(.24,.38,.64)*(.39+.61*N.y)+vec3(.28,.096,.043)*(.65-.5*N.y);
        color=albedo*(indirect*ao*ao+vec3(2.4,1.61,1.03)*vis*max(0.,dot(N,sun)));
        if(water)color=river(p,v,sun,vis);
        color=mix(color,vec3(.48,.526,.64),1.-exp(-pow(t*.001,1.55)*.82));
        color=mix(color,sky(v,sun),band(900.,2100.,t));
        if(uDebug==1)color=.5+.5*N;
        if(uDebug==2)color=vec3(float(steps)/1500.,0,t/FAR);
    }else if(uDebug==2)color=vec3(0);
    if(uDebug==0)color=aces(color);
    if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
    return pow(max(color,0.),vec3(1./2.2));
}
void main(){
    vec2 p=gl_FragCoord.xy;
    vec2 offset=vec2(.23,-.21);
    fragColor=vec4(.5*(sampleCanyon(p+offset)+sampleCanyon(p-offset)),1.);
}
