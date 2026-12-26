#version 300 es
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime,uOpen;
uniform int uLightMode,uCamMode;
out vec4 fragColor;

vec3 rnd(vec2 p){
    uvec3 v=uvec3(ivec3(p.xyx))*uvec3(1580030173u,2747636419u,3266489917u);
    v+=v.yzx+v.zxy*13u;
    v=(v^(v>>16))*2246822519u;
    return vec3(v^(v>>13))*(2./4294967296.)-1.;
}
vec3 wind(vec2 p){
    vec2 i=floor(p),f=p-i;
    f=f*f*(3.-2.*f);
    return mix(mix(rnd(i),rnd(i+vec2(1,0)),f.x),
               mix(rnd(i+vec2(0,1)),rnd(i+1.),f.x),f.y);
}
const mat2 R=mat2(.8,.6,-.6,.8);
// Relative concentration of overlapping upflows. Equal weights mark a cool sink.
vec3 convection(vec2 p,vec2 t){
    vec2 i=floor(p), f=p-i;
    float sum=0.,sq=0.,heat=0.;
    for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
        vec2 b=vec2(x,y);
        vec3 s=rnd(i+b);
        vec2 phase=1.-abs(fract(s.zz*.5+vec2(0.,.25))*4.-2.);
        float age=dot(t,phase*(2.-abs(phase)));
        vec2 q=f-b-.5-.34*s.xy-.062*age*s.yx;
        float d=dot(q,q)-.175*age-.10*s.x;
        float weight=exp2(-12.*d)*(1.-smoothstep(.93,1.20,dot(q,q)));
        sum+=weight;
        sq+=weight*weight;
        heat+=weight*(age*.42+s.y*.4);
    }
    sum=max(sum,1.e-8);
    return vec3(sq/(sum*sum),-.1*log2(sum),heat/sum);
}
vec3 film(vec3 x){
    return x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);
}
void main(){
    float a=6.28318530718*fract(uTime/3.);
    vec2 t=vec2(cos(a),sin(a));
    vec2 uv=(gl_FragCoord.xy-.5*uResolution)/uResolution.y;
    vec2 p=uv*(uCamMode==1?6.4:16.);
    p+=vec2(1.1,-.42)*float(uCamMode);
    vec2 m=p-vec2(2.6,-1.1);
    vec3 l=wind(.24*R*p+.13*t);
    vec3 w=wind(.94*p+.15*t.yx+.48*l.xy);
    vec3 h=wind(2.55*R*p+.5*w.xy+.19*t);
    vec3 k=wind(6.1*p+.51*h.xy+.27*t.yx);
    vec3 j=wind(14.5*R*p+.62*k.xy+.42*t);
    vec3 g=wind(32.*p+.59*j.xy+.4*t.yx);
    vec2 flow=.54*l.xy+.245*w.xy+.095*h.xy+.033*k.xy+.014*j.xy+.006*g.xy;
    vec3 c=convection(R*(p+flow)+12.,t);
    // Cooling fronts break across mature cells before the next upwelling.
    float edge=c.x+.05*k.x+.04*j.z+.029*g.x;
    float lane=smoothstep(.425,1.03,edge);
    float crack=1.-smoothstep(.0,.42,abs(h.x+.30*k.x+.16*j.y+.085*g.z));
    float decay=smoothstep(-.38,.25,c.y-.58*c.z+.24*w.y);
    float temp=.38*l.z+.33*w.z+.28*h.z+.25*k.z+.21*j.z+.15*g.z;
    float up=lane*(.98+c.z*.40-.43*c.y-.405*crack*decay* smoothstep(-.65,.16,w.z+.35*h.z))+.46*temp;
    // Convection is suppressed inside a ragged magnetic pore.
    float r=length(m*vec2(.84,1.16)+.42*w.xy+.17*h.xy+.052*k.xy+.027*j.xy);
    float hot=smoothstep(.64,1.48,r);
    vec3 beads=wind(8.6*R*p+.42*h.xy+.2*k.xy+.16*t);
    float flux=exp2(-.46*r)*smoothstep(.22,1.02,beads.x+.12*j.y+.045*g.x)
               *(1.-lane*.91)*smoothstep(.72,1.22,r);
    float surface=hot*(.32+up)+.025+.09*temp+flux*2.22;
    float v=1.-.93*dot(uv-vec2(.04,-.02),uv-vec2(.04,-.02));
    float power=exp2(2.69*surface-3.46+uOpen*(3.2*flux-.68*hot))*v;
    if(uLightMode==2) power*=exp2(-1.45*uv.x+clamp(dFdx(up)*2.,-.6,.6));
    if(uLightMode==3) power=power*.39+hot*(.052+3.8*flux+.14*(1.-lane));
    vec3 col=film(max(power,.0)*vec3(2.46,.67,.133))+vec3(.027,.012,.008);
    if(uLightMode==1)col=vec3(clamp(.135+.49*surface+uOpen*.3*flux,.04,.96));
    fragColor=vec4(min(col,vec3(.995)),1.);
}
