#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-02-dune-sea
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Wind transport: sweeping asymmetric barchan/transverse dunes with crisp slip-face crests.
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
uniform float uTime;
uniform int uCamMode,uLightMode;
const float FAR=2100., UNIT=10., SLOPE=1.18;
const vec3 EYE=vec3(6.45,4.85,908), LOOK=vec3(7,0,843);
const vec3 CLOSE=vec3(6,1.65,906), CLOOK=vec3(-5,0,855);
const vec3 REVERSE=vec3(26,7,-43), RLOOK=vec3(-12,0,20);
const vec3 SUN=vec3(-.91,.226,-.78);
float joinH(float a,float b,float r){
 float s=max(0.,r-abs(a-b));
 return max(a,b)+.25*s*s/r;
}
// Intersect the wind ramp with the avalanche plane. Blend toes at the basin floor.
float ridge(vec2 p){
 float feed=n(p*vec2(.008,.018)+4.1);
 float h=3.+10.*feed;
 float w=p.x-5.+29.*(n(p*.011+8.)-.5)+12.*(n(p*vec2(.009,.033))-.5);
 float zone=band(39.,143.,length(p-vec2(6.,908.)));
 w+=zone*(33.*(n(p*.0078+17.)-.5)+10.*(n(R*p*.016)-.5));
 h*=1.+zone*(.64*n(p*.008+1.4)-.53);
 float x=fract(w/90.+.72)*90.-64.8;
 float a=h+.259*x+.00040*x*x;
 float bowl=n(vec2(p.y*.238-.035*p.x,p.x*.29));
 float scour=n(vec2(p.y*.58+.14*p.x,p.x*.22));
 float fall=n(vec2(p.y*1.55+.21*p.x,p.x*.27));
 float b=h-.555*x+(.17*scour+.071*fall-.12+.34*(bowl-.5))*band(-3.,0.,x)*(1.-band(10.,22.,x));
 return band(-64.,-49.,x)*(1.-band(21.,25.,x))*joinH(0.,-joinH(-a,-b,.065+1.35*pow(1.-feed,3.)),4.);
}
float ripples(vec2 q){
 vec2 patchQ=q+vec2(.21,.09)*n(q*1.28);
 float swale=n(patchQ*.54);
 float turn=n(q*.26+3.);
 q.x+=.52*turn+.08*n(R*q*1.71);

 float a=36.*q.x+12.*swale+2.4*n(q*1.6)+.65*n(q*4.);
 float b=47.*q.x-15.*q.y+10.*n(q*.64)+1.7*n(q*2.4);
 return mix(sin(a)-.24*sin(2.*a),sin(b),band(.41,.59,n(patchQ*.92)))*
 (.06+.94*band(.29,.68,fb(.81*patchQ)+.11*(swale-.5)));
}
float height(vec2 p){
 float mainH=ridge(p);
 vec2 c=R*p*.077+.86*n(.025*p);
 float dx=fract(c.x*.34+.44*n(c*.4)+.136*n(c*.84))-.72;
 float child=joinH(0.,-joinH(-.58-2.*dx,-.58+4.85*dx,.09),.27);
 // An oblique, partially buried crescent migrating into the open trough.
 vec2 pocket=p-vec2(29.,852.);
 float offset=pocket.y+.27*pocket.x;
 float toe=pocket.x-.022*offset*offset+.77*n(p*.154);
 float mass=4.12-.0084*offset*offset+.55*n(p*.12);
 float crescent=joinH(0.,-joinH(-mass-.19*toe,-mass+.465*toe,.29),1.6);
 float corrugation=0.;
 if(abs(p.x-5.)<28. && abs(p.y-905.)<32.)
   corrugation=.0027*(1.-band(12.,27.,length(p-vec2(5.,905.))))*ripples(p);
 return corrugation+mainH+crescent+child*(1.7+1.37*n(.021*p))*(1.-band(1.,8.,mainH))+19.*n(.005*p+1.)+1.8*n(.038*p);
}
vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  // Arid desert sky: deep cerulean zenith warming to dusty apricot-gold horizon
  vec3 zenith = vec3(.014, .17, .32);
  vec3 horizon = mix(vec3(.78, .72, .64), vec3(.96, .74, .48), pow(s, 2.5));
  vec3 c = mix(horizon, zenith, pow(sat(y*2.88), .50));
  c += vec3(.52, .30, .12) * pow(s, 6.) * (1. - .55 * sat(y));
  // Wind-suspended fine dust, concentrated toward the sun.
  float veil=fb(vec2(v.x*3.+.7*v.z,v.y*19.)+vec2(8.5,4.8));
  c+=vec3(.14,.096,.054)*veil*exp(-5.*y)*s;
  c += vec3(.65, .42, .18) * pow(s, 28.) + vec3(3.2, 2.4, 1.5) * band(.99997, .999995, s);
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

// Phase-offset trains crossfade as their leading edges leave the field.
float drift(vec2 q,float f,float h){
 vec2 wind=q-vec2(10.5,.46)*f;
 float packet=n(wind*vec2(.42,1.04)+h*.38);
 float strands=n(wind*vec2(1.6,6.3)+h*1.46);
 return band(.44,.8,packet*.7+strands*.3)*(.3+.7*strands);
}
vec3 transport(vec3 col,vec3 eye,vec3 v,float endT){
 float f=fract(uTime/3.);
 float total=0., grains=0.;
 for(int i=0;i<44;i++){
   float dz=max(.001,abs(v.z));
   if(abs(v.z)<.001)break;
   float slice=floor(eye.z/.38)+sign(v.z)*(float(i)+.5);
   float r=(slice*.38-eye.z)*sign(v.z)/dz;
   if(r<0.)continue;
   if(r>endT)break;
   vec3 x=eye+r*v;
   float h=x.y-height(x.xz);
   if(h<0. || h>1.8)continue;
   float mass=mix(drift(x.xz,f,h),drift(x.xz,fract(f+.5),h),.5+.5*cos(6.2831853*f));
   float lift=height(x.xz-vec2(1.45,0.))-x.y;
   float bloom=.18+.34*n(x.xz*vec2(.9,2.1));
   float plume=exp(-abs(h-.095-bloom*max(lift,0.))*4.5);
   plume*=.54+.46*n(vec2(x.x*.4+x.z*.17,8.*h));
   // Saltating packets on fixed depth slices, one hop per local cell.
   if(h<.42 && r>1.){
     for(int j=0;j<5;j++){
       float lane=slice*5.+float(j);
       float b=x.x*1.55+hash(vec2(lane,7.));
       vec2 id=vec2(floor(b),lane);
       float age=fract(uTime*(3.+floor(hash(id)*4.))+hash(id+27.));
       float arc=4.*age*(1.-age);
       float flight=.5*9.81*pow(1.5/(9.+3.*floor(hash(id)*4.)),2.);
       float width=.0026+r*max(.00081,.68/uResolution.y);
       vec2 delta=vec2((fract(b)-(.09+.82*age))*.645,h-flight*arc);
       float blob=1.-band(.12,1.,length(delta*vec2(.38,1.))/width);
       grains+=(.23+1.67*mass)*arc*(.18+.82*band(-.58,.15,-lift))*blob*min(1.,.008/width)*band(0.,.12,endT-r)*band(.0,.12,h);
     }
   }

   total+=mass*plume*(1.-band(.25,1.1,lift))*band(0.,.38,endT-r);
 }
 return mix(col,vec3(1.68,1.04,.53),1.-exp(-total*.156-grains*.68));
}
vec3 renderSand(vec2 samplePos) {
  vec3 eye = EYE, look = LOOK;
  if (uView == 1 || (uView==0 && uCamMode==1)) {
    eye = CLOSE;
    look = CLOOK;
  }
  if (uView == 2) {
    eye = REVERSE;
    look = RLOOK;
  }
  if (length(uEye - uTarget) > .001) {
    eye = uEye;
    look = uTarget;
  } else {
    eye.y += height(eye.xz);
    look.y=eye.y-length(look.xz-eye.xz)*(uCamMode==1?.146:.195);
  }
  vec3 f = normalize(look - eye),
       right = normalize(cross(abs(f.y) > .999 ? vec3(0, 0, 1) : vec3(0, 1, 0), f)),
       up = cross(f, right);
  eye += uSlide * right;
  vec2 uv = (2. * samplePos - uResolution) / uResolution.y;
  vec3 v = normalize(f + .43 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLight == 2 ? vec3(.84, .16, .42) : SUN);
  if(uLightMode==2)sun=normalize(vec3(-1.,.12,.15)); if(uLightMode==3)sun=normalize(vec3(-.25,.18,-1.));
  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = 0., ceiling = 45.;
  float rise = v.y - grade * v.z;
  float above = eye.y - grade * eye.z - ceiling;
  if (above > 0.)
    t = rise < 0. ? above / -rise : FAR + 1.;
  for (int i = 0; i < 2200; i++) {
    steps = i;
    if (t > FAR)
      break;
    vec3 p = eye + t * v;
    if (p.y - grade * p.z > ceiling + .01 && rise >= 0.) {
      t = FAR + 1.;
      break;
    }
    gap = p.y - height(p.xz);
    if (gap <= 0.) {
      hit = true;
      break;
    }
    lo = t;
    t += max((uReference ? .45 : 1.) *
                 max(UNIT * .0015, t * (i < (uReference ? 920 : 460) ? .0015 : .005)),
             min(gap / (.18 + max(0., -v.y) + (uReference ? SLOPE * 1.85 : SLOPE) * length(v.xz)),
                 FAR * .012));
    if (!uReference && i == 899)
      break;
  }

  vec3 color = sky(v, sun);
  if (hit) {
    for (int i = 0; i < 7; i++) {
      float m = (t + lo) * .5;
      vec3 p = eye + m * v;
      if (p.y > height(p.xz))
        lo = m;
      else
        t = m;
    }
    vec3 p = eye + t * v;
    vec2 q = p.xz;
    float px=t*.86/uResolution.y;
    float e=.032+px*1.24;
    vec2 d=vec2(e,0.);
    vec2 slope=vec2(height(q+d)-height(q-d),height(q+d.yx)-height(q-d.yx))/(2.*e);
    vec3 N=normalize(vec3(-slope.x,1.,-slope.y));
    float vis=1.;
    float lee=band(.24,.5,N.x);
    // Locate the occluding horizon and tighten the bracket around its peak.
    float peak=.22;
    float horizon=10.;
    for(float r=.22;r<112.;r=r*1.09+.062){
      float g=(p.y-height(q+sun.xz*r))/r+sun.y;
      if(g<horizon){peak=r;horizon=g;}
      if(horizon<-.027)break;
    }
    if(horizon>-.027 && horizon<.1){
      float width=peak*.093+.063;
      for(int k=0;k<6;k++){
        width*=.52;
        float center=peak;
        for(int side=-1;side<=1;side+=2){
          float r=center+width*float(side);
          float g=(p.y-height(q+sun.xz*r))/r+sun.y;
          if(g<horizon){peak=r;horizon=g;}
        }
      }
    }
    vis=band(-.018,.018,horizon);
    float footprint=px/max(.09,dot(-v,N));
    vec2 h=vec2(.008,0.);
    vec2 grad=vec2(ripples(q+h)-ripples(q-h),ripples(q+h.yx)-ripples(q-h.yx));
    N=normalize(N-vec3(grad.x,0.,grad.y)*.077*(1.-lee)*(1.-band(.021,.068,px)));
    vec3 sand=mix(vec3(.54,.17,.064),vec3(.97,.55,.246),.22+.55*fb(q*.085)+.18*fb(q*1.95));
    float flow=q.y+.19*q.x+.34*n(q*.56)+.1*n(q*1.9);
    float streak=fb(vec2(flow*4.,q.x*.78));
    float channel=fb(vec2(q.x*.37,flow*1.6));
    float toe=band(.2,.58,n(vec2(q.x*.34,q.y*.19)));
    float tongue=band(.38,.7,channel+.09*streak)*toe;
    sand*=1.+lee*(tongue-.3)*.24;
    float runout=band(.45,.72,n(vec2(flow*1.24,q.x*.74))+.16*streak);
    sand*=mix(vec3(1.),vec3(1.12,1.14,1.16),lee*runout);
    sand*=1.+lee*(streak-.5)*.29*(1.-band(.08,.48,footprint));
    float grit=n(q*94.)-.5;
    float coarse=n(q*32.)-.5;
    float lag=band(.47,.74,fb(q*vec2(3.,.9))+.08*ripples(q));
    sand*=1.-vec3(.11,.14,.16)*lag*(1.-lee)*(1.-band(.03,.16,footprint));
    sand*=1.+.27*grit*(1.-band(.006,.024,px))+.09*coarse*(1.-band(.017,.05,px));
    vec3 ambient=vec3(.09,.165,.38)*(.36+.64*N.y)+vec3(.115,.053,.024)*band(.06,.72,N.x)*(.5+.5*N.z);
    color=sand*(ambient+vec3(3.14,2.13,1.32)*vis*max(0.,dot(N,sun)));
    color=mix(color,vec3(.94,.72,.545),1.-exp(-.00235*t));
    if(uDebug==1)color=.5+.5*N;
    if(uDebug==2)color=vec3(float(steps)/900.,0.,t/FAR);
  } else if(uDebug==2)color=t<FAR?vec3(1,0,1):vec3(0);
  if(uDebug==0) color=aces(transport(color,eye,v,t));
  if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  return color;
}
void main(){
 vec2 q=gl_FragCoord.xy;
 vec2 offset=vec2(.21,.29);
 vec3 rgb=.5*(renderSand(q-offset)+renderSand(q+offset));
 fragColor=vec4(pow(max(rgb,0.),vec3(1./2.2)),1.);
}
