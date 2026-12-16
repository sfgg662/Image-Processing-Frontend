import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, getJson } from '../src/http.js';
import { getJobStatus, submitScene, validateJobId } from '../src/api.js';
import { watchJob, readJobs, saveJob, recoveryJobs } from '../src/jobs.js';

const id = '0123456789abcdef0123456789abcdef';
const withFetch = async (fetch, work) => { const original = globalThis.fetch; globalThis.fetch = fetch; try { await work(); } finally { globalThis.fetch = original; } };

test('transient GET failures back off then recover, including a network error and 429', async () => {
  let calls = 0;
  const retries = [];
  await withFetch(async (path, options) => {
    assert.equal(options.method, undefined);
    assert.equal(options.redirect, 'error');
    calls += 1;
    if (calls === 1) throw new TypeError('socket hang up');
    if (calls < 4) return new Response('', { status: calls === 2 ? 500 : 429 });
    return Response.json({ status: 'completed', job_id: id });
  }, async () => {
    const job = await getJobStatus(id, undefined, { baseDelayMs: 1, onRetry: (retry) => retries.push(retry.delayMs) });
    assert.equal(job.status, 'completed');
    assert.deepEqual(retries, [1, 2, 4]);
    assert.equal(calls, 4);
  });
});

test('GET retry budget is finite and permanent 401/403/404/410 errors do not retry', async () => {
  for (const status of [401, 403, 404, 410, 503]) {
    let calls = 0;
    await withFetch(async () => { calls += 1; return new Response('', { status }); }, async () => {
      await assert.rejects(getJson('/api/test', undefined, { baseDelayMs: 0, maxRetries: 2 }), (error) => error.status === status);
      assert.equal(calls, status === 503 ? 3 : 1);
    });
  }
});

test('a hung GET times out; cancellation interrupts a retry wait promptly', async () => {
  await withFetch(() => new Promise(() => {}), async () => {
    await assert.rejects(getJson('/api/test', undefined, { timeoutMs: 10, maxRetries: 0 }), (error) => error.code === 'TIMEOUT');
  });
  const controller = new AbortController();
  await withFetch(async () => new Response('', { status: 502 }), async () => {
    const start = performance.now();
    await assert.rejects(getJson('/api/test', controller.signal, { baseDelayMs: 5000, onRetry: () => controller.abort() }), { name: 'AbortError' });
    assert.ok(performance.now() - start < 500);
  });
});

test('long queue/running stages continue until completed; only explicit backend failed raises BACKEND_FAILED', async () => {
  const stages = [{ status: 'queued' }, { status: 'running', stage: 'video_generation' }, { status: 'running', stage: 'pose_estimation' }, { status: 'running', stage: 'gaussian_reconstruction' }, { status: 'completed', assets: { spz: '/asset' } }];
  let index = 0;
  await withFetch(async () => Response.json(stages[index++]), async () => {
    const result = await watchJob(id, undefined, { pollIntervalMs: 0 });
    assert.equal(result.status, 'completed');
    assert.equal(index, 5);
  });
  await withFetch(async () => Response.json({ status: 'failed', error: { message: 'worker failed' } }), async () => {
    await assert.rejects(watchJob(id), (error) => error.code === 'BACKEND_FAILED');
  });
  await withFetch(async () => { throw new TypeError('offline'); }, async () => {
    await assert.rejects(watchJob(id, undefined, { maxRetries: 0 }), (error) => error.retryable && error.code !== 'BACKEND_FAILED');
  });
});

test('session and query recovery preserve branch IDs, reject malformed input, and work without storage', () => {
  const saved = new Map();
  const storage = { getItem: (key) => saved.get(key), setItem: (key, value) => { saved.set(key, value); } };
  saveJob(storage, 'original', id);
  saveJob(storage, 'realistic', 'f'.repeat(32));
  assert.deepEqual(readJobs(storage), { original: id, realistic: 'f'.repeat(32) });
  assert.deepEqual(recoveryJobs(`?realistic_job=${id}`, readJobs(storage)).jobs, { realistic: id });
  assert.equal(recoveryJobs('?original_job=https://evil.test', {}).errors.length, 1);
  assert.equal(saveJob(null, 'original', id), false);
  assert.deepEqual(readJobs({ getItem() { throw Error('denied'); } }), {});
  for (const value of ['../x', 'https://evil.test', 'short', 'A'.repeat(32)]) assert.throws(() => validateJobId(value));
});

test('a mocked generation POST is never retried even when upstream returns 503', async () => {
  let calls = 0;
  await withFetch(async (_, options) => { calls += 1; assert.equal(options.method, 'POST'); return new Response('', { status: 503 }); }, async () => {
    await assert.rejects(submitScene(new Blob(['fixture'], { type: 'image/png' })), ApiError);
    assert.equal(calls, 1);
  });
});
