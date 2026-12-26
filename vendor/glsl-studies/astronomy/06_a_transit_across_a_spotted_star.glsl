#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime,uOpen;
uniform int uLightMode,uCamMode;
out vec4 fragColor;
const float TAU=6.28318530718;
const mat2 R=mat2(.8,.6,-.6,.8);
float sq(float a){return a*a;}
// Evaluate all four lattice corners together.
float n(vec2 p){
    uvec2 k=uvec2(ivec2(floor(p)));
    const uint A=1597334677u,B=3812015801u;
    uvec4 h=(k.x*A+k.y*B)+uvec4(0u,A,B,A+B);
    h=(h^(h>>16))*2246822519u;
    vec4 v=vec4(h^(h>>13))*2.3283064e-10;
    vec2 f=fract(p);
    f=f*f*(3.-2.*f);
    vec2 row=mix(v.xz,v.yw,f.x);
    return mix(row.x,row.y,f.y)-.5;
}
float fb(vec2 p){
    return n(p)+.54*n(R*p*2.15)+.29*n(p*4.6)+.16*n(R*p*9.7)+.09*n(p*20.);
}
vec3 film(vec3 x){
    return (x*(2.51*x+.03))/(x*(2.43*x+.59)+.14);
}
float spot(vec2 p,vec2 c,vec2 s){
    vec2 q=(p-c)/s;
    return dot(q,q);
}
float stains(vec2 p){
    float a=min(spot(p,vec2(.31,.14),vec2(.107,.072)),spot(p,vec2(.46,.11),vec2(.063,.052)));
    a=min(a,spot(p,vec2(-.51,.42),vec2(.066,.083)));
    a=min(a,spot(p,vec2(-.35,.46),vec2(.042,.033)));
    a=min(a,spot(p,vec2(-.65,-.38),vec2(.092,.056)));
    return min(a,spot(p,vec2(.36,-.57),vec2(.036,.043)));
}
vec2 sq2(vec2 v){return v*v;}
float chord(float t){return 3.92*(t-.5);}
float heightAt(float x){return .08+.19*x+.38*uOpen;}
const float rp=.157;
// Equal-width slices of the occultor clipped to the luminous disk.
float fluxLoss(float x){
    float y=heightAt(x);
    if(abs(x)>1.+rp)return 0.;
    // At most one group can overlap the planet at a given x.
    bool west=x<0.;
    vec2 centers=west?vec2(-.51,-.35):vec2(.31,.46);
    vec2 c=west?vec2(.42,.46):vec2(.14,.11);
    vec2 rx=west?vec2(.066,.042):vec2(.105,.061);
    vec2 ry=west?vec2(.083,.033):vec2(.077,.055);
    float a=0.;
    for(int i=0;i<24;i++){
        float dx=rp*((float(i)+.5)/12.-1.);
        float b=sqrt(max(0.,rp*rp-dx*dx));
        float l=sqrt(max(0.,1.-sq(x+dx)));
        float lo=max(y-b,-l),hi=min(y+b,l);
        vec2 q=vec2(x+dx,.5*(lo+hi));
        float mu=sqrt(max(0.,1.-dot(q,q)));
        // Intersect each vertical slice with the umbrae of the nearby pair.
        vec2 radius=ry*sqrt(max(vec2(0.),1.-sq2((q.xx-centers)/rx)));

        vec2 dark=max(vec2(0.),min(vec2(hi),c+radius)-max(vec2(lo),c-radius));
        a+=(max(0.,hi-lo)-.67*(dark.x+dark.y))*(.16+.84*mu);
    }
    return a/(12.*3.14159*rp);
}
void main(){
    float t=fract(uTime/3.);
    vec2 w=vec2(cos(TAU*t),sin(TAU*t));
    float X=chord(t);
    vec2 planet=vec2(X,heightAt(X));
    vec2 uv=(gl_FragCoord.xy-.5*uResolution)/uResolution.y;
    bool macro=uCamMode==1,gray=uLightMode==1;
    float scale=macro?.96:.382;
    vec2 p=macro?uv/scale+vec2(.038,.17+.30*uOpen)-.48*w.y*vec2(1.,.19): (uv-vec2(0,.074))/scale;
    float px=1./(scale*uResolution.y);
    float r=length(p),d=r-1.,z=sqrt(max(0.,1.-r*r));
    float outer=max(d,0.);
    vec3 fire=vec3(1.,.16,.024);
    vec3 col=vec3(0.);
    // All atmospheric emission behind opaque photosphere is invisible.
    if(d > -px-.004){
        vec2 dir=p/max(r,.00001);
        float rays=fb(dir*6.+p*1.5+.09*w);
        vec2 rayUV=dir*39.+p*4.+.21*w;
        float fine=n(rayUV)+.54*n(R*rayUV*2.15)+.29*n(rayUV*4.6);
        float halo=exp(-outer*6.5+1.6*rays+.65*fine);
        col=fire*(.048*halo+.10*exp(-outer*2.8)*(.6+.4*rays));
        if(d<.29){
            vec2 k=p*23.+.45*w;
            float f=fb(k+vec2(fb(k*.53),fb(k*.47+12.))*1.7);
            float h=.025+.07*max(0.,rays+.18);
            float gas=exp(-outer/h+2.8*f+1.65*rays);
            col+=fire*(gas*.22+.42*exp(-outer*105.+fine));
        }
        // Project a bundle of asymmetric magnetic arches into the sky plane.
        if(d<.31 && d>-.03 && p.x>.78){
            vec2 h=vec2(dot(p,vec2(-.32,.9474)),dot(p,vec2(.9474,.32))-1.);
            h.x+=.58*h.y+.026*sin(h.y*24.+w.y);
            h.y+=.014*w.x;
            vec2 a=h*vec2(1.,.81);
            float wrinkle=fb(26.*h+.23*w);
            float knots=fb(h*11.+w*.25);
            float field=length(a)+.025*wrinkle+.004*n(h*154.)+.011*w.y+.027*knots;
            float threads=fb(vec2(field*146.,h.x*15.+w.x));
            float plumes=exp(-sq((field-.129)/.053)+2.9*threads+2.1*wrinkle+2.7*knots-5.*d);
            col+=vec3(1.,.136,.026)*(plumes*.41+.14*exp(-sq((field-.122)/.084)+2.*knots-7.*d));
        }
    }
    if(d<px*2.){
        vec2 q=p*(1.+.42*sq(1.-z))+.009*w;
        float a=fb(q*7.+.08*w),b=fb(q*18.+a+.2*w);
        vec2 warp=vec2(b,fb(q*24.+w*.17))*.024;
        float f=fb((q+warp)*66.+.3*w);
        float g=n(q*214.+.4*w);
        float cells=abs(n(q*123.+f+.21*w))-.19;
        float activity=stains(p+.023*warp*35.+.013*f);
        float fac=exp(-activity*.22);
        float light=(.16+.84*z)*exp(.44*a+.39*b+.38*f+.33*g+.83*cells);
        light*=max(.12,1.+fac*(.48+1.5*b+.7*f));
        // Bright plage at the footpoints, foreshortened toward the limb.
        vec2 foot=vec2(dot(p,vec2(-.32,.9474)),dot(p,vec2(.9474,.32))-1.);
        float plage=exp(-sq((abs(foot.x)-.13+.019*b)/.057)-sq((foot.y+.033)/.045));
        light+=plage*(.75+.6*b+.43*f);
        if(activity<5.){
            vec2 v=p-vec2(.31,.14);
            if(p.x>.403)v=p-vec2(.46,.11);
            if(p.y<-.18)v=p-(p.x<0.?vec2(-.65,-.38):vec2(.36,-.57));
            if(p.x<0. && p.y>.1)v=p-(p.x<-.416?vec2(-.51,.42):vec2(-.35,.46));
            float streak=fb((v+.002*f)*100.+v*inversesqrt(dot(v,v)+.0001)*28.);
            light*=exp(streak*1.18*(1.-smoothstep(1.,5.,activity)));
        }
        light*=.041+.46*smoothstep(.32,.81,activity)+.46*smoothstep(.87,1.7,activity);
        vec3 star=vec3(2.47,.478,.074)*light*vec3(1.,.44+.56*light,.27+.73*light);
        if(uLightMode==2)star*=.21+1.36*max(0.,dot(vec3(p,z),vec3(-.85,.36,.38)));
        if(uLightMode==3)star*=.11+.98*sq(1.-z);
        if(gray)star=vec3(light*.44);
        col=mix(gray?col*.09:col,star,1.-smoothstep(-px,px,d+.002*f));
    }else if(gray)col*=.09;
    vec2 m=p-planet;
    if(dot(m,m)<.16){
        float dp=length(m)-rp;
        float lit=clamp(.55-dot(m/rp,planet)*.85,0.,1.);
        float rim=exp(-abs(dp)*218.)*lit*(1.-smoothstep(1.,1.72,length(planet)));
        col=mix(col,vec3(.0007,.001,.002),1.-smoothstep(-px,px,dp));
        col+=vec3(1.,.35,.095)*(gray?.012:.39)*rim;
        col+=fire*.016*exp(-abs(dp)*49.)*lit*(1.-smoothstep(.96,1.45,length(planet)));
    }
    vec3 rgb=sqrt(film(max(col,vec3(0))))*.976+vec3(.016,.019,.032);
    if(!macro && uv.y<-.328 && abs(uv.x)<.58){
        float u=uv.x/1.16+.5;
        float off=uv.y+.365+.082*fluxLoss(chord(u));
        float aa=1./uResolution.y;
        float fade=smoothstep(0.,.09,min(u,1.-u));
        float dotD=length(vec2((u-t)*1.16,off));
        float line=exp(-sq(off/max(aa,.0012)))*.74+.18*exp(-abs(off)*160.);
        rgb+=vec3(1.,.74,.42)*fade*(line*(.57+.43*exp(-3.*abs(t-u)) * smoothstep(0.,.12,min(t,1.-t)))+smoothstep(0.,.04,min(t,1.-t))*(exp(-sq(dotD/.005))+.54*exp(-dotD*84.)));
    }
    if(gray)rgb=vec3(dot(rgb,vec3(.25,.63,.12)));
    fragColor=vec4(min(rgb,vec3(.992)),1.);
}
