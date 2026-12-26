import {clouds, lighting, scene, direction, frame, rad} from './library.mjs';
import {makeSamples,makeProbe} from './samples.mjs';
import {buildForm,grid} from './forms.mjs';
export {clouds, lighting, scene, frame, direction, orbit, defaults} from './library.mjs';
const header='#version 300 es\n';
const vertex=header+`
void main(){
  gl_Position=vec4(gl_VertexID==1 ? 3. : -1.,gl_VertexID==2 ? 3. : -1.,0.,1.);
}`;
const finish=header+`
precision highp float;
uniform highp sampler2D imageTex;
uniform vec2 resolution;
uniform float filtering;
uniform vec2 emitter;
uniform vec3 shaft;
out vec4 frag;
vec3 denoise(vec2 uv,vec3 center){
  // Range-weighted neighbours reduce the dither during single-sample motion.
  vec3 sum=center;
  float total=1.;
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    if(x==0&&y==0)continue;
    vec3 next=textureLod(imageTex,uv+vec2(x,y)/resolution,0.).rgb;
    vec3 delta=next-center;
    float w=1./(1.+dot(delta,delta)*17.);
    sum+=w*next;
    total+=w;
  }
  return sum/total;
}
// Supplement the 3D haze integral with higher-frequency shafts at openings.
// Use actual camera transmittance, never the brightness of a sunlit surface.
vec3 lightShafts(vec2 uv,float noise){
  vec2 ray=emitter-uv;
  float r=length(ray*vec2(resolution.x/resolution.y,1.));
  if(shaft.r<=.0||r>.96)return vec3(0.);
  float stop=min(.99,.41/max(r,.001));
  float flux=0.;
  float lod=clamp(log2(resolution.y*.0018),.0,3.);
  for(int i=0;i<22;i++){
    float t=(float(i)+noise)/22.;
    vec2 p=uv+ray*(t*stop);
    float aperture=textureLod(imageTex,p,lod).a;
    float base=textureLod(imageTex,p,lod+4.).a;
    flux+=max(0.,aperture-.83*base)*(.4+t);
  }
  return shaft*(flux/22.)*exp(-4.6*r)*(1.-smoothstep(.68,.96,r));
}
void main(){
  vec2 uv=gl_FragCoord.xy/resolution;
  vec3 image=textureLod(imageTex,uv,0.).rgb;
  vec3 soft=textureLod(imageTex,uv,1.35).rgb;
  vec3 bloom=textureLod(imageTex,uv,3.).rgb*.64+textureLod(imageTex,uv,5.).rgb*.36;
  float grain=fract(52.982*fract(dot(gl_FragCoord.yx,vec2(.06711056,.00583715))))-.5;
  vec3 glow=max(bloom-.57,0.)*.21;
  if(filtering>0.)image=mix(image,denoise(uv,image),filtering);
  vec3 beams=lightShafts(uv,grain+.5);
  frag=vec4(image+.33*(1.-filtering)*(image-soft)+(glow+beams)*(1.-image)+grain*.009,1.);
}`;
async function source(name){
  const response=await fetch(new URL(name,import.meta.url));
  if(!response.ok)throw Error('Cloud Lab could not load '+name);
  return name.endsWith('.dat')?new Uint8Array(await response.arrayBuffer()):response.text();
}
const shapeSize=[160,112,160],lightSize=[96,72,96];

// The renderer owns its WebGL2 context. No DOM, input events or animation loop.
export async function createCloudRenderer(canvas){
  const gl=canvas.getContext('webgl2',{alpha:false,depth:false,antialias:false,
    preserveDrawingBuffer:true,powerPreference:'high-performance'});
  if(!gl)throw Error('Cloud Lab needs WebGL 2. Enable graphics acceleration and reload.');
  const [shared,bake,trace,cells]=await Promise.all(['volume.glsl','bake.glsl','trace.glsl','cells.dat'].map(source));
  const resources=[];
  function make(type){
    const id=gl['create'+type]();
    resources.push(()=>gl['delete'+type](id));
    return id;
  }
  function program(fragment,name,vert=vertex){
    const prog=make('Program');
    for(const [type,src] of [[gl.VERTEX_SHADER,vert],[gl.FRAGMENT_SHADER,fragment]]){
      const sh=gl.createShader(type);
      gl.shaderSource(sh,src);
      gl.compileShader(sh);
      if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(name+' shader '+gl.getShaderInfoLog(sh));
      gl.attachShader(prog,sh);
      gl.deleteShader(sh);
    }
    gl.linkProgram(prog);
    if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error(name+' '+gl.getProgramInfoLog(prog));
    const uniforms={};
    for(let i=0;i<gl.getProgramParameter(prog,gl.ACTIVE_UNIFORMS);++i){
      const {name,type}=gl.getActiveUniform(prog,i);
      const location=gl.getUniformLocation(prog,name);
      uniforms[name]=[location,type];
    }
    return (values)=>{
      gl.useProgram(prog);
      for(const [key,[loc,type]] of Object.entries(uniforms)){
        const value=values[key];
        if(value===undefined)throw Error('Missing uniform '+key);
        if(type===gl.FLOAT)gl.uniform1f(loc,value);
        else if(type===gl.FLOAT_VEC3)gl.uniform3fv(loc,value);
        else if(type===gl.FLOAT_VEC2)gl.uniform2fv(loc,value);
        else gl.uniform1i(loc,value);
      }
    };
  }
  const prepare=program(header+'#define BUILD_FIELD\n'+shared+bake,'Structure');
  const illuminate=program(header+shared+bake,'Sunlight');
  const integrate=program(header+shared+trace,'Cloud');
  const finishFrame=program(finish,'Lens');

  const V=gl.TEXTURE_3D,T=gl.TEXTURE_2D,F=gl.FRAMEBUFFER;
  function bind(unit,target,texture){
    gl.activeTexture(gl.TEXTURE0+unit);
    gl.bindTexture(target,texture);
  }
  function texture(unit,target,mips,repeat=false){
    const id=make('Texture');
    bind(unit,target,id);
    gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,mips?gl.LINEAR_MIPMAP_LINEAR:gl.LINEAR);
    gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    if(!repeat)for(const dim of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R])
      gl.texParameteri(target,dim,gl.CLAMP_TO_EDGE);
    return id;
  }
  texture(0,V,false,true);
  gl.texImage3D(V,0,gl.RGBA8,96,96,96,0,gl.RGBA,gl.UNSIGNED_BYTE,cells);
  texture(1,V,false);
  gl.texStorage3D(V,1,gl.R8,...grid);
  function volume(unit,size,format){
    const tex=texture(unit,V,true);
    gl.texStorage3D(V,1+Math.floor(Math.log2(Math.max(...size))),format,...size);
    return {tex,size};
  }
  const field=volume(2,shapeSize,gl.RG8), light=volume(3,lightSize,gl.RGBA8);
  const layers=make('Framebuffer');
  const attachments=[0,1,2,3].map(i=>gl.COLOR_ATTACHMENT0+i);
  const targets=[0,1].map(()=>{
    const fb=make('Framebuffer'),tex=texture(4,T,true);
    gl.bindFramebuffer(F,fb);
    gl.framebufferTexture2D(F,gl.COLOR_ATTACHMENT0,T,tex,0);
    return {fb,tex};
  });
  gl.bindFramebuffer(F,null);
  gl.disable(gl.DITHER);
  const triangle=()=>gl.drawArrays(gl.TRIANGLES,0,3);
  function bakeVolume({tex,size},unit,use,params){
    gl.bindFramebuffer(F,layers);
    gl.drawBuffers(attachments);
    gl.viewport(0,0,size[0],size[1]);
    const values={...params,texel:size.map(x=>1/x)};
    for(let z=0;z<size[2];z+=4){
      for(let a=0;a<4;a++)gl.framebufferTextureLayer(F,attachments[a],tex,0,z+a);
      if(z===0&&gl.checkFramebufferStatus(F)!==gl.FRAMEBUFFER_COMPLETE)
        throw Error('Cannot render volume slices on this WebGL device.');
      values.slice=z;
      use(values);
      triangle();
    }
    gl.bindFramebuffer(F,null);
    gl.activeTexture(gl.TEXTURE0+unit);
    gl.generateMipmap(V);
  }

  let lobes,measureState,points;
  let formKey='',fieldKey='',lightKey='',previous='',offset,sequence=0,size='';
  function draw(options={},camera,time=0,{quality=1,accumulate=true,history=.88}={}){
    const s=scene(options);
    const {cloud,seed,erosion,density,elevation,bearing,wind,scattering,rays,haze,exposure}=s;
    const {span,center,extinction,kind}=clouds[cloud];
    const lamp=lighting[s.lighting];
    const w=canvas.width,h=canvas.height;
    const {position,yaw,pitch,fov,roll=0}=camera??frame(cloud,w/h);
    const formID=[cloud,seed].join();
    if(formID!==formKey){
      const form=buildForm(cloud,seed);
      offset=form.offset;
      lobes=form.lobes;
      gl.activeTexture(gl.TEXTURE1);
      gl.texSubImage3D(V,0,0,0,0,...grid,gl.RED,gl.UNSIGNED_BYTE,form.data);
      formKey=formID;
    }
    const sun=direction(bearing*rad,elevation*rad);
    const common={span,kind,origin:[0,center,0],offset,sun,extinction:extinction*density,
      erosion,cells:0,form:1,field:2,lighting:3,history:4};
    const fieldID=[formID,erosion].join();
    if(fieldID!==fieldKey){
      for(const unit of [2,3]){
        gl.activeTexture(gl.TEXTURE0+unit);
        const wrap=(kind===5||kind===7)?gl.MIRRORED_REPEAT:gl.CLAMP_TO_EDGE;
        gl.texParameteri(V,gl.TEXTURE_WRAP_S,wrap);
        gl.texParameteri(V,gl.TEXTURE_WRAP_R,wrap);
      }
      bakeVolume(field,2,prepare,common);
      fieldKey=fieldID;
    }
    const lightID=[fieldKey,elevation,bearing,density].join();
    if(lightKey!==lightID){
      bakeVolume(light,3,illuminate,common);
      lightKey=lightID;
    }
    const res=[w,h].join();
    if(res!==size){
      for(const {tex} of targets){
        bind(4,T,tex);
        gl.texImage2D(T,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        gl.generateMipmap(T);
      }
      size=res;
    }
    const id=[lightID,s.lighting,position,yaw,pitch,fov,scattering,rays,haze,exposure,s.shear,s.lift,s.swirl,s.pass,s.reveal,s.slice,roll,s.assembly,res,quality].join();
    if(id!==previous||!accumulate||s.pass>=5)sequence=0;
    previous=id;
    const write=targets[sequence%2],read=targets[1-sequence%2];
    gl.viewport(0,0,w,h);
    bind(4,T,read.tex);
    gl.bindFramebuffer(F,write.fb);
    integrate({...lamp,...common,resolution:[w,h],angles:[yaw,pitch],eye:position,fov:fov*rad,
      subpixel:[(sequence*.754877666+.5)%1-.5,(sequence*.56984029+.5)%1-.5],
      sequence:(sequence*.61803398875)%1,blend:Math.min(history,sequence/(sequence+1)),
      quality,roll,flow:[s.shear,s.lift,s.swirl],diagnostic:s.pass,reveal:s.reveal,cutPlane:s.slice,
      seconds:time*wind,scattering,rays,haze:haze*lamp.mist,exposure});
    triangle();
    measureState={...common,cutPlane:s.slice,diagnostic:s.pass};
    if(s.pass>=5){
      points??=makeSamples(gl,make,program,header,shared);
      points(lobes,{...measureState,eye:position,angles:[yaw,pitch],fov:fov*rad,
        roll,resolution:[w,h],assembly:s.assembly,reveal:s.reveal});
    }
    gl.bindFramebuffer(F,null);
    bind(4,T,write.tex);
    gl.generateMipmap(T);
    const plane=2*Math.tan(fov*rad*.5);
    const horizontal=sun[0]*Math.sin(yaw)+sun[2]*Math.cos(yaw);
    const depth=horizontal*Math.cos(pitch)+sun[1]*Math.sin(pitch);
    const x=sun[0]*Math.cos(yaw)-sun[2]*Math.sin(yaw);
    const y=sun[1]*Math.cos(pitch)-horizontal*Math.sin(pitch);
    const q=Math.max(.01,depth)*plane;
    const emitter=[.5+(x*Math.cos(roll)+y*Math.sin(roll))*h/(q*w),.5+(y*Math.cos(roll)-x*Math.sin(roll))/q];
    const edge=Math.min(emitter[0],emitter[1],1-emitter[0],1-emitter[1]);
    const energy=!(s.pass&&s.reveal>=1)&&depth>0?Math.min(1,Math.max(0,edge*8))*rays*haze*lamp.halo:0;
    const shaft=lamp.direct.map(c=>Math.sqrt(c)*energy*1.54);
    finishFrame({imageTex:4,resolution:[w,h],emitter,shaft,filtering:quality===0?.74:0});
    triangle();
    sequence++;
    return canvas;
  }
  function still(options,camera,time=0,samples=8){
    for(let i=0;i<samples;i++)draw(options,camera,time,{quality:2,accumulate:i!==0,history:1});
    return canvas;
  }
  let read;
  function profile(){
    if(!measureState)return null;
    read??=makeProbe(gl,make,program,header,shared);
    return {lobes,...read(measureState)};
  }
  return {draw,still,profile,dispose(){for(const release of resources.splice(0))release();}};
}
