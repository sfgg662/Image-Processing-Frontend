import * as THREE from 'three';
import { dyno } from '@sparkjsdev/spark';

// Verified against Spark 2.4.0 constructGenerator: fetchSplat receives original
// index before depth sorting. No objectModifier index assumption or alpha override.
export function installAppearance(mesh, data) {
  const n = data.manifest.gaussian_count;
  if (mesh.numSplats !== n || mesh.packedSplats?.getNumSh() !== 0) throw Error('双外观必须为相同点数的 SH0 基础场景');
  const width = Math.min(2048, n), height = Math.ceil(n / width);
  const texture = (bytes) => {
    if (bytes.length !== n * 4) throw Error('颜色表长度错误');
    const padded = new Uint8Array(width * height * 4); padded.set(bytes);
    const t = new THREE.DataTexture(padded, width, height, THREE.RGBAFormat);
    t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true; return t;
  };
  const photo = texture(data.photo), painting = texture(data.painting);
  const uniforms = {
    dualPhoto: { value: photo }, dualPainting: { value: painting }, dualWidth: { value: width },
    dualBase: { value: 1 }, dualTime: { value: 0 }, dualCount: { value: 0 },
    dualRegions: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
    dualStarted: { value: Array(16).fill(0) },
  };
  const source = mesh.packedSplats;
  if (!source) throw Error('当前双外观适配器仅支持原始 PackedSplats');
  const original = source.fetchSplat.bind(source);
  source.fetchSplat = (args) => new dyno.Dyno({
    inTypes: { gsplat: dyno.Gsplat, index: 'int' }, outTypes: { gsplat: dyno.Gsplat },
    inputs: { gsplat: original(args), index: args.index },
    generate: ({ inputs: i, outputs: o }) => ({ uniforms, globals: [
      'uniform sampler2D dualPhoto; uniform sampler2D dualPainting; uniform int dualWidth; uniform float dualBase; uniform float dualTime; uniform int dualCount; uniform vec4 dualRegions[16]; uniform float dualStarted[16];',
    ], statements: [ `${o.gsplat} = ${i.gsplat};`,
      `ivec2 uv = ivec2(${i.index} % dualWidth, ${i.index} / dualWidth);`,
      'float w = 0.0;',
      `for(int j=0;j<16;j++){ if(j>=dualCount) break; vec4 r=dualRegions[j]; float d=distance(${i.gsplat}.center,r.xyz); w=max(w,(1.0-smoothstep(r.w*0.8,r.w,d))*(dualStarted[j]>=0.0?clamp((dualTime-dualStarted[j])/0.25,0.0,1.0):1.0-clamp((dualTime+dualStarted[j])/0.25,0.0,1.0))); }`,
      `float t=mix(dualBase,1.0-dualBase,w); ${o.gsplat}.rgba.rgb=mix(texelFetch(dualPhoto,uv,0).rgb,texelFetch(dualPainting,uv,0).rgb,t);`,
    ] }),
  }).outputs.gsplat;
  mesh.enableLod = false; mesh.minRaycastOpacity = .25; mesh.updateGenerator();
  const regions = [];
  const sync = () => { uniforms.dualCount.value = regions.length; regions.forEach((r, i) => {
    uniforms.dualRegions.value[i].set(...r.centerLocal, r.radiusLocal); uniforms.dualStarted.value[i] = r.started;
  }); mesh.updateVersion(); };
  return {
    regions, baseHash: data.baseHash,
    replace(data) { if(data.baseHash!==this.baseHash || data.painting.length!==n*4) throw Error('基础几何或颜色长度不匹配'); painting.image.data.fill(0); painting.image.data.set(data.painting); painting.needsUpdate=true; mesh.updateVersion(); },
    setBase(value) { uniforms.dualBase.value = value; regions.length = 0; sync(); },
    add(center, radius) { if (regions.length >= 16) return false; regions.push({ centerLocal: center.toArray(), radiusLocal: radius, feather: .2, target: 1-uniforms.dualBase.value, strength: 1, started: performance.now()/1000 }); sync(); return true; },
    tick() { const time=uniforms.dualTime.value=performance.now()/1000; for(let i=regions.length-1;i>=0;i--) if(regions[i].started<0 && time+regions[i].started>.25) {regions.splice(i,1);sync();} if(regions.some(r=>r.started<0 || time-r.started<.3)) mesh.updateVersion(); },
    undo() { const r=regions.findLast(r=>r.started>=0); if(r) r.started=-performance.now()/1000; sync(); }, clear() { regions.forEach(r=>r.started=-performance.now()/1000); sync(); },
    dispose() { source.fetchSplat = original; photo.dispose(); painting.dispose(); },
  };
}
