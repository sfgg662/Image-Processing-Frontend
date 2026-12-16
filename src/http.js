const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);

export class ApiError extends Error {
  constructor(message, { status = 0, retryable = false, code = 'HTTP', retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    Object.assign(this, { status, retryable, code, retryAfterMs });
  }
}

export function abortable(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function wait(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export function networkError(error, signal) {
  if (signal?.aborted) return signal.reason;
  if (error instanceof ApiError) return error;
  if (error?.name === 'TimeoutError') return new ApiError('连接超时，可继续读取原任务', { retryable: true, code: 'TIMEOUT' });
  if (error instanceof TypeError || error?.name === 'AbortError') return new ApiError('连接中断，可继续读取原任务', { retryable: true, code: 'NETWORK' });
  return error;
}

export function responseError(response) {
  const messages = {
    409: '源任务不符合要求或已过期，需要重新重建；未自动收费重建',
    401: '认证失败，请检查服务端代理配置', 403: '没有读取此任务的权限', 404: '任务或资产不存在', 410: '任务资产已过期',
    413: '上传合计大小超过服务限制，请减少或压缩图片', 415: '图片格式不受支持，请使用 JPEG 或 PNG',
    422: '图片或请求不符合要求，请检查张数、格式、真实内容和尺寸',
    429: '任务队列已满或请求过于频繁，请稍后重试',
    503: '重建服务暂不可用，请检查连接或稍后重试', 507: '服务器存储空间不足，请联系服务维护者',
  };
  const retryAfter = response.headers.get('retry-after');
  const delay = retryAfter === null ? 0 : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  return new ApiError(messages[response.status] || `服务请求失败（${response.status}）`, {
    status: response.status, retryable: transientStatuses.has(response.status), retryAfterMs: Math.max(0, Math.min(delay || 0, 15000)),
  });
}

export function retryDelay(attempt, baseDelayMs, error) {
  return Math.max(Math.min(baseDelayMs * 2 ** attempt, 8000), error.retryAfterMs || 0);
}

// Only GET enters this bounded retry path. Body parsing is inside each attempt's timeout.
export async function getJson(path, signal, { maxRetries = 3, timeoutMs = 15000, baseDelayMs = 750, onRetry } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(new DOMException('Read timeout', 'TimeoutError')), timeoutMs);
    try {
      const response = await abortable(fetch(path, { signal: combined, redirect: 'error' }), combined);
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw responseError(response); }
      return await abortable(response.json(), combined);
    } catch (raw) {
      const error = networkError(raw, signal);
      if (!error.retryable || attempt >= maxRetries) throw error;
      const delayMs = retryDelay(attempt, baseDelayMs, error);
      onRetry?.({ attempt: attempt + 1, delayMs, error });
      clearTimeout(timer);
      await wait(delayMs, signal);
    } finally { clearTimeout(timer); }
  }
}
