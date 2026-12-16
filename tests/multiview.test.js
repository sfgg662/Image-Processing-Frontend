import test from 'node:test';
import assert from 'node:assert/strict';
import { multiviewCapability, validateMultiviewFiles } from '../src/multiview.js';
import { generationModeLabel } from '../src/generation-mode.js';
import { submitMultiview } from '../src/api.js';
import { readJobs, readJobDetails, saveJob } from '../src/jobs.js';

const health = (overrides = {}) => ({ model: 'lyra2_dmd', capabilities: { multiview: {
  enabled: true, min_images: 2, max_images: 8, max_total_upload_bytes: 10485760, ...overrides,
} } });
const file = (name, size = 5, type = 'image/png') => new File([new Uint8Array(size)], name, { type });
const withFetch = async (fetch, work) => {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  try { await work(); } finally { globalThis.fetch = original; }
};

test('multiview uses server limits and fails closed for missing, disabled or malformed capability', () => {
  for (const value of [null, {}, { capabilities: {} }, health({ enabled: false }), health({ enabled: 'true' }), health({ max_images: 1 }), health({ min_images: undefined }), health({ max_total_upload_bytes: 0 })]) {
    const capability = multiviewCapability(value);
    assert.equal(capability.enabled, false);
    assert.throws(() => validateMultiviewFiles([file('a'), file('b')], capability));
  }
  assert.deepEqual(multiviewCapability(health({ min_images: 3, max_images: 4, max_total_upload_bytes: 25 })), {
    enabled: true, minImages: 3, maxImages: 4, maxTotalBytes: 25,
  });
});

test('reference counts toward image limits; total bytes and MIME are checked before upload', () => {
  const capability = multiviewCapability(health({ max_total_upload_bytes: 10 }));
  assert.deepEqual(validateMultiviewFiles([file('reference'), file('second')], capability), { count: 2, totalBytes: 10 });
  for (const files of [[], [file('only')], Array.from({ length: 9 }, (_, i) => file(String(i), 1)), [file('a', 6), file('b', 5)], [file('a'), file('bad', 1, 'image/webp')], [file('a'), file('empty', 0)]]) {
    assert.throws(() => validateMultiviewFiles(files, capability));
  }
  assert.doesNotThrow(() => validateMultiviewFiles([file('first')], capability, { allowIncomplete: true }));
  assert.throws(() => validateMultiviewFiles([file('a', 6), file('b', 5)], capability, { allowIncomplete: true }));
});

test('DA3 POST contains only repeated images, in exact reference-first order, without a content-type override', async () => {
  const views = [file('reference.png'), file('right.jpg', 3, 'image/jpeg'), file('left.png')];
  await withFetch(async (path, options) => {
    assert.equal(path, '/api/generate/multiview');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined);
    assert.deepEqual([...options.body.keys()], ['images', 'images', 'images']);
    assert.deepEqual(options.body.getAll('images').map((value) => value.name), views.map((value) => value.name));
    return Response.json({ job_id: 'a'.repeat(32), status: 'queued' }, { status: 202 });
  }, async () => assert.equal((await submitMultiview(views, undefined, health())).status, 'queued'));
  let calls = 0;
  await withFetch(async () => { calls += 1; }, async () => {
    await assert.rejects(submitMultiview([views[0]], undefined, health()));
    await assert.rejects(submitMultiview(views, undefined, {}));
    assert.equal(calls, 0);
  });
});

test('every documented multiview rejection has a useful status hint, never retries the POST or leaks backend detail', async () => {
  const expected = { 401: '认证失败', 413: '合计大小', 415: 'JPEG', 422: '真实内容和尺寸', 429: '队列已满', 503: '服务暂不可用', 507: '存储空间不足' };
  for (const [status, message] of Object.entries(expected)) {
    let calls = 0;
    await withFetch(async () => { calls += 1; return Response.json({ detail: 'private backend diagnostic' }, { status: Number(status) }); }, async () => {
      await assert.rejects(submitMultiview([file('a'), file('b')], undefined, health()), (error) => {
        assert.equal(error.status, Number(status));
        assert.ok(error.message.includes(message));
        assert.ok(!error.message.includes('private backend diagnostic'));
        return true;
      });
      assert.equal(calls, 1);
    });
  }
});

test('job details persist modes beside legacy IDs and ignore stale IDs, malformed storage and arbitrary trajectory', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  const id = 'a'.repeat(32);
  saveJob(storage, 'original', id, { mode: 'multiview', trajectory: 'lookback' });
  saveJob(storage, 'realistic', 'b'.repeat(32), { mode: 'single_image', trajectory: 'lookback' });
  assert.deepEqual(readJobs(storage), { original: id, realistic: 'b'.repeat(32) });
  assert.deepEqual(readJobDetails(storage).original, { jobId: id, mode: 'multiview' });
  assert.equal(readJobDetails(storage).realistic.trajectory, 'lookback');
  assert.equal(generationModeLabel(readJobDetails(storage).realistic.trajectory), '大视角重建（实验）');
  values.set('painting-world.jobs.v1', JSON.stringify({ original: 'c'.repeat(32) }));
  assert.deepEqual(readJobDetails(storage), {});
  values.set('painting-world.job-details.v1', 'invalid');
  assert.deepEqual(readJobDetails(storage), {});
  saveJob(storage, 'original', id);
  assert.equal(readJobDetails(storage).original.mode, 'single_image');
});
