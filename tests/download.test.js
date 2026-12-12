import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { downloadAsset, clearDownloadCache, getDownloadState } from '../src/download.js';
import { wait } from '../src/http.js';

const path = '/api/assets/fixture/scene.spz';
const response = (body, headers = {}, status = 200) => new Response(body, { status, headers });
const withFetch = async (fetch, work) => {
  const original = globalThis.fetch;
  clearDownloadCache(); globalThis.fetch = fetch;
  try { await work(); } finally { globalThis.fetch = original; clearDownloadCache(); }
};

for (const mode of ['206', 'ignored', 'error-range', 'changed-etag']) test(`truncated stream: ${mode}`, async () => {
  let calls = 0;
  await withFetch(async (_, options) => {
    calls += 1;
    assert.equal(options.redirect, 'error');
    if (calls === 1) return response('abc', { 'content-length': '6', etag: '"v1"' });
    assert.equal(options.headers.Range, 'bytes=3-');
    assert.equal(options.headers['If-Range'], '"v1"');
    if (mode === 'ignored') return response('abcdef', { 'content-length': '6', etag: '"v2"' });
    return response('def', { 'content-length': '3', 'content-range': mode === 'error-range' ? 'bytes 2-4/6' : 'bytes 3-5/6', etag: mode === 'changed-etag' ? '"v2"' : '"v1"' }, 206);
  }, async () => {
    const download = downloadAsset(path, undefined, { expectedBytes: 6, baseDelayMs: 0 });
    if (['error-range', 'changed-etag'].includes(mode)) {
      await assert.rejects(download, (error) => error.code === 'INVALID_RANGE');
      assert.equal(getDownloadState(path).received, 0);
    } else {
      assert.equal(await (await download).text(), 'abcdef');
      assert.equal(getDownloadState(path), null);
    }
    assert.equal(calls, 2);
  });
});

test('finite retry exhaustion keeps the prefix and a later manual request resumes it', async () => {
  let calls = 0;
  await withFetch(async (_, options) => {
    calls += 1;
    if (calls === 1) return response('abc', { 'content-length': '6', 'last-modified': 'Fri, 11 Dec 2026 17:05:34 GMT' });
    assert.equal(options.headers.Range, 'bytes=3-');
    assert.equal(options.headers['If-Range'], 'Fri, 11 Dec 2026 17:05:34 GMT');
    return response('def', { 'content-range': 'bytes 3-5/6' }, 206);
  }, async () => {
    await assert.rejects(downloadAsset(path, undefined, { maxRetries: 0 }), (error) => error.code === 'TRUNCATED');
    assert.equal(getDownloadState(path).received, 3);
    assert.equal(await (await downloadAsset(path)).text(), 'abcdef');
  });
});

test('user cancellation and idle timeout are prompt and keep partial data', async () => {
  for (const cancel of [true, false]) await withFetch(async () => response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('abc')); } }), { 'content-length': '6' }), async () => {
    const controller = new AbortController();
    const pending = downloadAsset(path, controller.signal, { stallTimeoutMs: 30, maxRetries: 0 });
    const caught = pending.catch((error) => error);
    while (getDownloadState(path)?.received !== 3) await wait(1);
    if (cancel) controller.abort();
    const error = await caught;
    assert.equal(cancel ? error.name : error.code, cancel ? 'AbortError' : 'TIMEOUT');
    assert.equal(getDownloadState(path).received, 3);
  });
});

test('progressing streams can exceed the idle timeout in total; unknown totals never invent a percentage', async () => {
  const progress = [];
  let count = 0;
  await withFetch(async () => response(new ReadableStream({ async pull(controller) {
    await wait(8);
    if (count++ < 6) controller.enqueue(new Uint8Array([65]));
    else controller.close();
  } })), async () => {
    const start = performance.now();
    const blob = await downloadAsset(path, undefined, { stallTimeoutMs: 30, onProgress: (event) => progress.push(event) });
    assert.equal(blob.size, 6);
    assert.ok(performance.now() - start > 30);
    assert.ok(progress.every((event) => event.total === null && event.percent === null));
  });
});

test('declared size mismatch, unexpected excess data and SHA256 mismatch are rejected', async () => {
  await withFetch(async () => response('abcdef', { 'content-length': '6' }), async () => {
    await assert.rejects(downloadAsset(path, undefined, { expectedBytes: 8 }), (error) => error.code === 'SIZE_MISMATCH');
  });
  await withFetch(async () => response('abcdefg', { 'content-length': '6' }), async () => {
    await assert.rejects(downloadAsset(path), (error) => error.code === 'SIZE_MISMATCH');
  });
  await withFetch(async () => response('abcdef'), async () => {
    await assert.rejects(downloadAsset(path, undefined, { expectedSha256: '0'.repeat(64) }), (error) => error.code === 'HASH_MISMATCH');
    assert.equal(getDownloadState(path).received, 0);
  });
});

test('SHA256 and byte count are verified and measured without exposing any credentials', async () => {
  const hash = createHash('sha256').update('abcdef').digest('hex');
  let metrics;
  await withFetch(async (_, options) => { assert.equal(options.method, undefined); return response('abcdef'); }, async () => {
    const blob = await downloadAsset(path, undefined, { expectedBytes: 6, expectedSha256: hash, onComplete: (value) => { metrics = value; } });
    assert.equal(await blob.text(), 'abcdef');
    assert.equal(metrics.sha256Verified, true);
    assert.equal(metrics.bytes, 6);
    assert.ok(metrics.downloadMs >= 0);
  });
});

test('two branches reading one asset share a single transfer without mixing their byte prefixes', async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; await wait(10); return response('abcdef', { 'content-length': '6' }); }, async () => {
    const [a, b] = await Promise.all([downloadAsset(path), downloadAsset(path)]);
    assert.equal(await a.text(), 'abcdef');
    assert.equal(await b.text(), 'abcdef');
    assert.equal(calls, 1);
  });
});

test('pausing one shared reader lets the other resume its prefix independently', async () => {
  let calls = 0;
  await withFetch(async (_, options) => {
    calls += 1;
    if (calls === 1) return response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('abc')); } }), { 'content-length': '6', etag: '"v1"' });
    assert.equal(options.headers.Range, 'bytes=3-');
    return response('def', { 'content-range': 'bytes 3-5/6', etag: '"v1"' }, 206);
  }, async () => {
    const controller = new AbortController();
    const first = downloadAsset(path, controller.signal).catch((error) => error);
    const second = downloadAsset(path);
    while (getDownloadState(path)?.received !== 3) await wait(1);
    controller.abort();
    assert.equal((await first).name, 'AbortError');
    assert.equal(await (await second).text(), 'abcdef');
  });
});

test('pausing at SHA verification reuses the complete body on continuation without an invalid EOF Range', async () => {
  let calls = 0;
  await withFetch(async () => { calls += 1; return response('abcdef', { 'content-length': '6' }); }, async () => {
    const controller = new AbortController();
    const options = { expectedSha256: createHash('sha256').update('abcdef').digest('hex') };
    await assert.rejects(downloadAsset(path, controller.signal, { ...options, onProgress: (event) => { if (event.phase === 'verifying') controller.abort(); } }), { name: 'AbortError' });
    assert.equal(await (await downloadAsset(path, undefined, options)).text(), 'abcdef');
    assert.equal(calls, 1);
  });
});
