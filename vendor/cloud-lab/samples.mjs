// The construction views read the same lobe buffer and textures as the ray marcher.
export function makeSamples(gl,make,program,header,shared){
  const vert=header+shared+`
  layout(location=0) in vec3 centre;
  layout(location=1) in vec3 radii;
  uniform vec3 eye;
  uniform vec2 angles,resolution;
  uniform float fov,roll,assembly,cutPlane;
  uniform int diagnostic;
  out vec4 ink;
  const float PI=3.14159265;
  void main(){
    vec3 f=vec3(sin(angles.x),0.,cos(angles.x));
    vec3 right=vec3(f.z,0.,-f.x);
    vec3 up=UP*cos(angles.y)-f*sin(angles.y);
    vec3 front=f*cos(angles.y)+UP*sin(angles.y);
    vec3 p;
    float size=1.;
    vec3 cold=vec3(.23,.72,1.),hot=vec3(1.,.39,.108);
    if(diagnostic==5){
      // Each instance is one actual ellipsoid, drawn as a family of rings.
      float band=float(gl_VertexID/160);
      float phi=2.*PI*float(gl_VertexID%160)/160.;
      float u=band<3.?0.:(band-8.)/6.;
      float r=sqrt(1.-u*u);
      vec3 a=vec3(r*cos(phi),u,r*sin(phi));
      if(band<1.)a=a.xzy;
      else if(band<2.)a=a.yxz;
      float j=float(gl_InstanceID);
      float lag=fract(j*.61803399);
      float growth=smoothstep(.68*lag,.68*lag+.32,assembly);
      p=centre+(centre-origin)*(.46*(1.-assembly))+a*radii*growth;
      float facing=max(0.,dot(normalize(eye-centre),a));
      float outline=pow(1.-abs(dot(normalize(eye-centre),a)),4.);
      vec3 col=mix(cold,vec3(.89,.97,1.),facing);
      if(growth<.998||mod(j,13.)<1.)col=mix(hot,vec3(1.,.9,.64),facing*.6);
      float k=band<3.?.78:.31;
      if(band==8.)k=0.;
      size=2.43;
      ink=vec4(col,growth*k*(.13+.66*facing+.35*outline)*smoothstep(.055,.31,max(radii.x,radii.y)));
      if(gl_VertexID==0){p=centre+(centre-origin)*(.46*(1.-assembly));size=4.8;ink=vec4(1.,.64,.23,growth*.96);}
    }else{
      ivec3 dim=textureSize(field,0);
      int j=gl_VertexID;
      ivec3 index=ivec3(j%dim.x,(j/dim.x)%dim.y,j/(dim.x*dim.y));
      vec3 uv=(vec3(index)+.5)/vec3(dim);
      vec2 voxel=texelFetch(field,index,0).rg;
      float d=voxel.r-.5;
      if(d<-.078||uv.z+0.003<cutPlane){
        gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;ink=vec4(0.);return;
      }
      vec4 l=textureLod(lighting,uv,0.);
      float shell=exp(-22.*abs(d));
      float edge=exp(-abs(uv.z-cutPlane)*78.);
      vec3 base=mix(cold,vec3(.95,.99,1.),l.g*.6+l.r*.36);
      p=world(uv);
      float fall=exp(-abs(uv.z-.39)*3.);
      size=3.5+1.75*edge+1.64*shell;
      vec3 c=mix(base,hot+vec3(.14,.08,0.),clamp(edge*2.+.16*l.b,0.,1.));
      ink=vec4(c,fall*(.15*voxel.g+.61*shell+.35*l.g*shell)+.73*edge);
    }
    vec3 delta=p-eye;
    float z=dot(delta,front);
    vec2 xy=vec2(dot(delta,right),dot(delta,up));
    xy=mat2(cos(roll),-sin(roll),sin(roll),cos(roll))*xy;
    gl_Position=vec4(xy*vec2(resolution.y/resolution.x,1.)/tan(fov*.5),0.,z);
    gl_PointSize=max(1.1,size*(resolution.y/935.)*clamp(span.x/max(.001,z),.68,1.7));
  }`;
  const frag=header+`
  precision highp float;
  in vec4 ink;
  uniform vec2 resolution;
  uniform float reveal;
  out vec4 color;
  void main(){
    if(gl_FragCoord.x>=reveal*resolution.x)discard;
    vec2 d=gl_PointCoord-.5;
    color=vec4(ink.rgb,ink.a*exp(-16.*dot(d,d)));
  }`;
  const use=program(frag,'Samples',vert);
  const vao=make('VertexArray'),buffer=make('Buffer');
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  for(let j=0;j<2;j++){
    gl.enableVertexAttribArray(j);
    gl.vertexAttribPointer(j,3,gl.FLOAT,false,28,12*j);
    gl.vertexAttribDivisor(j,1);
  }
  gl.bindVertexArray(null);
  let previous;
  return (lobes,params)=>{
    if(lobes!==previous){
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      gl.bufferData(gl.ARRAY_BUFFER,lobes,gl.STATIC_DRAW);
      previous=lobes;
    }
    gl.bindVertexArray(vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE);
    use(params);
    if(params.diagnostic===5)gl.drawArraysInstanced(gl.POINTS,0,14*160,lobes.length/7);
    else gl.drawArraysInstanced(gl.POINTS,0,160*112*160,1);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  };
}

// Read back one 256-pixel transect. The horizontal graph samples along +X
// through the section. For transport the probe follows the light axis.
export function makeProbe(gl,make,program,header,shared){
  const shader=header+shared+`
  uniform float cutPlane;
  uniform int diagnostic;
  out vec4 values;
  void main(){
    float u=gl_FragCoord.x/256.;
    vec3 uv=vec3(u,.5,cutPlane==0.?.5:cutPlane);
    if(diagnostic==1)uv=vec3(u,cutPlane,.5);
    if(diagnostic==3||diagnostic==4||diagnostic==0){
      float len=1./max(max(abs(sun.x/span.x),abs(sun.y/span.y)),abs(sun.z/span.z));
      uv=.5+sun/span*(.5-u)*len;
    }
    vec4 light=textureLod(lighting,uv,0.);
    vec2 f=textureLod(field,uv,0.).rg;
    float tau=(1./max(.015,light.r)-1.)/.24;
    values=vec4(textureLod(form,uv,0.).r,f.g,exp(-tau),light.b);
  }`;
  const use=program(shader,'Field probe');
  const frame=make('Framebuffer'),storage=make('Renderbuffer');
  gl.bindRenderbuffer(gl.RENDERBUFFER,storage);
  gl.renderbufferStorage(gl.RENDERBUFFER,gl.RGBA8,256,1);
  gl.bindFramebuffer(gl.FRAMEBUFFER,frame);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.RENDERBUFFER,storage);
  const values=new Uint8Array(4*256);
  return params=>{
    gl.bindFramebuffer(gl.FRAMEBUFFER,frame);
    gl.viewport(0,0,256,1);
    use(params);
    gl.drawArrays(gl.TRIANGLES,0,3);
    gl.readPixels(0,0,256,1,gl.RGBA,gl.UNSIGNED_BYTE,values);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
    return {values};
  };
}
