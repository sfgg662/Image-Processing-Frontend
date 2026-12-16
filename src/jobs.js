import { getJobStatus, validateJobId } from './api.js';
import { ApiError, wait } from './http.js';

const storageKey = 'painting-world.jobs.v1';
const detailsKey = 'painting-world.job-details.v1';
export const branchNames = ['original', 'realistic'];

export const jobMode = (mode) => ['multiview','appearance'].includes(mode) ? mode : 'single_image';

export function readJobDetails(storage) {
  const details = {};
  const jobs = readJobs(storage);
  try {
    const saved = JSON.parse(storage?.getItem(detailsKey) || '{}');
    for (const name of branchNames) {
      const value = saved[name];
      if (jobs[name] && value?.jobId === jobs[name]) details[name] = {
        jobId: jobs[name], mode: jobMode(value.mode), ...(value.trajectory === 'lookback' ? { trajectory: 'lookback' } : {}),
      };
    }
  } catch { /* Old ID-only sessions remain readable. */ }
  return details;
}

export function readJobs(storage) {
  const jobs = {};
  try {
    const saved = JSON.parse(storage?.getItem(storageKey) || '{}');
    for (const name of branchNames) {
      try { if (saved[name]) jobs[name] = validateJobId(saved[name]); } catch { /* Ignore corrupted saved IDs. */ }
    }
  } catch { /* Storage can be unavailable or invalid; manual recovery remains available. */ }
  return jobs;
}

export function saveJob(storage, name, id, { mode = 'single_image', trajectory } = {}) {
  if (!branchNames.includes(name)) throw new Error('无效分支');
  const jobs = readJobs(storage);
  const details = readJobDetails(storage);
  jobs[name] = validateJobId(id);
  details[name] = { jobId: id, mode: jobMode(mode), ...(mode !== 'multiview' && trajectory === 'lookback' ? { trajectory } : {}) };
  try {
    storage?.setItem(storageKey, JSON.stringify(jobs));
    storage?.setItem(detailsKey, JSON.stringify(details));
    return Boolean(storage);
  }
  catch { return false; }
}

export function recoveryJobs(search, stored) {
  const params = new URLSearchParams(search);
  const explicit = branchNames.some((name) => params.has(`${name}_job`));
  const jobs = {};
  const errors = [];
  for (const name of branchNames) {
    const value = explicit ? params.get(`${name}_job`) : stored[name];
    if (!value) continue;
    try { jobs[name] = validateJobId(value.trim()); } catch { errors.push(`${name === 'original' ? '原画' : '写实'}任务 ID 无效`); }
  }
  return { jobs, errors };
}

// Queue time is not capped by a short client deadline. Each GET has its own bounded timeout/retries.
export async function watchJob(jobId, signal, { onStatus, onRetry, pollIntervalMs = 2000, ...options } = {}) {
  while (true) {
    signal?.throwIfAborted();
    const result = await getJobStatus(jobId, signal, { ...options, onRetry });
    signal?.throwIfAborted();
    onStatus?.(result);
    if (result.status === 'failed') throw new ApiError(result.error?.message || '后台生成失败', { code: 'BACKEND_FAILED' });
    if (result.status === 'completed') {
      if (result.expired || !result.assets?.spz) throw new ApiError('任务资产不可用或已过期；未重新生成', { status: 410, code: 'EXPIRED' });
      return result;
    }
    await wait(pollIntervalMs, signal);
  }
}
