#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-08-tidal-marsh
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Coastal salt marsh at golden low tide: sinuous tidal creeks, glossy mudflats, golden Spartina sward.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uView, uLight, uDebug;
uniform float uTide, uTime;
uniform float uSlide;    // lateral camera translation in metres
uniform bool uReference; // finer primary traversal for intersection checks
uniform vec3 uEye, uTarget;
uniform int uLightMode,uCamMode;
out vec4 fragColor;
float phase;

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


const float UNIT = 23., FAR = 1300., SLOPE = 3.6, HAZE = 275., WDEPTH = 0.43;

const vec3 EYE = vec3(-8.45, 3.62, -13.1);
const vec3 LOOK = vec3(-.35, -.98, 15);
const vec3 CLOSE = vec3(-14.37, 2.15, -10.2);
const vec3 CLOOK = vec3(-8.5, -.48, -1.1);
const vec3 REVERSE = vec3(15, 5, 94);
const vec3 RLOOK = vec3(-3, 0, -30);
const vec3 SUN = vec3(.08, .125, 1);

float axis(float z){
  return 6.8*sin(.136*z+.35)+4.9*sin(.077*z-.2)+.9*sin(.28*z);
}
float height(vec2 q){
  vec2 p=q+vec2(3.*n(q*.098),2.*n(q*.13+6.))-vec2(1.5,1.);
  float x=p.x-axis(p.y);
  float bend=sign(x)*sin(.136*p.y+.35);
  float w=3.23+1.42*n(p*.066)+2.8*band(35.,125.,p.y);
  // Irregular edges of the accreting bar, strongest near low water
  float d=abs(x)-w+.52*(fb(q*.76)-.5)+.34*(n(q*1.34)-.5);
  float cut=band(-.75,.7,bend);
  float h=-.95+1.12*band(-3.4,.03,d)+.58*band(-.55,mix(4.4,.49,cut),d);
  // Side channels converge downstream. Measure from the mouth, independently of trunk curvature.
  for(int i=0;i<2;i++){
    float side=i==0?-1.:1.;
    float id=floor((p.y+side*10.+.56*side*p.x)/34.+.5);
    float mouth=34.*id-side*10.+6.*(hash(vec2(id,side))-.5);
    float r=side*(p.x-axis(mouth));
    float y=p.y-mouth+.56*r+2.5*sin(.4*r)+1.2*sin(.78*r);
    float a=abs(y)+.061*max(r,0.)+.24*max(0.,-r)*max(0.,-r);
    float tributary=-.51+1.34*band(.18,3.21,a);
    float join=max(0.,.53-abs(h-tributary));
    h=min(h,tributary)-join*join/2.12;
  }
  // A fan of draining cuts across the point bar. The two heads
  // converge on a common outfall. Distances are in metres.
  if(q.y<8. && q.y>-12. && q.x<1. && q.x>-16.){
    float r=-q.x-5.5;
    float g=q.y+3.42-.61*r+.58*sin(1.43*r)+.34*(n(q*1.7)-.5);
    float fork=g-.87*(r-1.57)+.19*sin(2.8*r);
    float a=min(abs(g),abs(fork)+.15+.75*max(0.,1.6-r));
    a+=.14*max(r,0.)+.87*max(0.,-r);
    float bed=-.19+.27*a+.88*band(.28,1.2,a);
    h=min(h,bed);
    // A breached sill and a scoured pool, widened on the outer bank.
    vec2 bar=q-vec2(-6.94,-3.99);
    float notch=length(vec2(bar.x+.78*bar.y,.67*bar.y))+.24*(n(q*2.3)-.5);
    h-=.23*(1.-band(.21,1.12,notch));
    float finger=abs(q.y+1.63+.83*sin(q.x*1.8)+.47*q.x+.22*fb(q*4.));
    h-=.28*(1.-band(.02,.45,finger))*band(-7.,-4.,q.x)*(1.-band(-3.7,-2.,q.x));
    float drain=abs(q.y+7.82-.76*(q.x+4.9)+.18*sin(q.x*3.3)+.38*fb(q*3.));
    drain+=.21*abs(q.x+5.3);
    h=min(h,-.104+.91*band(.24,1.07,drain));
  }
  // Runnels and small slump blocks on exposed sediment
  float mud=1.-band(.49,.76,h);
  h+=mud*(.057*(fb(q*5.2)-.5)+.019*(n(R*q*19.)-.5)+.11*(fb(q*1.4)-.5));
  // Drainage furrows break the lip of the mudflat below the root mat.
  vec2 flow=vec2(q.x*.7,q.y+.36*n(q*.86));
  float groove=band(.64,.89,n(flow*vec2(1.6,5.1)));
  groove=max(groove,.73*band(.69,.86,n(vec2(flow.x*2.9,(flow.y+.5*flow.x)*6.))));
  h-=.078*groove*mud*band(-.09,.33,h);
  // Broken peat blocks retained just below the eroding scarp
  float slump=band(.52,.77,fb(q*2.37+15.))*band(.21,.49,h)*(1.-band(.51,.79,h));
  h+=.235*slump;
  float scar=band(.49,.72,fb(R*q*1.19-3.));
  h-=.18*scar*band(.19,.51,h)*(1.-band(.66,.82,h));
  float pans=band(.64,.88,fb(q*.18+9.))*band(2.,5.,d);
  // Low, broken outer marsh at the edge of the sound
  h-=1.93*band(70.,126.,p.y+48.*fb(p*.041)+13.*sin(.048*p.x));
  return h-.78*pans+.24*(fb(q*.42)-.5)+.095*(fb(q*2.7)-.5)+.035*(n(q*10.)-.5)+.13*n(q*.16);
}
float water(vec2 p) { return .08 + .64 * clamp(uTide, -1., 1.); }

vec3 material(vec3 p, vec3 N, float px) {
  float f = fb(p.xz * 1.9);
  float grass = band(.46, .71, p.y + .20 * (f - .5));
  float wrack = fb(p.xz * .15);
  // Rich golden-olive cordgrass (Spartina) & russet glasswort patches
  vec3 cordgrass = mix(vec3(.085, .135, .036), vec3(.36, .27, .078), wrack + .32 * (f - .5));
  vec3 glasswort = vec3(.24, .105, .052);
  vec3 sward = mix(cordgrass, glasswort, band(.58, .82, fb(p.xz * .09 + 4.)) * .45);
  vec3 mud = mix(vec3(.078, .064, .048), vec3(.19, .155, .105), f) *
             (.84 + .16 * band(.04, .55, p.y - water(p.xz)));
  return mix(mud, sward*mix(.29,.94,band(.016,.045,px)), grass);
}

float blades(vec2 q, float px) {
  float clump = fb(q * 2.3);
  vec2 blade = vec2(q.x + .43 * q.y, q.y) * vec2(41., 9.);
  return (n(blade + 3. * clump) - .5) * (.4 + clump) * (1. - band(.007, .085, px));
}

float vaporField(vec2 p){
  float h=fb(p+.72*fb(p*1.45));
  return .70*h+.22*fb(p*4.+h)+.08*fb(p*15.);
}
vec3 sky(vec3 v,vec3 sun){
  float y=max(v.y,0.),s=sat(dot(v,sun));
  vec3 glow=vec3(1.,.52,.19);
  vec3 base=mix(vec3(1.48,.871,.47),vec3(.067,.198,.37),band(.0,.266,y));
  base+=glow*(.66*pow(s,15.)+1.6*pow(s,180.));
  vec2 q=vec2(v.x,y)*vec2(5.7,8.3)+vec2(15.7,8.9);
  q=R*q+vec2(.76,.94)*fb(q*1.12);
  float f=fract(uTime/3.);
  vec2 drift=vec2(.099,.054);
  // Advect two samples and dissolve across the wrap at matching speed.
  float density=mix(vaporField(q-drift*f),vaporField(q+drift*(1.-f)),band(.12,.88,f));
  vec3 cloud=mix(vec3(1.95,1.21,.68),vec3(.254,.295,.394),band(.5,.695,density));
  base=mix(base,cloud+.53*glow*pow(s,32.),band(.494,.62,density)*band(.019,.13,y)*.90);
  base+=glow*(3.*pow(s,1220.)+12.*band(.99991,.99996,s));
  // Low wooded barrier islands across the sound
  for(int j=0;j<3;j++){
    float k=float(j);
    vec2 a=v.xz*(4.+k*4.)+k*47.;
    float crest=(.059-.022*k)*fb(a)+.005*n(a*43.)*band(.22,.65,n(a*5.))+.002*n(a*117.)-.006;
    float point=band(.15+.076*k,.69+.073*k,v.x+.19*fb(a*.56));
    crest*=.26+.8*point;
    crest+=.028*point*(1.-.46*k)+.022*band(.66,.96,v.x)*(1.-.35*k)+.012*(fb(a*.36)-.64);
    crest-=.016*k*band(.31,.52,-v.x);
    crest+=.006*band(.56,.73,n(a*3.))*fb(a*23.);
    float trees=fb(a*vec2(13.,17.)+y*vec2(64.,235.));
    vec3 hill=mix(vec3(.52,.47,.46),vec3(.077,.117,.127),k*.47);
    hill*=.42+.69*fb(a*.8)+.12*trees+.08*band(.0,.013,crest-y);
    hill+=vec3(.082,.079,.074)*(1.-band(0.,.012,y));
    hill+=glow*(.31+.72*fb(a*.63))*pow(s,27.)*(.83-.29*k);
    base=mix(base,hill,1.-band(crest-.0015,crest+.0015,y));
  }
  return base;
}

vec3 aces(vec3 x) {
  const mat3 m1 = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 m2 = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 v = m1 * x;
  vec3 a = v * (v + .0245786) - .000090537;
  vec3 b = v * (.983729 * v + .4329510) + .238081;
  return clamp(m2 * (a / b), 0., 1.);
}

// Integrate grass front to back on world-anchored vertical sections.
vec3 grassLayer(vec3 eye,vec3 v,float end,vec3 bg,vec3 sun,vec3 f){
  if(end>65. || v.y>=-.01)return bg;
  bool rot=abs(f.x)>abs(f.z);
  float speed=rot?v.x:v.z;
  if(abs(speed)<.001)return bg;
  float origin=rot?eye.x:eye.z;
  float start=max(0.,(eye.y-2.07)/-v.y);
  float spacing=.078;
  float row=floor((origin+start*speed)*sign(speed)/spacing);
  vec4 acc=vec4(0.);
  for(int j=0;j<240;j++){
    float layer=(row+float(j))*sign(speed);
    float dist=((layer+.9*hash(vec2(layer,32.)))*spacing-origin)/speed;
    if(dist<=0.)continue;
    if(dist>end || acc.a>.99) break;
    vec3 p=eye+v*dist;
    if(p.y<.22)break;
    float lateral=rot?p.z:p.x;
    float px=dist/uResolution.y;
    for(int i=-1;i<=1;i++){
      vec2 id=vec2(floor(lateral/.175)+float(i),layer);
      float seed=hash(id);
      float anchor=(id.x+.14+.72*hash(id+3.))*.175;
      float x=lateral-anchor;
      // The anchor of the first omitted cell lies at least 199 mm away.
      // Limit the maximum leaf reach below this before coverage filtering.
      if(abs(x)>.199)continue;
      vec2 q=rot?vec2(p.x,anchor):vec2(anchor,p.z);
      float root=height(q);
      float dy=p.y-root;
      if(root<.28 || dy<-.21 || dy>.89)continue;
      float clump=fb(q*1.13);
      float colony=fb(q*.49+7.);
      float exposure=fb(R*q*vec2(.32,.84)+.47*clump);
      float flattened=band(.55,.77,exposure+.25*(.79-root)+.09*(seed-.5));
      float cover=band(.41,.64,root+.28*(clump-.5)+.13*(seed-.5));
      float scour=band(.48,.76,colony+.26*(clump-.5));
      float fringe=band(.28,.44,root)*(1.-band(.45,.65,root));
      float wet=1.-band(.53,.86,root);
      float lodging=band(.57,.77,fb(q*vec2(.44,1.91)+5.));
      // Individual exposed rhizomes hang from the peat lip.
      if(fringe>.07 && seed<.81){
        float u=-dy/(.074+.125*seed);
        if(u>0. && u<1.){
          float arc=(hash(id+19.)-.5)*.29*sqrt(u)+.009*sin(12.*u);
          float w=.007*(1.-.86*u);
          float aa=max(.001,px);
          float alpha=fringe*(1.-band(w-aa,w+aa,abs(x-arc)))*sat(w/aa*1.6);
          acc.rgb+=alpha*(1.-acc.a)*vec3(.153,.089,.043)*(.45+seed);
          acc.a+=alpha*(1.-acc.a);
        }
      }
      if(dy<0.)continue;
      lodging=max(lodging,max(.93*scour,flattened));
      // Remnants of the last spring tide lodged across the scarp.
      float wrack=band(.34,.53,root)*(1.-band(.56,.74,root))*
                  band(.42,.71,exposure+.23*(seed-.5));
      if(wrack>.02 && dy<.124){
        for(int j=0;j<7;j++){
          vec2 key=id+float(j)*19.1;
          float l=.053+.104*hash(key+9.);
          float u=x/l;
          float strand=.008+.069*hash(key)+.009*(1.-u*u)+.005*sin(6.*u+seed*14.)+.081*u*(hash(key+6.)-.5);
          float aa=max(.001,px*.7);
          float mat=wrack*(1.-band(.84,1.,abs(u)))*
                    (1.-band(.003-aa,.003+aa,abs(dy-strand)))*sat(.005/aa);
          acc.rgb+=mat*(1.-acc.a)*vec3(.39,.229,.099)*(.23+.56*hash(key+12.));
          acc.a+=mat*(1.-acc.a);
        }
      }
      float len=cover*(.056+.56*clump+.25*seed)*(1.-.87*lodging);
      if(seed<.31*scour+.24*flattened)continue;
      if(dy>len*1.18||len<.018)continue;
      float h=max(0.,dy/len);
      float gust=phase-1.22*q.x-.84*q.y+clump;
      float wind=(.062*sin(gust)+.019*sin(2.*gust-q.x*.94))*(1.-lodging);
      float lean=.011+.087*flattened+wind+.167*(n(q*1.9)-.5)+.074*(seed-.5);
      float dry=band(.13,.91,.31*fb(q*.26)+.28*seed+.3*colony+1.26*(root-.8));
      vec3 pigment=mix(vec3(.085,.149,.037),vec3(.62,.327,.083),dry);
      pigment=mix(pigment,vec3(.28,.112,.044),wet*.56+lodging*.34);
      float direct=band(-.19,.34,p.y+sun.y*.89-height(q+sun.xz*.89)-.22);
      vec3 c=pigment*(.33+1.05*h*h)*(.52+1.36*direct);
      for(int k=0;k<16;k++){
        vec2 key=id+float(k)*17.68;
        float a=hash(key+2.),b=hash(key+9.);
        float z=h/(.33+.81*a);
        if(z>=1.)continue;
        float spread=(b-.5)*(.063+.077*seed+(.078+.148*colony)*z*z+.058*z);
        float bend=spread+.022*(a-.5)*sin(4.5*z)+lean*h*(.5+.5*h);
        float dx=x-bend*inversesqrt(1.+18.5*bend*bend);
        float aa=max(.00075,px*.68)*(1.+z*z*.53);
        float w=(.0021+.003*hash(key+7.))*(1.-z*z);
        // A minority of intact flowering culms carry narrow panicles.
        float head=band(.86,.97,a)*band(.26,.68,hash(key+54.))*band(.78,.87,z)*(1.-band(.93,1.,z))*(1.-lodging);
        w+=head*(.0029+.0011*sin((102.+29.*b)*z+seed*31.));
        float alpha=(1.-band(w-aa,w+aa,abs(dx)))*sat(w/aa*1.88);
        float opacity=alpha*(1.-acc.a)*(1.-band(.176,.199,abs(x)));
        acc.rgb+=opacity*(c*(.35+hash(key+21.)*1.24)+head*vec3(.102,.059,.012)*direct);
        acc.a+=opacity;
      }
    }
  }
  return mix(acc.rgb+bg*(1.-acc.a),bg,band(30.,65.,end));
}

vec3 render(vec2 pixel) {
  phase=6.2831853*fract(uTime/3.);
  vec3 eye = EYE, look = LOOK;
  if (uView == 1 || uCamMode==1) {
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

  }
  vec3 f = normalize(look - eye),
       right = normalize(cross(abs(f.y) > .999 ? vec3(0, 0, 1) : vec3(0, 1, 0), f)),
       up = cross(f, right);
  eye += uSlide * right;
  vec2 uv = (2. * pixel - uResolution) / uResolution.y;
  vec3 v = normalize(f + .50 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLight == 2 ? vec3(.8, .17, .4) : uLightMode==2 ? vec3(.96,.12,.2) : uLightMode==3 ? vec3(.51,.09,1.) : SUN);

  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = 0., ceiling = 1.65;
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
    gap = p.y - max(height(p.xz), water(p.xz));
    if (gap <= 0.) {
      hit = true;
      break;
    }
    lo = t;
    t += max((uReference ? .45 : 1.) *
                 max(UNIT * .0006, t * (i < (uReference ? 920 : 460) ? .0015 : .005)),
             min(gap / (.18 + max(0., -v.y) + (uReference ? SLOPE * 1.85 : SLOPE) * length(v.xz)),
                 FAR * .012));
    if (!uReference && i == 899)
      break;
  }

  vec3 sunCol = uLight == 1 ? vec3(1.55, 1.50, 1.38) : vec3(2.35, 1.58, .92);
  vec3 skyAmb = vec3(.34, .43, .59);
  vec3 color = sky(v, sun);

  if (hit) {
    for (int i = 0; i < 7; i++) {
      float m = (t + lo) * .5;
      vec3 p = eye + m * v;
      if (p.y > max(height(p.xz), water(p.xz)))
        lo = m;
      else
        t = m;
    }
    vec3 p = eye + t * v;
    vec2 q = p.xz;
    float ground = height(q), level = water(q), depth = max(0., level - ground);
    float footprint = max(.0001, t / uResolution.y);
    float e = max(UNIT * .0005, footprint * .72);
    vec2 dx = vec2(e, 0.);
    float hx = height(q + dx) - height(q - dx), hz = height(q + dx.yx) - height(q - dx.yx);
    vec3 normal = normalize(vec3(-hx, 2. * e, -hz));
    vec3 albedo = material(vec3(q.x, ground, q.y), normal, footprint);
    float grain = fb(q / (UNIT * .027));
    float bumpScale = UNIT * .025;
    vec2 b = q / bumpScale + vec2(p.y / bumpScale * .65, 0.);
    float fade = 1. - band(.12, .8, footprint / bumpScale);
    normal = normalize(
        normal +
        fade * .24 * vec3(n(b + .1) - n(b - .1), 0., n(b + vec2(.1, -.1)) - n(b - vec2(.1, -.1))));
    albedo *=
        .88 + .19 * grain + .12 * (n(b * 6.) - .5) * (1. - band(.03, .18, footprint / bumpScale));
    albedo *= 1. + .8 * blades(q, footprint) * band(.55, .82, p.y);

    float vis = 1.;
    float reach = UNIT * .015;
    for (int i = 0; i < 64; i++) {
      vec3 a = p + sun * reach;
      float g = a.y - height(a.xz);
      vis = min(vis, sat(.5 + g / (UNIT * .003 + reach * .055)));
      if (vis < .001 || a.y>1.37)
        break;
      reach += clamp(g * .57, reach * .095 + UNIT * .004, reach * .25 + UNIT * .032);
    }
    float nd = max(dot(normal, sun), 0.);
    vec3 illum = skyAmb * (.45 + .55 * normal.y) + sunCol * nd * vis;
    color = albedo * illum;
    // Glossy wet intertidal mudbank sheen + backlit golden grass glow
    float wetMud = (1. - band(.50, .82, ground)) * (1. - band(.04, .65, ground - level));
    float silt=fb(q*vec2(16.,24.)+p.y*15.);
    float damp=1.-band(.0,.57,ground-level+.26*(silt-.5));
    float gritty=(n(q*68.+p.y*37.)-.5)*(1.-band(.006,.034,footprint));
    float wash=1.-band(.44,.69,ground);
    color*=1.+wash*(1.05*(silt-.5)+.47*gritty);
    float film=damp*wash*band(.25,.69,silt+.19*gritty+.41*(fb(q*2.1)-.5));
    vec3 reflectedClay=mix(vec3(.13,.17,.215),vec3(.43,.34,.26),vis);
    color+=reflectedClay*(.12+.66*film*film)*wash*damp*(.23+.77*normal.y*normal.y);
    color*=1.-.36*wash*band(.42,.66,ground);
    color+=vec3(.05,.042,.025)*wash*band(.68,.82,silt+gritty*.3);
    vec3 hv = normalize(sun - v);
    color += sunCol * pow(max(dot(normal, hv), 0.), 48.) * wetMud * vis * .16;
    float swardBack = band(.46, .71, ground) * pow(sat(dot(v, sun)), 3.2) * vis;
    color += albedo * vec3(1.5, 1.3, .5) * swardBack * .55;

    if (depth > 0.) {
      // Crossed packets of wind ripples, shorter waves attenuate in the shallows
      vec2 slope=vec2(0.);
      float fetch=band(.0,.31,depth);
      float extent=footprint/max(.11,-v.y)*.72;
      for(int j=0;j<9;j++){
        float k=float(j),freq=5.*exp(.353*k);
        float yaw=.24+.68*sin(4.8*k+1.4)+.28*sin(k*1.87);
        vec2 dir=vec2(sin(yaw),cos(yaw));
        if(extent*freq>=3.) break;
        float angle=dot(q,dir)*freq+3.85*fb(R*q*(.43+.226*k)+k*13.)-phase*(1.+floor(.54*k));
        slope+=dir*cos(angle)*(.009+.00079*k)*(.48+n(q*(.8+.39*k)+k))*(1.-band(.8,3.,extent*freq));
      }
      slope.y+=.008*band(30.,82.,t)*cos(q.y*1.7+3.*n(q*.16)-phase)*(1.-band(1.,4.,extent));
      slope*= (.55+1.08*fb(q*.63))*(.22+.78*fetch);
      vec3 wn=normalize(vec3(slope.x,1.,slope.y));
      vec3 refl=reflect(v,wn);
      // Integrate the reflected sky over the unresolved capillary slopes.
      vec3 reflected=sky(refl,sun)*.46;
      vec3 lobe=vec3(.013,.032,-.004);
      reflected+=.27*(sky(normalize(refl+lobe),sun)+sky(normalize(refl-lobe),sun));
      vec3 skylight=mix(vec3(1.27,.88,.63),vec3(.12,.24,.35),band(.04,.52,refl.y));
      reflected=mix(reflected,skylight,.53*band(.14,.47,refl.y));
      float farWater=band(38.,135.,t);
      vec3 blur=vec3(0.);
      if(farWater>0.)for(int j=-2;j<=2;j++){
        float y=refl.y+float(j)*.014;
        blur+=sky(normalize(vec3(refl.x,y,refl.z)),sun)*.2;
      }
      reflected=mix(reflected,blur*.81,farWater);
      float occ=0.;
      float reachR=.07;
      for(int j=0;j<22;j++){
        vec3 b=p+refl*reachR;
        if(b.y>1.35) break;
        float bank=height(b.xz);
        occ=max(occ,band(-.077-.061*reachR,.07+.061*reachR,bank+.23*band(.5,.8,bank)-b.y));
        reachR=reachR*1.23+.05;
      }
      reflected=mix(reflected,vec3(.088,.084,.072)*(.79+.38*n(q*.89+refl.xz*6.)),occ);
      float fres=.079+.91*pow(1.-sat(dot(-v,wn)),4.);
      vec3 body=mix(albedo*.52,vec3(.057,.099,.091),1.-exp(-depth*4.))*(.5+.5*vis);
      color=mix(body,reflected,fres)+sunCol*pow(sat(dot(refl,sun)),2400.)*vis*2.;
      // The shallow margin shares the bed colour, with a thin sky reflection.
      vec3 edge=albedo*illum*.63+vec3(.038,.045,.048)*(.4+.6*vis);
      color=mix(edge,color,band(0.,.055,depth));
    }
    color=grassLayer(eye,v,t,color,sun,f);
    // Resolve the far turf as a canopy, where separate blades undersample.
    float farMat=band(26.,57.,t)*band(.39,.78,ground)*band(-.04,.08,ground-level);
    vec3 farSward=mix(vec3(.076,.079,.038),vec3(.33,.227,.082),fb(q*.13))*(.65+.49*vis);
    color=mix(color,farSward,.73*farMat);
    float haze = 1. - exp(-t / HAZE);
    color = mix(color, vec3(.235,.219,.195)+vec3(.64,.32,.11)*pow(sat(dot(v,sun)),22.), haze);
    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 2200. : 900.), sat(depth / WDEPTH), t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);
  if (uDebug == 0)
    color = aces(color * 1.05);
  if(uLightMode==1)color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  return pow(max(color, 0.), vec3(1. / 2.2));
}
void main(){
  vec2 pixel=gl_FragCoord.xy;
  vec3 sum=vec3(0.);
  int samples=uDebug==0 ? 2 : 1;
  for(int index=0;index<samples;index++){
    sum+=render(pixel+vec2(.42,.52)*(float(index)-.5*float(samples-1)));
  }
  fragColor=vec4(sum/float(samples),1.);
}
