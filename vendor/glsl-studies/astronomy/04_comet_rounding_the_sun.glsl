#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime,uOpen;
uniform int uLightMode,uCamMode;
out vec4 fragColor;
const float tau=6.283185307;
float hash(vec2 p){
    uvec2 k=uvec2(ivec2(p));
    uint x=k.x*1597334677u+k.y*3812015801u;
    x=(x^(x>>16))*2246822519u;
    return float(x^(x>>13))*2.32830644e-10;
}
float n(vec2 p){
    vec2 i=floor(p),f=p-i;
    f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
float fog(vec2 p){
    float v=0.,a=.52;
    for(int i=0;i<6;i++){
        v+=a*n(p);
        p=mat2(1.7,1.18,-1.18,1.7)*p+6.7;
        a*=.51;
    }
    return v;
}
float g(float x){return exp(-x*x);}
vec3 stars(vec2 p,float scale,float w){
    vec2 q=p*scale,i=floor(q);
    float h=hash(i);
    vec2 d=(fract(q)-.23-.54*vec2(hash(i+23.),hash(i-43.)))/w;
    float a=dot(d,d);
    return mix(vec3(.45,.7,1),vec3(1,.75,.53),hash(i+8.))*h*h*h*h*h*
        (.52*exp(-a)+.014*exp(-.08*a));
}
void main(){
    float t=tau*fract(uTime/3.),s=sin(t),c=cos(t);
    bool macro=uCamMode==1,gray=uLightMode==1;
    vec2 uv=(gl_FragCoord.xy-.5*uResolution)/uResolution.y;
    vec2 sun=vec2(-.774,-.65);
    float angle=.717+.145*sin(t-2.51);
    vec2 axis=vec2(cos(angle),sin(angle));
    vec2 head=sun+axis*(.801+.038*cos(t+.4));
    vec2 p=macro?head+uv*.4+vec2(.102,.038):uv;
    vec2 rel=p-sun;
    float r=length(rel),alt=r-.49;
    float a=atan(rel.y,rel.x);
    float light=gray?.21:uLightMode==2?.65:uLightMode==3?1.6:1.;
    vec3 col=vec3(.004,.008,.017)*( .35+1.5*fog(p*3.));
    col+=stars(p,32.,.038)+.24*stars(p,79.,.065);
    vec2 polar=vec2(a*43.,alt*8.);
    float rays=fog(polar+fog(polar*.3+vec2(.08*c,.08*s))*3.);
    vec3 gold=vec3(1.,.305,.066);
    col+=gold*light*(.123*exp(-alt*8.)+.014*exp(-alt*2.8))*(.49+1.68*rays*rays);
    if(alt<.14){
        vec2 z=p*39.+vec2(.1*c,.1*s);
        vec2 curl=vec2(fog(z),fog(z+18.))-.5;
        float flame=fog(z*3.+curl*4.);
        col+=light*gold*(.41*exp(-max(alt,0.)*47.)+2.9*exp(-abs(alt)*160.)*flame);
        // Looped magnetic prominences over active regions
        if(alt>0.){
            vec2 q=vec2(a*.49,alt)+.019*curl;
            float arches=0.;
            for(int i=0;i<4;i++){
                float j=float(i),size=i==0?.086:i==1?.051:i==2?.026:.041;
                float foot=i==0?.496:i==1?.475:i==2?.249:.569;
                vec2 v=q-vec2(foot,.002);
                v.x+=v.y*(.24-.31*j+.18*c)+curl.y*.014;
                float h=length(v*vec2(1.38+.24*sin(t+j),1.))/size;
                if(h>1.87)continue;
                float fr=fog(vec2(h*10.,atan(max(.00001,v.y),v.x)*1.5)+.3*vec2(c,s));
                arches+=g((h-1.)/.32)*fr*fr*fr*(.22+smoothstep(.4,.66,flame)*1.7);
            }
            col+=light*vec3(3.7,.51,.065)*arches*flame*2.;
        }
        if(alt<.04){
            float cell=fog(z*8.+curl*7.);
            float granules=n(z*13.+curl*8.);
            cell+=.29*(granules-.5);
            col+=gold*exp(-abs(alt)*63.)*.6*granules;
            float gas=flame*.68+cell*.32;
            float edge=alt-.006*(cell-.5);
            col+=light*vec3(1,.16,.014)*exp(-max(edge,0.)*112.)*max(0.,gas*12.-5.);
            if(edge<0.)col=vec3(1.,.258,.032)*(.29+6.6*gas*gas)*(.66+.37*smoothstep(.0,.12,-edge))*light+gold*g(edge*320.);
        }
    }
    vec2 d=p-head;
    float dist=length(d);
    float x=dot(d,axis),y=dot(d,vec2(-axis.y,axis.x));
    float X=max(0.,x);
    float activity=.92-.17*cos(t+.4);
    if(x>-.04){
        // Size-sorted dust sheets, with a spread of transverse velocities
        float bend=X*(.145+X*(.86+.16*cos(t-X*3.)));
        float width=.013+.32*X;
        float b=(y+bend)/width;
        float fade=smoothstep(-.035,.01,x);
        if(abs(b)<3.8){
            float dust=0.;
            vec2 grain=vec2(4.*X+.26*c,14.*b+.22*s);
            float stria=fog(grain);
            float streak=fog(vec2(X*7.,b*43.)+.2*vec2(c,s));
            for(int i=0;i<12;i++){
                float j=float(i),seed=hash(vec2(j,14.));
                float lane=(seed-.5)*2.+.12*sin(t-5.*X+j);
                float f=.61*stria+.39*n(grain+j*31.);
                dust+=g((b-lane+(.5-f)*.22)/(.1+.25*hash(vec2(j,9.))))*(.25+f*f*3.);
            }
            float pulse=cos(38.*X+2.2*b-2.*t);
            dust*=.55+.63*streak+.24*stria+.15*pulse;
            dust=(dust*.095+.19*g(b*.82))*exp(-2.3*X)/(1.+6.*X);
            col+=mix(vec3(1.,.91,.78),vec3(1.,.61,.31),smoothstep(-1.,1.,b))*dust*1.42*activity*fade*(1.-uOpen*.95);
        }
        // Charged streamers entrained in the solar wind
        float w=.006+.061*X;
        if(abs(y)<5.*w){
            float wind=22.*X-2.*t;
            float k=y/w+.17*sin(wind)+.08*sin(39.*X-3.*t)+.038*sin(78.*X-6.*t);
            float knot=fog(vec2(cos(wind),sin(wind))*1.37+vec2(X*3.,k*.4));
            k+=.47*(knot-.5);
            vec2 turbulence=vec2(X*10.+.55*cos(wind),4.*k+.5*sin(wind));
            float fibre=fog(turbulence);
            float fray=fog(turbulence*vec2(.7,3.2)+7.);
            float blur=min(.11,(macro?.4:1.)/(w*uResolution.y));
            float plasma=0.;
            for(int i=0;i<15;i++){
                float j=float(i);
                float lane=(hash(vec2(j,3.))-.5)*3.6+.31*sin(12.*X-t+j*2.1);
                float f=.5*n(turbulence+17.*j)+.5*fibre;
                plasma+=g((k-lane+.32*(f-.5)+.09*(fray-.5))/(.064+.102*hash(vec2(j,11.))+blur*.29))*f*f;
            }
            col+=vec3(.115,.56,1.48)*(plasma*2.04*knot*(.47+fray)+.39*g(k*.66))*fade*exp(-2.*X)/(1.+5.*X)*activity;
        }
    }
    if(dist<.56){
        float shell=dist-.53*x;
        float coma=exp(-shell*21.)/(.16+dist*30.);
        float mist=fog(vec2(shell*95.+.24*c,y/(dist+.001)*4.+.21*s));
        float jets=fog(vec2(54.*dist+.38*c,18.*y/(dist+.001)+.36*s));
        coma*=.61+.78*jets;
        coma*=.6+.88*mist;
        coma+=.048*g((shell-.047-.006*s)/.009)*mist;
        col+=vec3(.12,.95,.8)*coma*activity*(gray?.35:.9);
        col+=vec3(1.,.98,.82)*g(dist*237.)*4.;
        col+=vec3(.68,.94,1.)*.48*exp(-dist*101.);
    }
    col*=uLightMode==2?vec3(.84,.95,1.27):vec3(1.);
    if(gray)col=vec3(dot(col,vec3(.2126,.7152,.0722)));
    col=(col*(2.51*col+.03))/(col*(2.43*col+.59)+.14);
    fragColor=vec4(.018+.977*sqrt(clamp(col,0.,1.)),1.);
}
