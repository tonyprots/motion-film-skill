#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-06-tower-karst
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Guilin-style subtropical tower karst rising from humid valley mist and lowland groves.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uView, uLight, uDebug;
uniform float uSlide;    // lateral camera translation in metres
uniform bool uReference; // finer primary traversal for intersection checks
uniform vec3 uEye, uTarget;
out vec4 fragColor;

float sat(float x) { return clamp(x, 0., 1.); }
float sq(float a) { return a * a; }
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
const float FAR=2650.;
float volume(vec3 p){
    vec3 i=floor(p), f=fract(p);
    f=f*f*(3.-2.*f);
    vec2 k=i.xz+vec2(31.,17.)*i.y;
    vec2 j=k+vec2(31.,17.);
    return mix(mix(mix(hash(k),hash(k+vec2(1,0)),f.x),mix(hash(k+vec2(0,1)),hash(k+1.),f.x),f.z),
               mix(mix(hash(j),hash(j+vec2(1,0)),f.x),mix(hash(j+vec2(0,1)),hash(j+1.),f.x),f.z),f.y);
}
float crowns(vec3 p){
    return .44*volume(p*.31)+.29*volume(p*.72)+.17*volume(p*1.71)+.10*volume(p*3.63);
}
float channel(vec2 q){
    return abs(q.x-38.*sin(.021*q.y+.1)-.08*q.y)-24.-4.*sin(.043*q.y);
}
// Truncated limestone cores. Progressive lateral loss above the water
// table, with faster breakup along the exposed summit joints.
float core(vec3 p, vec4 site){
    float h=p.y/site.w;
    vec2 q=p.xz-site.xy;
    float bound=max(length(q)*.76-site.z-.12*abs(p.y),p.y-site.w-56.);
    if(bound>52.)return bound;
    float maturity=hash(site.xy);
    q+=vec2(.12,-.07)*p.y*(2.*maturity-1.);
    q=R*q*vec2(.78+.44*maturity,1.16-.25*maturity);
    float lip=.48+.39*maturity;
    float r=site.z*(1.-(.12+.17*maturity)*h-.44*sq(max(0.,h-lip)/(1.-lip)));
    float notch=band(180.,310.,length(site.xy))*band(.3,.72,n(q*.04+site.xy));
    float top=p.y-site.w+18.*notch+(.58*maturity-.1)*q.x+.14*q.y+10.*(n(.085*q)-.5)+2.9*(n(.49*q)-.5);
    float side=length(q)-r;
    return max(side,top)+.22*max(0.,14.-abs(side-top));
}
// Overlapping paraboloid crowns rise from a continuous understory.
float grove(vec2 q){
    vec2 a=R*q/4.7;
    vec2 b=floor(a);
    float h=0.;
    for(int i=0;i<9;i++){
        vec2 k=b+vec2(i%3,i/3)-1.;
        vec2 d=a-k-.12-.76*vec2(hash(k-8.),hash(k+49.));
        float age=hash(k+71.);
        d.x*=.84+.34*hash(k+32.);
        float shade=n(k*.39);
        d.y*=.68+.62*shade;
        float width=.31+.34*age+.26*shade;
        h=max(h,(1.+3.*age+4.8*shade)*sqrt(sat(1.-dot(d,d)/(width*width))));
    }
    return h;
}
// Point bars on the inside of the two bends, exposed at low water.
float bar(vec2 q){
    float a=length(vec2((q.x-14.+.47*(q.y-173.))/11.5,(q.y-173.)/31.));
    float b=length((q-vec2(15.,81.))/vec2(13.,21.));
    return .94-1.36*min(a,b)+.54*(n(q*.24)-.5)+.19*(n(q*1.14)-.5);
}
float field(vec3 p){
    vec2 q=p.xz;
    float bank=channel(q)+5.*(n(q*.08)-.5)+1.4*(n(q*.43)-.5);
    float d=300.;
    if(p.z>-320. && abs(p.x)<480.){
        d=core(p,vec4(-93,36,57,144));
        d=min(d,core(p,vec4(-56,44,32,79)));
        d=min(d,core(p,vec4(-132,70,37,113)));
        d=min(d,core(p,vec4(123,93,52,61)));
        d=min(d,core(p,vec4(163,59,56,114)));
        d=min(d,core(p,vec4(89,-143,45,61)));
        d=min(d,core(p,vec4(116,-78,33,93)));
        d=min(d,core(p,vec4(-170,-149,73,127)));
        d=min(d,core(p,vec4(-140,245,60,52)));
        d=min(d,core(p,vec4(158,238,66,48)));
    }
    if(p.z< -40. || abs(p.x)>190. || p.z>300.){
        vec2 base=floor(q/158.)-1.;
        for(int i=0;i<9;i++){
            vec2 k=base+vec2(i%3,i/3)+.5;
            if(k.y> -1.5 && k.y<3. && abs(k.x)<1.9)continue;
            vec2 c=(k+.78*(vec2(hash(k),hash(k+18.))-.5))*158.;
            d=min(d,core(p,vec4(c,28.+hash(k-7.)*53.,37.+(80.+70.*n(k*.61))*hash(k+54.))));
        }
    }
    // Talus aprons and solution flutes.
    d-=.95*max(0.,23.-p.y);
    if(d<48.){
        vec2 a=R*q+vec2(.09,-.05)*p.y;
        float bed=p.y+.14*q.x+.073*q.y+2.*n(q*.09);
        float soft=volume(vec3(q*.026,bed*.115));
        float fracture=volume(vec3(a*.091,p.y*.019));
        float weather=1.-.67*band(160.,340.,length(q));
        d+=weather*(16.*(n(a*.032)-.5)+9.*(fracture-.5)
          +3.3*(band(.32,.71,soft)-.5)
          +3.7*(volume(vec3(a*.26,p.y*.082))-.5)
          +1.5*(volume(vec3(q*.29,bed*.55))-.5));
        // Relict solution bench below the resistant cap
        d-=weather*6.*(1.-band(44.,52.,bed))*band(.26,.62,n(q*.018));
        d+=weather*3.*exp(-sq((bed-39.)/3.8))*band(.33,.61,fracture);
    }
    float forest=.56+3.6*n(q*.038)+1.3*n(R*q*.17);
    if(p.y<31. && bank> -5.){
        forest+=grove(q)*band(1.,17.,bank+9.*(n(q*.071)-.5));
    }
    float floorGap=p.y-mix(-4.,forest,band(-6.,19.,bank+4.*(n(q*.14)-.5)));
    // Dissolution at the wet margin, rubble on the slope above it.
    float cut=-bank+2.-.29*max(p.y,0.)+4.*(volume(p*vec3(.13,.065,.13))-.5);
    d=max(d,cut-45.*band(105.,235.,-p.z));
    float gap=min(floorGap,d);
    // Low wind-pruned shrubs break up summit ridges.
    if(p.y>66. && gap<4. && length(q)<240.){
        float scrub=band(.31,.72,n(q*.078+5.))*band(66.,111.,p.y);
        gap-=scrub*band(0.,5.,grove(q))*(1.2+1.4*n(q*.58));
    }
    float cover=max(1.-band(16.,42.,p.y),band(.47,.79,n(q*.033+p.y*.017)+.004*(p.y-70.)));
    if(gap<6.)gap-=(crowns(p)-.5)*mix(.48,4.65,cover)*(1.-.51*band(45.,100.,p.y))*band(-3.,8.,bank+p.y*.4);
    if(p.y<8.){
        float sediment=bar(q);
        vec2 fracture=R*q+vec2(n(.37*q),n(.26*q-8.))*1.9;
        float block=band(.5,.83,n(fracture*.39))*band(.38,.7,n(q*.07));
        block+=.37*band(.55,.89,n(q*1.27));
        float gravel=sediment+1.19*block;
        float bankShelf=.33*bank-.51+1.8*block+2.4*(n(q*.087)-.5);
        gravel=max(gravel,min(2.45+1.7*n(q*.47)+block,bankShelf));
        gap=min(gap,p.y-gravel);
    }
    return gap;
}
float trace(vec3 ro,vec3 rd,float endT,out float count,bool reflection){
    float t=0.,lo=0.;
    count=0.;
    for(int i=0;i<820;i++){
        count=float(i);
        vec3 p=ro+rd*t;
        if(t>endT || (p.y>215. && rd.y>=0.))break;
        float g=field(p);
        if(g<0.){
            for(int j=0;j<6;j++){
                float m=(lo+t)*.5;
                if(field(ro+rd*m)>0.)lo=m;else t=m;
            }
            return t;
        }
        lo=t;
        t+=max(max(.055,t*.00046)*(reflection?2.:1.),g*(p.y<24.?.205:.34))*(uReference?.54:1.);
    }
    return FAR;
}
vec3 normalAt(vec3 p,float e){
    vec2 k=vec2(1,-1);
    return normalize(k.xyy*field(p+k.xyy*e)+k.yyx*field(p+k.yyx*e)
                   + k.yxy*field(p+k.yxy*e)+k.xxx*field(p+k.xxx*e)+vec3(0,.00001,0));
}
float shadow(vec3 p,vec3 l){
    float t=.7,s=1.;
    for(int i=0;i<60;i++){
        float d=field(p+l*t);
        s=min(s,sat(.5+d/(.25+.055*t)));
        if(s<.01||t>580.)break;
        t+=max(d*.55,.38+.08*t);
    }
    return s;
}
// Two overlapping parcels maintain forward transport across the seam.
float advect(vec2 p,vec2 travel){
    float a=fract(uTime/3.), b=fract(a+.5);
    return mix(n(p-travel*a),n(p-travel*b),.5+.5*cos(6.2831853*a));
}
vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  // Humid subtropical golden-morning Guangxi sky
  vec3 zenith = vec3(.048, .197, .41);
  vec3 horizon = mix(vec3(1.51, 1.32, 1.07), vec3(.98, .85, .66), pow(s, 2.5));
  vec3 c = mix(horizon, zenith, pow(sat(y), .235));
  c += vec3(.50, .34, .16) * pow(s, 6.) * (1. - .55 * sat(y));
  vec2 q = v.xz / (y + .055);
  q = R * q * vec2(2.94, 2.21) + vec2(23., 8.);
  vec2 wind=vec2(.28,.076);
  q+=.38*vec2(fb(q*2.),fb(q*2.+3.));
  float cloud=.43*advect(q*.74,wind*.74)+.27*advect(q*1.58,wind*1.58)+
              .15*advect(q*3.1,wind*3.1)+.10*advect(q*7.8,wind*7.8)+.05*advect(q*15.,wind*15.);
  float vapor = band(.34, .74, cloud) * band(.01, .16, y);
  vec3 cDark = mix(vec3(.31, .41, .55), vec3(.78, .72, .64), pow(s, 2.5));
  vec3 cLit = vec3(1.73, 1.32, .9);
  c = mix(c, mix(cDark, cLit, band(.46, .68, cloud) * (.55 + .45 * pow(s, 2.))), vapor * .74);
  c += vec3(.62, .44, .22) * pow(s, 26.) + vec3(3.0, 2.4, 1.7) * band(.99965, .99995, s);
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

vec3 atmosphere(vec3 col, vec3 p, vec3 v, vec3 sun,float t){
    float forward=pow(sat(dot(v,sun)),4.);
    vec3 fog=mix(vec3(.31,.51,.64),vec3(1.55,1.03,.58),forward);
    float mist=exp(-max(p.y-8.,0.)*.041)*band(190.,660.,t)*(.11+1.75*fb(p.xz*.011));
    float shaft=band(-.3,.35,dot(v.xz,sun.xz)-.46)*band(215.,600.,t);
    fog+=vec3(.65,.31,.08)*shaft;
    float tau=pow(t*.00151,2.76)+mist;
    float wisp=advect(p.xz*.028,vec2(.24,.037));
    tau+=band(235.,540.,t)*exp(-sq((p.y-24.-15.*wisp)/12.))*.53*band(.23,.74,wisp);
    fog+=vec3(.30,.17,.056)*shaft*band(.02,.22,v.y);
    return mix(col,fog,1.-exp(-tau));
}
vec3 land(vec3 p,vec3 v,vec3 l,float t,float px,out vec3 N){
    N=normalAt(p,max(.14,px*.73));
    vec3 large=normalAt(p,2.1);
    vec2 q=p.xz;
    float gust=sin(6.2831853*fract(uTime/3.)+.32*p.x+.21*p.z);
    vec3 sprig=p+vec3(.057,.013,.027)*gust;
    float leaf=crowns(p);
    float joint=volume(p*vec3(.34,.056,.34));
    float drainage=fb(q*.168+p.y*vec2(.012,-.007));
    float biome=fb(q*.047+vec2(.018,-.05)*p.y);
    float green=max(1.-band(13.,31.,p.y+18.*(biome-.5)),
        band(.12,.42,large.y+.68*(biome-.5)+.32*(leaf-.5)+.2*(joint-.5)));
    float resolved=1.-band(.12,.45,px);
    float chip=mix(.5,volume(p*2.8),resolved);
    float twigs=volume(p*4.3+2.)-.5;
    float rind=volume(p*vec3(5.2,.54,5.2))-.5;
    float spray=volume(p*1.5)+.53*(chip-.5);
    float flutes=.46*fb(q*.55+p.y*.028)+.54*volume(p*vec3(1.3,.12,1.3));
    // Fine fracture planes dip across the runoff channels.
    float seam=abs(volume(vec3(q*.16,p.y*1.17+q.x*.13+q.y*.23))-.50);
    float crack=(1.-band(.012,.083,seam))*band(.38,.68,joint)*(1.-band(.14,.56,px));
    float bed=volume(p*vec3(.32,.9,.32));
    float cluster=band(.2,.8,spray);
    green=band(.15,.8,green+.76*(leaf-.5)+.47*(spray-.5));
    vec3 fine=vec3(volume(sprig*1.7+15.),chip,volume(sprig*1.7-15.))-.5;
    N=normalize(N+mix(vec3(chip,bed,joint)-.5,fine,green)*(.23+.89*green)*(1.-band(.22,.85,px)));
    vec3 stone=mix(vec3(.048,.048,.045),vec3(.63,.56,.466),
        band(.26,.75,mix(flutes,drainage,.56)+.29*(joint-.5)+.21*(bed-.5)+.115*(chip-.5)));
    float streak=volume(vec3((q+.27*bed)*1.87,.078*p.y));
    float wet=band(.43,.71,drainage+.18*(streak-.5)+.26*(joint-.5));
    stone*=mix(vec3(1.09,1.08,1.03),vec3(.42,.48,.51),wet);
    stone*=(1.-.48*crack)*(1.+resolved*(.44*rind+.21*twigs));
    vec3 canopy=mix(vec3(.009,.038,.024),vec3(.114,.191,.047),band(.25,.81,biome*.47+leaf*.53+.14*(spray-.5)));
    canopy*=1.+resolved*.89*twigs;
    float scatter=band(.34,.66,volume(p*vec3(.64,.96,.64))+.28*(spray-.5));
    canopy*=mix(.73,1.23,scatter);
    float cohort=band(.23,.74,n(q*.063+7.)+.33*(leaf-.5));
    canopy*=mix(vec3(.63,.82,.99),vec3(1.31,1.07,.82),cohort);
    vec3 base=mix(stone,canopy,green)*mix(.9,1.1,cluster)*mix(1.,.68+.58*cluster,green);
    float occlusion=.38+.62*sat(.35+.24*field(p+large*4.));
    if(p.y<21.){
        float top=band(0.,5.,grove(q));
        occlusion*=mix(.63+.64*top,1.,band(13.,21.,p.y));
    }
    if(p.y<3.){
        float exposed=1.-band(.24,2.65,p.y+3.8*(n(q*.136)-.5)+1.35*(chip-.5));
        vec3 silt=mix(vec3(.10,.078,.05),vec3(.47,.38,.24),band(0.,.55,p.y));
        base=mix(base,mix(vec3(.11,.115,.105),silt,sat(large.y))* (.67+.65*chip),exposed);
    }
    float aspect=.5+.5*large.x;
    base*=mix(vec3(1),mix(vec3(.68,.93,1.06),vec3(1.17,1.03,.83),aspect),green);
    float vis=shadow(p+large*.29,l);
    float bounce=green*band(.08,.83,large.y)*sat(.5+.5*dot(large,l));
    base+=vec3(.008,.013,.004)*bounce;
    float nd=sat(dot(l,normalize(mix(N,large,.37*(1.-green))))*.86+.14*green);
    vec3 ambient=vec3(.36,.475,.59)*(.68+.32*N.y)*occlusion;
    vec3 light=vec3(3.87,2.57,1.48)*vis*(nd+.12*green);
    vec3 lit=base*(ambient+light);
    // Suspended root bundles. Search the air in front of a recess for
    // columns attached to a solid ledge above, tapering to the free end.
    if(p.y>3. && p.y<126. && large.y<.52 && px<.39){
        for(int i=1;i<=8;i++){
            vec3 a=p-v*(.37*float(i));
            float lengthRoot=(2.+5.2*n(a.xz*1.1))*band(.34,.76,n(a.xz*.27));
            float strand=n(a.xz*2.67+.11*sin(a.y*1.4+a.x));
            if(lengthRoot>1. && strand>.64){
                float roof=field(a+vec3(0,lengthRoot,0));
                float cling=band(.64,.88,strand)*band(0.,1.3,-roof);
                lit=mix(lit,vec3(.021,.032,.013)*(.88+spray+vis*nd*2.),cling*.51);
            }
        }
    }
    return atmosphere(lit,p,v,l,t);
}
vec3 render(vec2 samplePos){
    float phase=6.2831853*fract(uTime/3.);
    vec3 ro=vec3(-3,56,336),target=vec3(-7,52,0);
    float lens=.402;
    if(uCamMode==1){target=vec3(-60,103,75);lens=.187;}
    if(uView==1){ro=vec3(44,19,117);target=vec3(-83,73,38);lens=.51;}
    if(uView==2){ro=vec3(-36,84,-135);target=vec3(0,51,80);}
    if(length(uEye-uTarget)>.001){ro=uEye;target=uTarget;lens=.5;}

    vec3 f=normalize(target-ro);
    vec3 r=normalize(cross(abs(f.y)>.999?vec3(0,0,1):vec3(0,1,0),f));
    ro+=r*uSlide;
    vec2 uv=(2.*samplePos-uResolution)/uResolution.y;
    vec3 v=normalize(f+lens*(uv.x*r+uv.y*cross(f,r)));
    vec3 l=normalize(vec3(.93,.52,-.43));
    if(uLight==1||uLightMode==1)l=normalize(vec3(.32,.94,-.34));
    if(uLight==2)l=normalize(vec3(.8,.17,.4));
    if(uLightMode==2)l=normalize(vec3(-.8,.17,.4));
    if(uLightMode==3)l=normalize(vec3(.27,.29,-1));
    float water=v.y<-.0001?clamp(-ro.y/v.y,0.,FAR):FAR;
    float count;
    float t=trace(ro,v,water,count,false);
    vec3 N=vec3(0,1,0),color=sky(v,l);
    float px=2.*lens/uResolution.y;
    if(t<FAR)color=land(ro+t*v,v,l,t,px*t,N);
    else if(water<FAR){
        t=water;
        vec3 p=ro+t*v;
        float slope=.798*cos(.021*p.z+.1)+.08;
        vec2 flow=normalize(vec2(slope,1.));
        float speed=mix(.18,.84,band(1.,18.,-channel(p.xz)));
        vec2 q=p.xz;
        vec2 travel=3.*speed*flow;
        float swell=advect(q*vec2(.19,.74),travel*vec2(.19,.74))-.5;
        float chop=advect(R*q*vec2(.46,1.7),R*travel*vec2(.46,1.7))-.5;
        float shoal=band(-2.8,.1,bar(q));
        float riffle=advect(R*q*vec2(.92,2.31),R*travel*vec2(.92,2.31))-.5;
        float wave=sin(dot(q,vec2(.61,-3.4))+phase+3.*swell);
        wave=mix(wave,sin(dot(q,vec2(-1.5,-2.8))+phase+4.*chop),shoal);
        N=normalize(vec3(.023*chop+.015*riffle,1.,.052*swell+.026*chop+.011*wave+.072*shoal*riffle));
        vec3 rv=reflect(v,N);
        float k;
        float s=trace(p,rv,1200.,k,true);
        vec3 other;
        vec3 ref=s<FAR?land(p+s*rv,rv,l,s,px*(t+s),other):sky(rv,l);
        float fres=.082+.918*pow(1.-sat(dot(-v,N)),5.);
        float shallow=band(-2.6,.24,bar(q)+.22*swell);
        vec3 bed=mix(vec3(.021,.116,.106),vec3(.235,.243,.129),shallow);
        bed+=vec3(.18,.21,.19)*shoal*band(.18,.46,riffle+.18*wave);
        color=atmosphere(mix(bed*(.44+.68*shadow(p,l))*(1.+.25*swell),ref,fres),p,v,l,t);
    }
    if(uDebug==1)color=N*.5+.5;
    else if(uDebug==2)color=vec3(count/820.,float(t==water),t/FAR);
    else color=aces(color*1.15);
    if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
    return pow(max(color,0.),vec3(1./2.2));
}
void main(){
    vec3 sum=vec3(0);
    for(int i=0;i<2;i++){
        vec2 offset=i==0?vec2(-.25,-.23):vec2(.25,.23);
        sum+=render(gl_FragCoord.xy+offset);
    }
    fragColor=vec4(sum/2.,1.);
}
