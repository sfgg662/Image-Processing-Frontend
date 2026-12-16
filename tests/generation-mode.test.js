import test from 'node:test';
import assert from 'node:assert/strict';
import { generationParameters, supportsLookback } from '../src/generation-mode.js';
import { getServiceHealth, submitScene } from '../src/api.js';

const withFetch = async (fetch, work) => {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  try { await work(); } finally { globalThis.fetch = original; }
};

test('lookback requires an explicit choice and exact lyra2_dmd capability', () => {
  for (const health of [null, {}, { model: 'flashworld' }, { model: 'lyra2' }, { model: 'LYRA2_DMD' }]) {
    assert.equal(supportsLookback(health), false);
    assert.deepEqual(generationParameters('default', health), {});
    assert.throws(() => generationParameters('lookback', health));
  }
  assert.deepEqual(generationParameters('default', { model: 'lyra2_dmd' }), {});
  assert.deepEqual(generationParameters('lookback', { model: 'lyra2_dmd' }), { trajectory: 'lookback' });
  assert.throws(() => generationParameters('panorama', { model: 'lyra2_dmd' }));
});

test('capabilities are read with same-origin GET and no browser credential', async () => {
  await withFetch(async (path, options) => {
    assert.equal(path, '/api/health');
    assert.equal(options.method, undefined);
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).has('X-API-Key'), false);
    return Response.json({ model: 'lyra2_dmd' });
  }, async () => assert.equal((await getServiceHealth()).model, 'lyra2_dmd'));
});

test('new scene multipart omits ordinary defaults and only permits trajectory=lookback', async () => {
  const forms = [];
  await withFetch(async (path, options) => {
    assert.equal(path, '/api/generate');
    assert.equal(options.method, 'POST');
    forms.push(options.body);
    return Response.json({ job_id: 'a'.repeat(32) });
  }, async () => {
    const image = new Blob(['fixture'], { type: 'image/png' });
    await submitScene(image);
    await submitScene(image, undefined, {});
    await submitScene(image, undefined, { trajectory: 'lookback' });
    assert.deepEqual([...forms[0].keys()], ['image']);
    assert.deepEqual([...forms[1].keys()], ['image']);
    assert.deepEqual([...forms[2].keys()], ['image', 'trajectory']);
    assert.equal(forms[2].get('trajectory'), 'lookback');
    for (const options of [{ trajectory: 'default' }, { trajectory: 'orbit' }, { frames: 481 }, { model: 'lyra2_dmd' }]) {
      await assert.rejects(submitScene(image, undefined, options));
    }
    assert.equal(forms.length, 3, 'Invalid parameters must be rejected before a POST');
  });
});
