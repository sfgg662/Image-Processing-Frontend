import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPixelRatio, defaultRenderPolicy } from '../src/viewer-performance.js';

test('pixel budget caps physical pixels independently of Gaussian count and preserves aspect', () => {
  for (const [width, height, dpr] of [[1280, 720, 2], [3840, 2160, 3], [390, 310, 1]]) {
    const ratio = renderPixelRatio(width, height, dpr);
    assert.ok(ratio <= dpr && ratio <= defaultRenderPolicy.pixelRatioCap);
    assert.ok(Math.floor(width * ratio) * Math.floor(height * ratio) <= defaultRenderPolicy.maxPixels);
    assert.equal(Math.abs((width * ratio) / (height * ratio) - width / height) < 1e-9, true);
  }
});
