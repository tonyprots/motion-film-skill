#version 300 es
// Hash adapted from David Hoskins, Hash without Sine. See THIRD_PARTY_NOTICES.md.
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-liquids-lib-15-river-riffle-over-cobbles
// Shallow riffle across a mixed gravel bar with three water-breaking cobbles.
// uResolution is the viewport size in pixels. Optional uTime is elapsed seconds (default 0).
precision highp float;
precision highp int;
uniform vec2 uResolution;
uniform float uTime;
uniform int uLoop; // 0 continuous time, 1 three-second gallery loop
uniform int uLightMode; // 0 studio, 1 neutral, 2 grazing, 3 backlit
uniform int uCamMode;   // 1 macro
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
float time;
vec3 sun;
vec3 centre(int i){
    if(i==0)return vec3(-.34,.12,-.072);
    if(i==1)return vec3(.65,1.04,-.116);
    return vec3(.75,-.60,-.13);
}
vec3 radii(int i){
    if(i==0)return vec3(.41,.304,.26);
    if(i==1)return vec3(.333,.255,.216);
    return vec3(.336,.21,.20);
}
// Repeat the moving lattice only along the current, matching values and slopes.
float drift(vec2 q,float count){
    vec2 p=vec2(q.x,(q.y/1.83+time)*count);
    vec2 f=fract(p), a=floor(p);
    f=f*f*(3.-2.*f);
    a.y=mod(a.y,count);
    vec2 b=vec2(a.x,mod(a.y+1.,count));
    return mix(mix(hash(a),hash(a+vec2(1,0)),f.x),
               mix(hash(b),hash(b+vec2(1,0)),f.x),f.y)-.5;
}
float form(vec3 p,float seed);
float edge(vec2 p,int i){
    vec3 c=centre(i);
    return form(vec3(rotate2(.45-1.38*float(i))*(p-c.xy),-c.z)/radii(i),2.+float(i)*7.2);
}
float water(vec2 p,out float turbulence){
    float h=0.;
    vec2 q=p;
    turbulence=0.;
    for(int i=0;i<3;i++){
        vec2 d=p-centre(i).xy;
        float w=radii(i).x*.81;
        if(dot(d,d)<.32)h+=.009*exp(-sq(edge(p,i)/.14));
        float r=length(d*vec2(.85,1.));
        float x=sqrt(d.x*d.x+.002);
        float downstream=smoothstep(-.12,.25,-d.y);
        float rim=d.y+.39*x+.64*x*x-.70*w;
        h+=.036*exp(-sq(rim/.104)-sq(x/(w*1.36)));
        float eddy=exp(-sq((x-w+.32*d.y)/.132)-sq(d.y/.67))*downstream;
        float lee=exp(-sq(x/w)-sq(d.y/.56))*downstream;
        h-=.027*lee;
        q.x-=d.x*.67*exp(-sq(r/(w*1.5)));
        q.y+=.076*exp(-sq(r/(w*1.35)))*(1.-2.*downstream);
        turbulence+=eddy+.57*lee;
        h+=eddy*.013*sin(38.*(x+.32*d.y)+2.1*sin(6.2831853*time+8.*d.y));
    }
    q.y+=.042*sin(7.*q.x+3.*q.y)+.039*noise2(q*6.);
    float a=drift(q*vec2(4.,1.),12.);
    q.x+=.068*a;
    q.y+=.041*a;
    h+=.019*a+(.010+.013*turbulence)*drift(q*vec2(8.,1.),22.)
       +(.003+.005*turbulence)*drift(q*vec2(19.,1.),46.);
    return h;
}
struct Hit{float t;vec3 n;float s;};
float form(vec3 p,float seed){
    vec3 q=p;
    q.x+=.17*p.y+.11*p.z;
    q.z+=.14*p.x-.09*p.y;
    vec3 a=abs(q);
    float d=pow(dot(a*a,a),.3333333)*.59+.41*length(q)-1.;
    float bevel=dot(q,vec3(.55,-.36,.77))-.966;
    d+=.075*sq(max(0.,1.-abs(d-bevel)/.30))+max(0.,bevel-d);
    d+=.053*sin(4.*q.y+seed)*cos(4.*q.x+1.7*q.z);
    return d+.107*(fbm((p.xy+p.z*vec2(.27,.55))*2.5+seed)-.5);
}
void outcrops(inout Hit hit,vec3 o,vec3 v){
    for(int i=0;i<3;i++){
        vec3 ax=radii(i);
        mat2 m=rotate2(.45-1.38*float(i));
        vec3 c=o-centre(i);
        c=vec3(m*c.xy,c.z)/ax;
        vec3 ray=vec3(m*v.xy,v.z)/ax;
        float inv=1./length(ray);
        ray*=inv;
        float b=dot(c,ray),disc=b*b-dot(c,c)+2.25;
        if(disc<=0.)continue;
        float t=max(0.,-b-sqrt(disc));
        float seed=2.+float(i)*7.2;
        for(int k=0;k<38;k++){
            if(t*inv>=hit.t || t> -b+sqrt(disc))break;
            vec3 p=c+t*ray;
            float d=form(p,seed);
            if(d<.001){
                vec2 e=vec2(.005,0);
                vec3 n=vec3(form(p+e.xyy,seed)-form(p-e.xyy,seed),
                            form(p+e.yxy,seed)-form(p-e.yxy,seed),
                            form(p+e.yyx,seed)-form(p-e.yyx,seed))/ax;
                hit=Hit(t*inv,normalize(vec3(transpose(m)*n.xy,n.z)),.22+.32*float(i));
                break;
            }
            t+=.59*d;
        }
    }
}
void shingle(inout Hit hit,vec3 o,vec3 v){
    for(int k=0;k<3;k++){
        float size=k==0?.328:k==1?.154:.061;
        float base=-.293;
        if(o.z+v.z*hit.t>base+.52*size)break;
        vec2 ref=o.xy+v.xy*(base+.25*size-o.z)/v.z;
        mat2 turn=rotate2(.56+float(k)*.61);
        for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
            vec2 id=floor(turn*ref/size)+vec2(i,j);
            float s=hash(id+16.2), r=hash(id+.48);
            vec2 pos=transpose(turn)*(id+.5+.69*(vec2(hash(id+4.),hash(id+2.))-.5))*size;
            vec3 ax=size*vec3(.28+.29*r,.21+.22*hash(id-2.),.17+.27*r);
            mat2 m=rotate2(5.*hash(id+.2));
            vec3 c=o-vec3(pos,base+.035*size);
            c=vec3(m*c.xy,c.z)/ax;
            vec3 ray=vec3(m*v.xy,v.z)/ax;
            float a=dot(ray,ray),b=dot(c,ray),disc=b*b-a*(dot(c,c)-1.);
            if(disc<=0.)continue;
            float t=(-b-sqrt(disc))/a;
            if(t<0.||t>=hit.t)continue;
            vec3 n=(c+ray*t)/ax;
            hit=Hit(t,normalize(vec3(transpose(m)*n.xy,n.z)),s);
        }
    }
}
vec3 mineral(vec3 p,Hit hit,vec3 v,bool air){
    float s=hit.s;
    vec2 q=rotate2(13.*s)*(p.xy+p.z*vec2(.52,-.31))+s*7.;
    float grain=fbm(q*117.);
    float mottle=fbm(q*13.);
    q+=.14*p.z;
    float vein=abs(fract(4.7*(q.x+.041*mottle+.004*grain)+s)-.5);
    vec3 tint=mix(vec3(.076,.074,.065),vec3(.29,.227,.148),smoothstep(.18,.87,s));
    tint=mix(tint,vec3(.27,.102,.038),smoothstep(.78,.97,s));
    tint*=.36+.86*mottle+.55*grain;
    tint+=vec3(.22,.21,.17)*smoothstep(.51,.71,mottle)*(1.-smoothstep(.005,.033,vein));
    float seam=abs(q.y+.18*q.x+.029*mottle+.006*grain-1.813);
    tint+=vec3(.27,.25,.21)*(1.-smoothstep(.003,.009,seam))*(.13+grain);
    float sand=noise2(q*352.);
    tint*=air?.56+.85*sand:.89+.2*sand;
    tint+=.25*smoothstep(.60,.83,grain)*sand;
    vec3 n=normalize(hit.n+vec3(grain-.5,noise2(q*163.)-.5,0)*.32);
    float ao=air?1.:.14+.86*smoothstep(-.292,-.14,p.z);
    float light=max(0.,dot(n,sun));
    float shade=1.;
    if(!air)for(int i=0;i<3;i++){
        vec3 d=centre(i)-p;
        float dist=length(d-sun*max(0.,dot(d,sun)));
        shade*=.13+.87*smoothstep(.65,1.12,dist/radii(i).x);
    }
    vec3 col=tint*(vec3(.15,.212,.26)*(.42+.58*n.z)+vec3(1.18,1.04,.85)*light*shade)*ao;
    if(air){
        vec3 ref=reflect(v,n);
        col*=.55+.66*smoothstep(.028,.123,p.z);
        col+=vec3(.048,.061,.069)*grain*max(0.,n.z);
        col+=vec3(.064,.096,.133)*smoothstep(.23,.91,ref.z)*(.34+pow(1.-clamp(dot(-v,n),0.,1.),3.));
        col+=1.3*pow(max(0.,dot(ref,sun)),96.);
    }
    return col;
}
// Small rafts of entrained air run down the two separated shear layers.
float bubbles(vec2 p,float wake){
    float foam=0.;
    for(int k=0;k<3;k++){
        float count=55.+float(k)*36.;
        vec2 q=vec2(p.x/1.83,p.y/1.83+time)*count+float(k)*9.;
        vec2 id=floor(q);
        id.y=mod(id.y,count);
        vec2 f=fract(q)-.5-.43*(vec2(hash(id+4.),hash(id+12.))-.5);
        float r=.043+.153*sq(hash(id+1.));
        float d=length(f);
        float threshold=hash(id+17.);
        foam+=smoothstep(threshold+.14,threshold+.49,wake)*
            (1.-smoothstep(r*.61,r+count*.00068,d))*
            (.19+.44*smoothstep(.35,.94,d/r)+.76*exp(-sq(length(f/r-vec2(-.38,.36))/.42)));
    }
    return foam;
}
vec3 render(vec2 uv){
    if(uCamMode==1)uv=uv*.4+vec2(-.279,.05);
    vec3 o=vec3(0,-2.48,2.31);
    vec3 v=normalize(vec3(.332*uv.x,.732+.226*uv.y,-.682+.243*uv.y));
    float t=-o.z/v.z, turbulence;
    for(int i=0;i<4;i++)t=(water(o.xy+t*v.xy,turbulence)-o.z)/v.z;
    vec3 p=o+t*v;
    Hit air=Hit(t,vec3(0,0,1),0.);
    outcrops(air,o,v);
    if(air.t<t)return mineral(o+air.t*v,air,v,true);
    vec2 e=vec2(.004,0);
    float dummy;
    vec3 n=normalize(vec3(water(p.xy-e.xy,dummy)-water(p.xy+e.xy,dummy),
                          water(p.xy-e.yx,dummy)-water(p.xy+e.yx,dummy),2.*e.x));
    vec3 b=refract(v,n,.7502);
    Hit hit=Hit((-.294-p.z)/b.z,vec3(0,0,1),.28);
    outcrops(hit,p,b);
    shingle(hit,p,b);
    vec3 bed=mineral(p+hit.t*b,hit,b,false);
    vec3 through=mix(vec3(.008,.048,.046),bed,exp(-hit.t*vec3(2.22,1.48,1.26)));
    vec3 r=reflect(v,n);
    float gap=smoothstep(.49,.61,fbm(r.xy*4.+.42*p.xy)+.51*(r.z-.52));
    vec3 sky=mix(vec3(.023,.049,.033),vec3(1.22,1.94,2.66),gap);
    float f=.021+.979*pow(1.-clamp(dot(-v,n),0.,1.),5.);
    float blocked=0.;
    vec2 stream=p.xy;
    for(int i=0;i<3;i++){
        vec2 d=p.xy-centre(i).xy;
        if(dot(d,d)<.65){
            float proximity=edge(p.xy,i);
            float occlusion=1.-smoothstep(-.16,.38,edge(p.xy+r.xy*.12,i)+.55*r.z);
            blocked=max(blocked,occlusion);
            through*=.65+.35*smoothstep(-.07,.27,proximity);
        }
        stream.x+=.49*d.x*exp(-dot(d,d)*5.);
        stream.y+=.066*exp(-dot(d,d)*6.);
    }
    sky=mix(sky,vec3(.046,.037,.025),blocked);
    vec3 col=mix(through,sky,f);
    stream.x+=.021*drift(stream*vec2(10.,1.),14.);
    float raft=turbulence*(.48+1.4*drift(stream*vec2(17.,1.),19.));
    col+=vec3(.63,.79,.81)*bubbles(stream,raft);
    col+=vec3(.12,.17,.16)*smoothstep(.42,1.18,raft)*(.56+drift(stream*vec2(44.,1.),71.));
    col+=(1.-blocked)*vec3(1.,.92,.72)*(3.*pow(max(dot(r,sun),0.),610.)+.09*pow(max(dot(r,sun),0.),37.));
    return col;
}
// Filmic curve by Krzysztof Narkowicz. See THIRD_PARTY_NOTICES.md.
void main(){
    time=uLoop==1?fract(uTime/3.):uTime/3.;
    sun=normalize(uLightMode==2?vec3(-.88,.41,.24):uLightMode==3?vec3(.18,.94,.42):vec3(-.45,.69,.63));
    vec2 dx=vec2(.48,-.36)/uResolution.y;
    vec3 c=.5*(render(sceneCoord()+dx)+render(sceneCoord()-dx));
    c=max(c,vec3(.0016));
    c=pow(clamp(c*(2.51*c+.03)/(c*(2.43*c+.59)+.14),0.,1.),vec3(.45455));
    if(uLightMode==1)c=vec3(dot(c,vec3(.2126,.7152,.0722)));
    fragColor=vec4(c,1.);
}
