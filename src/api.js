// These same-origin endpoints are the integration contract for the application server.
// That server holds the FlashWorld credential and forwards its API and assets.
import { ApiError, getJson, networkError, responseError } from './http.js';
import { downloadAsset } from './download.js';
import { multiviewCapability, validateMultiviewFiles } from './multiview.js';
/** 向同源应用服务端发送请求。输入路径和 fetch 配置，成功返回 Response，失败抛出可显示的错误。 */
async function request(path, options = {}, preferStatusMessage = false) {
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    throw networkError(error, options.signal);
  }
  if (!response.ok) {
    const error = responseError(response);
    if (preferStatusMessage) {
      void response.body?.cancel().catch(() => {});
      throw error;
    }
    try {
      const body = await response.json();
      if (typeof body.detail === 'string') error.message = body.detail;
      else if (typeof body.message === 'string') error.message = body.message;
    } catch { /* A proxy may return a non-JSON error. */ }
    throw error;
  }
  return response;
}

/** 将 File 或 Blob 作为 multipart 的 image 字段上传。输入目标路径、图片和取消信号，返回 Response。 */
async function postImage(path, image, signal, fields = {}) {
  const form = new FormData();
  form.append('image', image, image.name || 'image.png');
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return request(path, { method: 'POST', body: form, signal, redirect: 'error' });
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
export async function submitScene(image, signal, options = {}) {
  if (Object.keys(options).some((key) => key !== 'trajectory')
    || (options.trajectory !== undefined && options.trajectory !== 'lookback')) {
    throw new Error('不支持的生成参数');
  }
  const fields = options.trajectory === 'lookback' ? { trajectory: 'lookback' } : {};
  return (await postImage('/api/generate', image, signal, fields)).json();
}

export async function getServiceHealth(signal, options = {}) {
  return getJson('/api/health', signal, options);
}

export const getStyleOptions = (signal) => getJson('/api/style/options', signal);
export async function submitStyle(photoJobId, painting, gamma, signal) {
  validateJobId(photoJobId);
  if (!Number.isFinite(gamma) || gamma < .3 || gamma > .95) throw Error('γ 超出范围');
  const form = new FormData(); form.append('painting', painting, painting.name || 'painting.png'); form.append('gamma', String(gamma));
  return (await request(`/api/jobs/${photoJobId}/stylize`, { method:'POST', body:form, signal, redirect:'error' }, true)).json();
}

// DA3 accepts only repeated images fields. Never send single-image/video options.
export async function submitMultiview(orderedViews, signal, health) {
  validateMultiviewFiles(orderedViews, multiviewCapability(health));
  const form = new FormData();
  for (const file of orderedViews) form.append('images', file, file.name || 'view.png');
  const response = await request('/api/generate/multiview', {
    method: 'POST', body: form, signal, redirect: 'error',
  }, true);
  return response.json();
}

/** 查询指定任务。输入 jobId 和取消信号，返回包含状态、阶段、资产和错误的响应对象。 */
export function validateJobId(jobId) {
  if (typeof jobId !== 'string' || !/^[a-f0-9]{32}$/.test(jobId)) throw new ApiError('任务 ID 必须为 32 位小写十六进制字符', { code: 'INVALID_JOB' });
  return jobId;
}

export async function getJobStatus(jobId, signal, options = {}) {
  const result = await getJson(`/api/jobs/${validateJobId(jobId)}`, signal, options);
  if ((result.job_id && result.job_id !== jobId) || !['queued', 'running', 'completed', 'failed'].includes(result.status)) {
    throw new ApiError('任务响应格式无效，请继续读取原任务', { code: 'INVALID_JOB_RESPONSE' });
  }
  return result;
}

/** 下载当前任务的相对资产路径。输入 jobId、路径和取消信号，返回场景文件的 Promise<Blob>。 */
export async function downloadScene(jobId, assetPath, signal, options = {}) {
  return downloadAsset(validateAssetPath(jobId, assetPath), signal, options);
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

export async function getSceneMetadata(jobId, assetPath, signal, options = {}) {
  return getJson(validateAssetPath(jobId, assetPath), signal, options);
}

/** Fetch the scene and its own camera as one branch result. Metadata failure is non-fatal. */
export async function downloadSceneAssets(jobId, assets, signal, options = {}) {
  let metadataWarning = '';
  const metadata = assets.metadata
    ? await getSceneMetadata(jobId, assets.metadata, signal, options).catch((error) => {
      if (signal?.aborted) throw error;
      metadataWarning = '相机元数据读取失败，已使用回退视角';
      return null;
    })
    : null;
  if (!assets.metadata) metadataWarning = '此场景未提供相机元数据，已使用回退视角';
  const file = metadata?.scene?.files?.[assets.spz?.split('/').at(-1)];
  const scene = await downloadScene(jobId, assets.spz, signal, { ...options, expectedBytes: file?.bytes, expectedSha256: file?.sha256 });
  signal?.throwIfAborted();
  return { scene, metadata, metadataWarning };
}
