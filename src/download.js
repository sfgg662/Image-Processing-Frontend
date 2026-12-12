import { ApiError, abortable, networkError, responseError, retryDelay, wait } from './http.js';

const downloads = new Map();
const active = new Map();
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const lengthHeader = (value) => value !== null && /^\d+$/.test(value) && positiveInteger(Number(value)) ? Number(value) : null;

export function clearDownloadCache(jobId) {
  for (const path of downloads.keys()) if (!jobId || path.startsWith(`/api/assets/${jobId}/`)) downloads.delete(path);
}

export function getDownloadState(path) {
  const state = downloads.get(path);
  return state ? { received: state.received, total: state.total } : null;
}

export async function downloadAsset(path, signal, options = {}) {
  signal?.throwIfAborted();
  const existing = active.get(path);
  if (existing) {
    if ((options.expectedBytes && options.expectedBytes !== existing.expectedBytes)
      || (options.expectedSha256 && options.expectedSha256 !== existing.expectedSha256)) {
      await abortable(existing.promise.catch(() => {}), signal);
      await wait(0, signal);
      return downloadAsset(path, signal, options);
    }
    const subscriber = { signal, options };
    existing.subscribers.add(subscriber);
    try {
      const blob = await abortable(existing.promise, signal);
      signal?.throwIfAborted();
      options.onComplete?.(existing.metrics);
      return blob;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      // The other branch may have paused. Wait for its cleanup, then resume the same retained prefix.
      await wait(0, signal);
      return downloadAsset(path, signal, options);
    } finally { existing.subscribers.delete(subscriber); }
  }
  const entry = { subscribers: new Set(), metrics: null, expectedBytes: options.expectedBytes, expectedSha256: options.expectedSha256 };
  entry.promise = performDownload(path, signal, { ...options,
    onProgress(progress) {
      options.onProgress?.(progress);
      for (const subscriber of entry.subscribers) if (!subscriber.signal?.aborted) subscriber.options.onProgress?.(progress);
    },
    onComplete(metrics) { entry.metrics = metrics; options.onComplete?.(metrics); },
  });
  active.set(path, entry);
  try { return await entry.promise; }
  finally { if (active.get(path) === entry) active.delete(path); }
}

async function performDownload(path, signal, {
  expectedBytes, expectedSha256, onProgress, onRetry, onComplete,
  maxRetries = 3, connectTimeoutMs = 15000, stallTimeoutMs = 30000, baseDelayMs = 1000,
} = {}) {
  let state = downloads.get(path);
  if (!state || (expectedBytes && state.expectedBytes && expectedBytes !== state.expectedBytes)
    || (expectedSha256 && state.expectedSha256 && expectedSha256 !== state.expectedSha256)) {
    state = { chunks: [], received: 0, total: null };
    downloads.set(path, state);
  }
  expectedBytes ??= state.expectedBytes;
  expectedSha256 ??= state.expectedSha256;
  Object.assign(state, { expectedBytes, expectedSha256 });
  const started = performance.now();
  let transferred = 0;
  let resumedRequests = 0;
  let retryCount = 0;
  let lastProgress = -Infinity;
  const reset = () => Object.assign(state, { chunks: [], received: 0, total: positiveInteger(expectedBytes) ? expectedBytes : null, validator: null });
  const progress = (phase = 'downloading', force = false) => {
    const now = performance.now();
    if (!force && now - lastProgress < 150) return;
    lastProgress = now;
    onProgress?.({ phase, received: state.received, total: state.total,
      percent: state.total ? state.received / state.total * 100 : null,
      bytesPerSecond: transferred / Math.max((now - started) / 1000, 0.001), retries: retryCount, resumedRequests });
  };
  if (!state.total && positiveInteger(expectedBytes)) state.total = expectedBytes;
  async function finish() {
    const blob = new Blob(state.chunks, { type: 'application/octet-stream' });
    if (expectedBytes && blob.size !== expectedBytes) throw new ApiError('下载大小与元数据不一致', { code: 'SIZE_MISMATCH' });
    let sha256Verified = null;
    let hashMs = 0;
    if (/^[a-f\d]{64}$/i.test(expectedSha256 || '') && globalThis.crypto?.subtle) {
      progress('verifying', true);
      const hashStarted = performance.now();
      const hash = await abortable(crypto.subtle.digest('SHA-256', await abortable(blob.arrayBuffer(), signal)), signal);
      signal?.throwIfAborted();
      hashMs = performance.now() - hashStarted;
      const actual = [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      if (actual !== expectedSha256.toLowerCase()) {
        reset();
        throw new ApiError('SHA256 校验失败，已丢弃数据，请重新读取原任务', { code: 'HASH_MISMATCH' });
      }
      sha256Verified = true;
    }
    signal?.throwIfAborted();
    progress('downloaded', true);
    onComplete?.({ bytes: blob.size, transferredBytes: transferred, downloadMs: performance.now() - started - hashMs,
      hashMs, sha256Verified, retries: retryCount, resumedRequests });
    if (downloads.get(path) === state) downloads.delete(path);
    return blob;
  }
  progress('downloading', true);
  if (state.total && state.received === state.total) return finish();
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let timer;
    let reader;
    const arm = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new DOMException('Download stalled', 'TimeoutError')), ms);
    };
    try {
      arm(connectTimeoutMs);
      const offset = state.received;
      const headers = {};
      if (offset) {
        headers.Range = `bytes=${offset}-`;
        if (state.validator) headers['If-Range'] = state.validator;
        resumedRequests += 1;
      }
      const response = await abortable(fetch(path, { signal: combined, redirect: 'error', ...(offset ? { headers } : {}) }), combined);
      combined.throwIfAborted();
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw responseError(response); }
      const etag = response.headers.get('etag');
      const modified = response.headers.get('last-modified');
      const validator = etag && !etag.startsWith('W/') ? etag : modified && Number.isFinite(Date.parse(modified)) ? modified : null;
      const encoding = response.headers.get('content-encoding');
      if (encoding && encoding !== 'identity') throw new ApiError('资产传输编码不支持可靠续传，请检查代理', { code: 'ENCODING' });
      const contentLength = lengthHeader(response.headers.get('content-length'));
      let responseExpected = contentLength;
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
        const [start, end, total] = range ? range.slice(1).map(Number) : [];
        if (!range || ![start, end, total].every(Number.isSafeInteger) || start !== offset || end < start || total <= end
          || (state.total && total !== state.total) || (contentLength && contentLength !== end - start + 1)
          || (state.validator && validator && state.validator !== validator)) {
          reset();
          void response.body?.cancel().catch(() => {});
          throw new ApiError('续传响应的 Content-Range 或资源标识无效，请重新读取原任务', { code: 'INVALID_RANGE' });
        }
        state.total = total;
        responseExpected = end - start + 1;
      } else if (response.status === 200) {
        // A changed validator or a server that ignores Range requires a fresh body, never concatenation.
        reset();
        state.total = positiveInteger(expectedBytes) ? expectedBytes : contentLength;
        if (expectedBytes && contentLength && expectedBytes !== contentLength) throw new ApiError('资产大小与元数据不一致', { code: 'SIZE_MISMATCH' });
      } else throw new ApiError('不支持的资产响应', { status: response.status });
      state.validator = validator || state.validator;
      reader = response.body?.getReader();
      if (!reader) throw new ApiError('资产响应缺少可读取的数据流', { code: 'NO_STREAM' });
      let responseReceived = 0;
      arm(stallTimeoutMs);
      while (true) {
        const { value, done } = await abortable(reader.read(), combined);
        combined.throwIfAborted();
        if (done) break;
        if (!value.byteLength) continue;
        state.chunks.push(value);
        state.received += value.byteLength;
        transferred += value.byteLength;
        responseReceived += value.byteLength;
        arm(stallTimeoutMs);
        if ((state.total && state.received > state.total) || (responseExpected && responseReceived > responseExpected)) {
          reset();
          throw new ApiError('下载数据超出声明大小，已丢弃不完整数据', { code: 'SIZE_MISMATCH' });
        }
        progress();
      }
      if ((responseExpected && responseReceived !== responseExpected) || (state.total && state.received !== state.total)) {
        throw new ApiError('数据流提前结束，正在尝试续传', { retryable: true, code: 'TRUNCATED' });
      }
      clearTimeout(timer);
      return await finish();
    } catch (raw) {
      controller.abort();
      void reader?.cancel().catch(() => {});
      const error = networkError(raw, signal);
      progress(signal?.aborted ? 'paused' : 'interrupted', true);
      if (!error.retryable || attempt >= maxRetries) throw error;
      retryCount += 1;
      const delayMs = retryDelay(attempt, baseDelayMs, error);
      onRetry?.({ attempt: retryCount, delayMs, received: state.received, error });
      clearTimeout(timer);
      await wait(delayMs, signal);
    } finally { clearTimeout(timer); reader?.releaseLock(); }
  }
}
