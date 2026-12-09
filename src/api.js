// These same-origin endpoints are the integration contract for the application server.
// That server holds the FlashWorld credential and forwards its API and assets.
/** 向同源应用服务端发送请求。输入路径和 fetch 配置，成功返回 Response，失败抛出可显示的错误。 */
async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (options.signal?.aborted || error.name === 'AbortError') throw error;
    throw new Error('无法连接应用服务，请检查服务是否启动');
  }
  if (!response.ok) {
    let message = `服务请求失败（${response.status}）`;
    try {
      const body = await response.json();
      if (typeof body.detail === 'string') message = body.detail;
      else if (typeof body.message === 'string') message = body.message;
    } catch { /* A proxy may return a non-JSON error. */ }
    if (response.status === 404 || response.status === 501) message = '相关服务尚未接入';
    throw new Error(message);
  }
  return response;
}

/** 将 File 或 Blob 作为 multipart 的 image 字段上传。输入目标路径、图片和取消信号，返回 Response。 */
async function postImage(path, image, signal) {
  const form = new FormData();
  form.append('image', image, image.name || 'image.png');
  return request(path, { method: 'POST', body: form, signal });
}

/** 读取图片响应。输入 Response 和文件名，返回 Promise<File>，非图片响应会抛出错误。 */
async function imageFromResponse(response, fallbackName) {
  const blob = await response.blob();
  if (!blob.type.startsWith('image/')) throw new Error('图片服务未返回有效图片');
  return new File([blob], fallbackName, { type: blob.type });
}

/** 调用待接入的预处理接口。输入图片和取消信号，返回处理后的 Promise<File>。 */
export async function preprocessImage(image, signal) {
  return imageFromResponse(await postImage('/api/preprocess', image, signal), 'processed.png');
}

/** 调用待接入的写实化接口。输入原画和取消信号，返回写实图片的 Promise<File>。 */
export async function generateRealisticImage(image, signal) {
  return imageFromResponse(await postImage('/api/realistic', image, signal), 'realistic.png');
}

/** 提交图片到应用服务端的 3D 接口。输入图片和取消信号，返回含 job_id 的任务响应。 */
export async function submitScene(image, signal) {
  return (await postImage('/api/generate', image, signal)).json();
}

/** 查询指定任务。输入 jobId 和取消信号，返回包含状态、阶段、资产和错误的响应对象。 */
export async function getJobStatus(jobId, signal) {
  return (await request(`/api/jobs/${encodeURIComponent(jobId)}`, { signal })).json();
}

/** 下载当前任务的相对资产路径。输入 jobId、路径和取消信号，返回场景文件的 Promise<Blob>。 */
export async function downloadScene(jobId, assetPath, signal) {
  return (await request(validateAssetPath(jobId, assetPath), { signal, redirect: 'error' })).blob();
}

// Accept only a plain asset filename under this job; reject external URLs, encoded traversal,
// slashes, queries and redirects before they can escape the authenticated same-origin proxy.
export function validateAssetPath(jobId, assetPath) {
  if (typeof jobId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(jobId)) throw new Error('任务编号无效');
  const prefix = `/api/assets/${encodeURIComponent(jobId)}/`;
  if (typeof assetPath !== 'string' || !assetPath.startsWith(prefix)
    || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(assetPath.slice(prefix.length))) throw new Error('资产地址无效');
  return assetPath;
}

export async function getSceneMetadata(jobId, assetPath, signal) {
  const timeout = AbortSignal.timeout(15000);
  const metadataSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return (await request(validateAssetPath(jobId, assetPath), { signal: metadataSignal, redirect: 'error' })).json();
}

/** Fetch the scene and its own camera as one branch result. Metadata failure is non-fatal. */
export async function downloadSceneAssets(jobId, assets, signal) {
  let metadataWarning = '';
  const metadataRequest = assets.metadata
    ? getSceneMetadata(jobId, assets.metadata, signal).catch((error) => {
      if (signal?.aborted) throw error;
      metadataWarning = '相机元数据读取失败，已使用回退视角';
      return null;
    })
    : Promise.resolve(null);
  if (!assets.metadata) metadataWarning = '此场景未提供相机元数据，已使用回退视角';
  const [scene, metadata] = await Promise.all([downloadScene(jobId, assets.spz, signal), metadataRequest]);
  signal?.throwIfAborted();
  return { scene, metadata, metadataWarning };
}
