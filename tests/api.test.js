import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAssetPath, getSceneMetadata, downloadSceneAssets } from '../src/api.js';

test('asset validation rejects external URLs, wrong job, traversal, encoded separators and query redirects', () => {
  assert.equal(validateAssetPath('job-a', '/api/assets/job-a/metadata.json'), '/api/assets/job-a/metadata.json');
  for (const path of ['https://evil.test/api/assets/job-a/a.spz', '//evil.test/a.spz', '/api/assets/job-b/a.spz', '/api/assets/job-a/../b.spz', '/api/assets/job-a/%2e%2e/a.spz', '/api/assets/job-a/%252e%252e', '/api/assets/job-a/a.spz?url=https://evil.test', '/api/assets/job-a/a.spz#x', '/api/assets/job-a/a\\b.spz']) {
    assert.throws(() => validateAssetPath('job-a', path));
  }
});

test('metadata and SPZ use same-origin GET without browser credentials, pair per branch and tolerate missing metadata', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, options) => {
    calls.push({ path, options });
    if (path.endsWith('.json')) return Response.json({ branch: path.includes('/original/') ? 'original' : 'realistic' });
    return new Response('scene');
  };
  try {
    for (const job of ['original', 'realistic']) {
      const assets = await downloadSceneAssets(job, { spz: `/api/assets/${job}/scene.spz`, metadata: `/api/assets/${job}/metadata.json` });
      assert.equal(assets.metadata.branch, job);
      assert.equal(await assets.scene.text(), 'scene');
    }
    const missing = await downloadSceneAssets('original', { spz: '/api/assets/original/scene.spz' });
    assert.equal(missing.metadata, null);
    assert.match(missing.metadataWarning, /回退/);
    for (const { path, options } of calls) {
      assert.ok(path.startsWith('/api/assets/'));
      assert.equal(options.method, undefined);
      assert.equal(options.headers, undefined);
      assert.equal(options.redirect, 'error');
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('metadata HTTP/JSON failure is non-fatal; cancellation is preserved', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (path) => path.endsWith('.json') ? new Response('not json', { status: 404 }) : new Response('scene');
  try {
    const assets = { spz: '/api/assets/job/scene.spz', metadata: '/api/assets/job/metadata.json' };
    assert.equal((await downloadSceneAssets('job', assets)).metadata, null);
    globalThis.fetch = async () => { throw new DOMException('Aborted', 'AbortError'); };
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(getSceneMetadata('job', assets.metadata, controller.signal), { name: 'AbortError' });
  } finally { globalThis.fetch = originalFetch; }
});
