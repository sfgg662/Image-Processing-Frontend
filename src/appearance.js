import { validateAssetPath, downloadScene, getSceneMetadata } from './api.js';

export function validateManifest(manifest, jobId, assets) {
  const n = manifest.gaussian_count;
  if (manifest.schema !== 'shared-gaussian-appearance-v1' || !Number.isSafeInteger(n) || n < 1
    || manifest.sh_degree !== 0) throw Error('双外观 manifest schema/count/SH0 无效');
  if(manifest.colors?.format!=='RGBA8' || manifest.colors.stride_bytes!==4 || manifest.colors.point_order!=='decoded base SPZ index'
    || manifest.colors.extra_srgb_transform!==false || !Array.isArray(manifest.geometry_verified_equal) || !['positions','scales','rotations','alphas','count','order'].every(k=>manifest.geometry_verified_equal.includes(k))
    || !(manifest.interaction?.default_radius>0)) throw Error('颜色布局、冻结几何或交互尺度校验不通过');
  const result = {};
  for (const key of ['spz', 'photo_colors', 'painting_colors']) {
    const path = validateAssetPath(jobId, assets[key]);
    const expected=key==='spz'?manifest.base_geometry:manifest.colors[key==='photo_colors'?'photo':'painting'];
    if(expected!==path.split('/').at(-1)) throw Error('manifest 文件未对应本任务资产 allowlist');
    const file = manifest.files?.[path.split('/').at(-1)];
    if (!file || !Number.isSafeInteger(file.bytes) || file.bytes<1 || !/^[a-f0-9]{64}$/i.test(file.sha256)) throw Error(`manifest 缺少 ${key} 的大小或 SHA256`);
    if (key !== 'spz' && file.bytes !== n * 4) throw Error('颜色表长度不等于 4*N');
    if(file.count !== undefined && file.count !== n) throw Error('颜色表 count 不匹配');
    result[key] = { ...file, path };
  }
  return result;
}

export async function downloadAppearance(jobId, assets, signal, previous = null) {
  const manifest = await getSceneMetadata(jobId, assets.appearance_manifest, signal);
  const files = validateManifest(manifest, jobId, assets);
  const reuse = previous?.baseHash === files.spz.sha256;
  if(reuse && (files.spz.bytes!==previous.scene.size || manifest.gaussian_count!==previous.manifest.gaussian_count)) throw Error('相同几何 SHA256 的大小或核数声明不一致');
  if(reuse && previous.manifest.files[previous.manifest.colors.photo].sha256!==files.photo_colors.sha256) throw Error('相同基础几何对应的写实颜色校验和改变');
  const values = await Promise.all(Object.entries(files).filter(([key])=>!reuse || key==='painting_colors').map(async ([key, file]) => [key, await downloadScene(jobId, file.path, signal, {
    expectedBytes: file.bytes, expectedSha256: file.sha256,
  })]));
  const data = Object.fromEntries(values);
  return { manifest, baseHash: files.spz.sha256, scene: reuse ? previous.scene : data.spz,
    photo: reuse ? previous.photo : new Uint8Array(await data.photo_colors.arrayBuffer()), painting: new Uint8Array(await data.painting_colors.arrayBuffer()) };
}
