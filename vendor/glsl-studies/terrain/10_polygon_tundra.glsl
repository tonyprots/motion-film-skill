#version 300 es
// Credits: https://github.com/gokayfem/glsl-studies/blob/main/credit.md#shader-terrain-lib-10-polygon-tundra
// Hash functions adapted from David Hoskins, Hash without Sine (MIT).
// ACES fitted transform by Stephen Hill, published in Baking Lab (MIT).
// See THIRD_PARTY_NOTICES.md in the repository for source links and notices.
precision highp float;
precision highp int;

// Arctic low-centre ice-wedge polygon tundra in golden autumn light with wind-ruffled thaw ponds.
// World coordinates in metres; +Y up. See terrain/README.md.
uniform vec2 uResolution;
uniform int uView, uLight, uDebug;
uniform float uTime;
uniform float uSlide;    // lateral camera translation in metres
uniform bool uReference; // finer primary traversal for intersection checks
uniform vec3 uEye, uTarget;
uniform int uCamMode,uLightMode;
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

vec3 cells(vec2 p) {
  vec2 b = floor(p);
  float a = 8., c = 9., k = 0.;
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++) {
      vec2 id = b + vec2(i, j);
      float h = hash(id);
      vec2 v = id + .12 + .76 * vec2(h, hash(id + 37.)) - p;
      float d = dot(v, v);
      if (d < a) {
        c = a;
        a = d;
        k = h;
      } else
        c = min(c, d);
    }
  return vec3(sqrt(a), sqrt(c) - sqrt(a), k);
}

const float UNIT = 16., FAR = 1700., SLOPE = 2.8, HAZE = 645., WAVE = 1.1, WDEPTH = .067;
const vec3 WATERC = vec3(.018,.092,.114);
const vec3 EYE = vec3(24, 9.6, 87);
const vec3 LOOK = vec3(9, 0, 59);
const vec3 CLOSE = vec3(21, .87, 77.2);
const vec3 CLOOK = vec3(18, .05, 74.6);
const vec3 REVERSE = vec3(14, 4, 105);
const vec3 RLOOK = vec3(-5, 0, -15);
const vec3 SUN = vec3(-.80, .24, -.55);

vec3 frost(vec2 p) { return cells(R*p / vec2(13.,10.) + .23*vec2(n(p*.088),n(p*.093+63.))+.08 + .087*vec2(n(p*.46),n(p*.46+71.))); }

float hummock(vec2 p){
  vec3 tuft=cells(p*2.65+.32*vec2(n(p*2.),n(p*3.+33.)));
  return (1.-band(.07,.48,tuft.x))*(.35+.65*tuft.z);
}
float height(vec2 p) {
  // Irregular low bluff on the far shore and a tapering, eroded spit.
  float r=length(p),front=0.,upland=0.,divide=0.;
  if(r>90.){
    front=band(94.,225.,r+39.*(fb(p*.028)-.5)+18.*sin(.038*p.x))*(2.+13.*fb(p*.012)-4.*n(p*.035));
    upland=band(270.,590.,r)*(9.+47.*ridge(p*.0041)+5.*fb(p*.052));
    divide=band(650.,1050.,r)*(30.+104.*fb(p*.004)+17.*ridge(p*.021));
    if(r>160.) return front+max(upland,divide)-.171;
  }
  vec3 c = frost(p);
  float regional = 1.22*(fb(p*.016)-.5)+.31*(n(p*.048)-.5);
  float age = band(.22,.74,n(p*.058+91.));
  // Thawed sections lose flank support and drain into the nearest hollow.
  float melt=band(.536,.797,.52*n(p*.123+9.)+.34*n(p*.41+11.)+.14*n(p*1.15));
  float breach=band(.38,.71,.68*fb(p*.115+27.)+.32*n(p*.29+17.));
  float shoulder=n(p*.21+5.);
  float width=.052+.145*shoulder+.045*age;
  float rim = (.30+.23*age)*exp(-sq((c.y-width-.055*(n(p*1.6)-.5))/(.062+.164*n(p*.24+3.)+.098*melt)));
  rim*=(1.-.97*melt)*(1.-.94*breach);
  float trough = (.067+.19*age)*exp(-c.y*(8.+16.*shoulder));
  if(r>90.){
    regional=mix(regional,front+max(upland,divide),band(90.,145.,r));
    rim*=1.-band(95.,160.,r);
    trough*=1.-band(95.,160.,r);
  }

  float runnel=exp(-sq((p.x-12.+.49*(p.y-63.)+2.*sin(.63*p.y))/(.73+1.35*n(p*.28))));
  // Shore of a larger thermokarst lake. Slumped, flooded wedges disappear under the lake.
  float lake=p.y+.35*p.x>48.?0.:band(0.,15.,39.-p.y-.35*p.x+17.*(fb(p*.049)-.5));
  rim*=1.-lake;
  vec2 spit=p-vec2(39.,-28.);
  spit.y+=.43*spit.x+9.*(fb(p*.043)-.5);
  float headland=exp(-sq(spit.x/52.)-sq(spit.y/15.));
  float bluff=headland<.0001?0.:headland*(2.2+4.2*fb(p*.054)+.57*n(p*.45))*(1.-band(110.,155.,r));
  float soil=bluff+regional-.65*lake*(1.-band(110.,150.,r))-.171-.21*runnel*band(40.,55.,p.y)*(1.-band(66.,73.,p.y)) - .22*exp(-sq(length((p-vec2(14,68))/9.)))
    + rim*(.53+.72*n(p*.43)) - trough*(.46+.45*age)+(-.068*melt-.073*breach)*(1.-band(84.,140.,r))+.26*(fb(p*1.2)-.5)*(1.-band(94.,160.,r));
  if(r<114.) soil+=(1.-band(65.,114.,r))*band(-.085,.08,soil)*
    (.115*hummock(p)*(.22+.86*band(.24,.77,n(p*.83)))+.034*(n(p*17.)-.5));
  return soil;
}
float water(vec2 p) { return 0.; }

vec3 material(vec3 p, vec3 N, float px) {
  vec2 q=p.xz;
  float mat=fb(q*.53), crown=hummock(q);
  float fleck=mix(fb(q*8.),.5,band(.033,.105,px));
  float waterline=p.y+.125*(fleck-.5);
  vec3 peat=vec3(.069,.044,.027);
  vec3 moss=mix(vec3(.044,.084,.026),vec3(.32,.315,.078),band(.28,.69,mat+.24*(fleck-.5)));
  vec3 sedge=mix(vec3(.21,.097,.025),vec3(.64,.40,.115),crown*.53+fleck*.47);
  vec3 heath=mix(vec3(.16,.028,.011),vec3(.45,.12,.036),fleck);
  float dry=band(.064,.29,waterline+.26*(mat-.5));
  vec3 matColor=mix(moss,sedge,band(.14,.70,crown+.38*dry));
  matColor=mix(matColor,heath,dry*band(.29,.64,fb(q*.92+14.)+.24*(fleck-.5)));
  matColor=mix(peat,matColor,band(-.032,.086,waterline)*band(.53,.87,N.y));
  // Bleached lichen on drained, exposed crowns. Small cushions interrupt red heath.
  float exposed=band(.15,.32,waterline)*band(.65,.95,N.y);
  float lichen=band(.54,.73,.66*fb(q*1.44-63.)+.34*fleck);
  matColor=mix(matColor,vec3(.32,.318,.215),exposed*lichen*.82);
  return matColor*(.66+.48*fleck+.34*crown);
}

float clasts(vec2 q, float diameter, float px) {
  vec3 c = cells(q / diameter);
  float support = 1. - band(.16, .43, c.x);
  return (support * (.4 + c.z) * (.48 + .52 * n(q / diameter * 4.)) - .17) *
         (1. - band(.12, .9, px / diameter));
}
float blades(vec2 q, float px) {
  float clump = fb(q * 2.3);
  vec2 blade = vec2(q.x + .43 * q.y, q.y) * vec2(41., 9.);
  return (n(blade + 3. * clump) - .5) * (.4 + clump) * (1. - band(.007, .085, px));
}

vec3 sky(vec3 v, vec3 sun) {
  float y = max(.001, v.y);
  float s = max(dot(v, sun), 0.);
  // Crisp sub-Arctic golden-hour sky
  vec3 zenith = vec3(.036, .147, .32);
  vec3 horizon = mix(vec3(.44,.69,1.), vec3(.96, .76, .62), pow(s, 2.4));
  vec3 c = mix(horizon, zenith, pow(sat(y), .46));
  c += vec3(.35, .25, .14) * pow(s, 6.) * (1. - .55 * sat(y));
  vec2 q = v.xz / (y + .055);
  q = R * q * vec2(.72, 1.40) + vec2(40., 9.);
  float flow=fract(uTime/3.);
  vec2 drift=vec2(.093,.021);
  vec2 a=q-drift*flow,b=a+drift;
  float cloud=.68*fb(q*.74)+mix(.22*fb(a*3.1)+.10*n(a*11.),.22*fb(b*3.1)+.10*n(b*11.),band(0.,1.,flow));
  float vapor = band(.41, .63, cloud) * band(.01, .15, y);
  vec3 cDark = mix(vec3(.18,.24,.36), vec3(.45,.36,.345), pow(s, 2.5));
  vec3 cLit = vec3(1.38,1.23,1.08);
  c = mix(c, mix(cDark, cLit, band(.45, .68, cloud) * (.55 + .45 * pow(s, 2.))), vapor * .90);
  c += vec3(.68, .46, .20) * pow(s, 24.) + vec3(3.2, 2.5, 1.7) * band(.99965, .99995, s);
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

// Sample thin sedge fans in staggered vertical sections, back to front.
vec3 sedges(vec3 eye,vec3 v,float t,vec3 color,vec3 sun,float vis){
  float phase=6.2831853*fract(uTime/3.);
  bool z=abs(v.z)>.32;
  vec2 a=z?eye.zx:eye.xz, d=z?v.zx:v.xz;
  float grid=.098;
  float cell=floor((a.x+t*d.x)/grid);
  for(int i=0;i<12;i++){
    float row=cell-sign(d.x)*float(i);
    float axis=(row+.16+.68*hash(vec2(row,65.)))*grid;
    float dist=(axis-a.x)/d.x;
    if(dist>t || dist<.05) continue;
    float x=a.y+dist*d.y;
    float shift=hash(vec2(row,31.));
    vec2 id=vec2(row,floor(x/grid+shift));
    float seed=hash(id+15.);
    float center=(id.y+.36+.28*seed-shift)*grid;
    vec2 q=z?vec2(center,axis):vec2(axis,center);
    if(eye.y+v.y*dist>.752) continue;
    float root=height(q)-.019;
    float habitat=band(-.105,.002,root)*(1.-band(.18,.38,root));
    float colony=band(.31,.72,fb(q*.98+2.));
    float h=(.094+.174*hash(id+57.))*habitat*(.15+.98*colony)*band(.12,.46,seed+.37*colony);
    float y=eye.y+v.y*dist-root;
    if(y<0. || y>=h || y+root<0.)continue;
    float u=y/h;
    float gust=sin(phase-dot(q,vec2(1.4,.72))+.53*seed);
    float splay=.004+.023*sqrt(u)*(.38+.82*hash(id+83.));
    float lean=.015*(n(q*2.4)-.42)+.011*gust;
    float local=x-center-u*u*(lean+.019*(seed-.5));
    float px=max(.0006,dist/uResolution.y);
    float opacity=0., tone=0.;
    for(int j=0;j<9;j++){
      float rnd=hash(id+float(j)*37.);
      float f=2.*hash(id+float(j)*17.+33.)-1.;
      float top=.36+.64*rnd;
      float w=.00175*(1.-.87*u);
      float gap=abs(local-f*splay*(.67+u)-.011*sin(5.*u+6.*rnd)*u);
      float leaf=(1.-band(top-.09,top,u))*(1.-band(w-px,w+px,gap))*min(1.,2.*w/px);
      leaf*=band(.002,.025,y+root)*(1.-band(.031,.047,abs(x-center)));
      opacity+=leaf;
      tone+=leaf*rnd;
    }
    vec3 straw=mix(mix(vec3(.072,.064,.012),vec3(.20,.08,.02),seed),mix(vec3(.46,.43,.13),vec3(.98,.62,.19),seed),.52*u+.48*tone/max(.001,opacity));
    color=mix(color,straw*(.10+.86*u)*(.57+.83*vis)*(.56+.64*seed),sat(opacity)*(1.-band(10.,26.,t)));
  }
  return color;
}
void main() {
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
  } else {
    eye.y += height(eye.xz);
    look.y += height(look.xz);
  }
  vec3 f = normalize(look - eye),
       right = normalize(cross(abs(f.y) > .999 ? vec3(0, 0, 1) : vec3(0, 1, 0), f)),
       up = cross(f, right);
  eye += uSlide * right;
  vec2 uv = (2. * gl_FragCoord.xy - uResolution) / uResolution.y;
  vec3 v = normalize(f + .50 * (uv.x * right + uv.y * up));
  vec3 sun = normalize(uLight == 1 ? vec3(.32, .94, -.34)
                                   : uLightMode==3 ? normalize(look-eye)*vec3(1,0,1)+vec3(0,.18,0) : uLightMode==2 || uLight == 2 ? vec3(.8, .17, .4) : SUN);

  float t = 0., lo = 0., gap = 0.;
  bool hit = false;
  int steps = 0;
  float grade = 0., ceiling = 205.;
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
    if(length(p.xz)>165. && !uReference) t+=max(.004*t,gap*.58);
    else t += max((uReference ? .45 : 1.) *
                 max(UNIT * .0005, t * (i < (uReference ? 920 : 460) ? .0015 : .005)),
             min(gap / (.18 + max(0., -v.y) + (uReference ? SLOPE * 1.85 : SLOPE) * length(v.xz)),
                 FAR * .012));
    if (!uReference && i == 899)
      break;
  }

  vec3 sunCol = uLight == 1 ? vec3(1.55, 1.50, 1.38) : vec3(2.35, 1.58, .92);
  vec3 skyAmb = vec3(.32,.435,.585);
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
    float e = max(.008, footprint * (1.13+3.*band(75.,265.,t)));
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
    albedo *= 1. + .54 * blades(q, footprint) + .38 * clasts(q, .50, footprint);

    float vis = 1.;
    vec2 fine=(q+vec2(.41,-.72)*ground)*86.;
    float micro=1.-band(.003,.016,footprint);
    if(micro>.0){
      vec3 cushion=cells((q+vec2(.26,-.48)*ground)*53.);
      float bud=(1.-band(.08,.54,cushion.x))*cushion.z*band(.26,.72,fb(q*4.3));
      albedo*=1.+micro*(bud-.12)*.72;
      albedo+=vec3(.016,.014,.007)*bud*micro*band(.01,.11,ground);
    }
    normal=normalize(normal+micro*.83*vec3(n(fine)-.5,0.,n(fine+19.)-.5));
    albedo*=1.+micro*(n(fine+41.)-.5)*.86;
    vec3 uplandColor=mix(vec3(.048,.056,.037),vec3(.31,.182,.086),sat(.77*fb(q*.056)+.36*(fb(q*.32)-.4)));
    albedo=mix(albedo,uplandColor,band(76.,158.,t));
    float reach = .062;
    for (int i = 0; i < 64; i++) {
      vec3 a = p + sun * reach;
      float g = a.y - height(a.xz);
      vis = min(vis, sat(.5 + g / (UNIT * .003 + reach * .055)));
      if (vis < .001)
        break;
      reach += clamp(g * .57, reach * .095 + UNIT * .004, reach * .25 + UNIT * .032);
    }
    vis=mix(vis,.89,band(155.,295.,t));
    float nd = max(dot(normal, sun), 0.);
    vec3 illum = skyAmb * (.45 + .55 * normal.y) + sunCol * nd * vis;
    color = albedo * illum;

    if (depth > 0.) {
      float clock=6.2831853*fract(uTime/3.);
      float wind=.58+.26*sin(dot(q,vec2(.55,.31))-clock+3.*n(q*.29));
      float projected=footprint/max(.06,-v.y);
      float amp=band(.0,.090,depth)*wind*(1.-band(.14,.59,projected));
      vec2 slope=vec2(.019,.013)*cos(dot(q,vec2(3.42,2.14))-3.*clock+6.*fb(q*.57));
      slope+=vec2(.014,.017)*cos(dot(q,vec2(6.3,9.2))-5.*clock+3.*n(q*.6))*
             (1.-band(.025,.15,footprint/max(.1,-v.y)));
      slope+=vec2(.018,.004)*cos(dot(q,vec2(22.,4.))-7.*clock+4.*n(q*1.2))*
             (1.-band(.018,.085,footprint/max(.15,-v.y)));
      slope+=vec2(.006,.003)*sin(dot(q,vec2(1.56,.46))-2.*clock+4.*fb(q*.32));
      vec2 swell=vec2(.011,.006)*sin(dot(q,vec2(.42,.18))-clock+7.*fb(q*.225))*(.22+.94*n(q*.24))
        *band(.09,.23,projected)*(1.-band(.68,1.8,projected))*band(.0,.13,depth);
      // Short wind riffles lose contrast beyond their projected wavelength.
      slope+=vec2(.013,-.006)*sin(dot(q,vec2(36.,-16.))-9.*clock+5.*fb(q*2.3))*(1.-band(.010,.058,projected));
      slope+=vec2(.018,.004)*cos(dot(q,vec2(13.,3.))-5.*clock+6.*fb(q*.87))*(1.-band(.042,.22,projected));
      vec3 wn=normalize(vec3(amp*slope.x+swell.x,1.,amp*slope.y+swell.y));
      vec3 refl = reflect(v, wn);
      // Low oblique angles compress cloud frequencies. Integrate a wider lobe there.
      vec3 reflected=sky(normalize(mix(refl,reflect(v,vec3(0,1,0)),.48*(1.-band(.1,.39,-v.y)))),sun);
      vec3 smoothSky=mix(vec3(.40,.57,.77),vec3(.97,.78,.56),pow(sat(dot(refl,sun)),4.));
      reflected=mix(reflected,smoothSky,.69*(1.-band(.17,.42,refl.y)));
      float skyline=.103+.035*fb(normalize(refl.xz+vec2(.00001))*12.);
      skyline+=.009*(n(q*vec2(.33,1.4))-.5)*(1.-band(.24,1.1,projected));
      reflected=mix(vec3(.125,.18,.235),reflected,band(skyline-.084,skyline+.075,refl.y));
      // Occlusion by the lip of the pond in the mirror direction.
      float bank=0.;
      for(int k=0;k<6;k++){
        float distanceToBank=.046*exp2(float(k)*1.18);
        float aboveBank=height(q+refl.xz*distanceToBank)-refl.y*distanceToBank;
        bank=max(bank,band(-.025,.05+.037*distanceToBank,aboveBank));
      }
      reflected=mix(reflected,vec3(.076,.083,.047),bank);
      reflected*=.52+.48*band(0.,.08,depth);
      float fres = .135 + .825 * pow(1. - sat(dot(-v, wn)), 5.);
      color = mix(mix(color * .48, WATERC * (skyAmb + sunCol * .35), 1. - exp(-depth / WDEPTH)),
                  reflected * (.72 + .28 * vis), fres) +
              sunCol * pow(sat(dot(refl, sun)), 395.) * vis * .71;
      color = mix(albedo * illum * .68, color, band(0., WDEPTH * .10, depth));
    }
    if(t<26. && abs(v.y)<.998) color=sedges(eye,v,t,color,sun,vis);
    float haze = 1. - exp(-t / HAZE);
    haze+=.135*(1.-haze)*band(65.,260.,t)*exp(-max(p.y,0.)*.048);
    color = mix(color, mix(vec3(.35,.467,.61),sky(vec3(v.x,.035,v.z),sun),band(260.,1450.,t)), haze);
    if (uDebug == 1)
      color = normal * .5 + .5;
    if (uDebug == 2)
      color = vec3(float(steps) / (uReference ? 2200. : 900.), sat(depth / WDEPTH), t / FAR);
  } else if (uDebug == 2)
    color = t < FAR ? vec3(1, 0, 1) : vec3(0);
  if (uDebug == 0)
    color = aces(color * 1.06);
  if(uLightMode==1) color=vec3(dot(color,vec3(.2126,.7152,.0722)));
  fragColor = vec4(pow(max(color, 0.), vec3(1. / 2.2)), 1.);
}
