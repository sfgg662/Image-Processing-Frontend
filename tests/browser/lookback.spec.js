import { test, expect } from '@playwright/test';
import { makeSceneFixture, metadataFixture } from '../fixtures.js';

const id = '0123456789abcdef0123456789abcdef';
const second = 'fedcba9876543210fedcba9876543210';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV1sAAAAASUVORK5CYII=', 'base64');
const upload = (page) => page.locator('#image-input').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: png });

// Every API request is fulfilled locally. Even the POST tests never reach Vite/the GPU host.
async function backend(page, { health = () => ({ model: 'lyra2_dmd' }), healthStatus = () => 200, beforeHealth, beforeRealistic } = {}) {
  const calls = [];
  let submits = 0;
  await page.route('https://fonts.**/*', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if(path === '/api/style/options') return route.fulfill({json:{enabled:false}});
    expect('x-api-key' in request.headers()).toBe(false);
    calls.push({ path, method: request.method(), body: request.postDataBuffer() });
    if (path === '/api/health') {
      expect(request.method()).toBe('GET');
      await beforeHealth?.();
      return route.fulfill({ status: healthStatus(), json: health() });
    }
    if (path === '/api/preprocess' || path === '/api/realistic') {
      expect(request.method()).toBe('POST');
      if (path === '/api/realistic') await beforeRealistic?.();
      return route.fulfill({ body: png, contentType: 'image/png' });
    }
    if (path === '/api/generate') {
      expect(request.method()).toBe('POST');
      submits += 1;
      return route.fulfill({ json: { job_id: submits % 2 ? id : second } });
    }
    expect(request.method()).toBe('GET');
    if (path.startsWith('/api/jobs/')) {
      const job = path.split('/').at(-1);
      return route.fulfill({ json: { job_id: job, status: 'completed', assets: {
        spz: `/api/assets/${job}/scene.spz`, metadata: `/api/assets/${job}/metadata.json`,
      } } });
    }
    if (path.endsWith('/scene.spz')) return route.fulfill({ body: makeSceneFixture(), contentType: 'application/octet-stream' });
    if (path.endsWith('/metadata.json')) {
      const metadata = metadataFixture();
      metadata.parameters.trajectory = 'lookback';
      return route.fulfill({ json: metadata });
    }
    await route.abort();
    throw Error(`Unexpected mock API path: ${path}`);
  });
  return calls;
}

for (const model of ['lyra2_dmd', 'flashworld', 'lyra2', null]) {
  test(`experimental view capability gate: ${model}`, async ({ page }) => {
    const calls = await backend(page, { health: () => ({ model }) });
    await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
    await page.waitForLoadState('networkidle');
    if (model === 'lyra2_dmd') {
      await expect(page.locator('#generation-view')).toBeVisible();
      await expect(page.locator('#generation-mode')).toHaveValue('default');
      await expect(page.locator('#lookback-note')).toHaveCount(0);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.locator('#generation-mode').selectOption('lookback');
        await expect(page.locator('#generation-mode option[value="lookback"]')).toHaveText('大视角重建（实验）');
        const box = await page.locator('#generation-view').boundingBox();
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
    } else await expect(page.locator('#generation-view')).toBeHidden();
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
}

test('failed health keeps experiments hidden and ordinary mode available', async ({ page }) => {
  const calls = await backend(page, { healthStatus: () => 401 });
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#generation-view')).toBeHidden();
  await upload(page);
  await expect(page.locator('#generate')).toBeEnabled();
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
});

test('only explicit new lookback submissions add trajectory; normal mode uses server defaults', async ({ page }) => {
  let release;
  let hold = false;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = await backend(page, { beforeRealistic: () => hold ? gate : undefined });
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await expect(page.locator('#generation-view')).toBeVisible();
  await upload(page);
  // Ordinary first, explicitly selected experiment second, explicitly ordinary again last.
  for (const [index, mode] of ['default', 'lookback', 'default'].entries()) {
    hold = mode === 'lookback';
    await page.locator('#generation-mode').selectOption(mode);
    await page.locator('#generate').click();
    await expect.poll(() => calls.filter((call) => call.path === '/api/generate').length).toBeGreaterThanOrEqual(index * 2 + 1);
    if (hold) {
      await expect(page.locator('#generation-mode')).toBeDisabled();
      // Even a programmatic change cannot alter the in-flight branch snapshot.
      await page.locator('#generation-mode').evaluate((select) => { select.value = 'default'; });
      release();
    }
    await expect(page.locator('#generate')).toBeEnabled();
    const generated = calls.filter((call) => call.path === '/api/generate').slice(index * 2);
    expect(generated).toHaveLength(2);
    for (const call of generated) {
      const parts = [...call.body.toString().matchAll(/Content-Disposition: form-data; name="([^"]+)"/g)].map((match) => match[1]);
      expect(parts).toEqual(mode === 'lookback' ? ['image', 'trajectory'] : ['image']);
      if (mode === 'lookback') expect(call.body.toString()).toContain('\r\n\r\nlookback\r\n');
    }
  }
  expect(calls.filter((call) => call.path === '/api/health')).toHaveLength(2);
  expect(calls.filter((call) => call.path === '/api/realistic')).toHaveLength(3);
});

test('recovering an existing lookback branch is GET-only and does not select new-task experiments', async ({ page }) => {
  const calls = await backend(page);
  await page.goto(`/?realistic_job=${id}`);
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  await expect(page.locator('#generation-mode')).toHaveValue('default');
  await expect(page.locator('#realistic-branch .branch-mode')).toContainText('大视角重建（实验）');
  await expect(page.locator('#original-branch .branch-detail')).toHaveText('等待生成');
  await page.locator('#generation-mode').selectOption('lookback');
  await expect(page.locator('#retry-download')).toBeDisabled();
  await page.reload();
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  await expect(page.locator('#generation-mode')).toHaveValue('default');
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
  expect(calls.filter((call) => call.path === `/api/jobs/${second}`)).toHaveLength(0);
});

for (const changed of ['flashworld', 'offline']) {
  test(`preflight ${changed} prevents every upload and paid POST`, async ({ page }) => {
    let fresh = false;
    const calls = await backend(page, {
      health: () => ({ model: fresh && changed === 'flashworld' ? 'flashworld' : 'lyra2_dmd' }),
      healthStatus: () => fresh && changed === 'offline' ? 401 : 200,
    });
    await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
    await expect(page.locator('#generation-view')).toBeVisible();
    await upload(page);
    await page.locator('#generation-mode').selectOption('lookback');
    fresh = true;
    await page.locator('#generate').click();
    await expect(page.locator('#input-message')).toContainText('未提交任务');
    await expect(page.locator('#generate')).toBeEnabled();
    await expect(page.locator('#generation-view')).toBeHidden();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });
}

test('changing the input while checking experimental capability cancels the old submission', async ({ page }) => {
  let reads = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = await backend(page, { beforeHealth: () => ++reads > 1 ? gate : undefined });
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await expect(page.locator('#generation-view')).toBeVisible();
  await upload(page);
  await page.locator('#generation-mode').selectOption('lookback');
  await page.locator('#generate').click();
  await expect.poll(() => reads).toBe(2);
  await upload(page);
  release();
  await expect(page.locator('#generate')).toBeEnabled();
  await expect(page.locator('#generation-mode')).toBeEnabled();
  await page.waitForLoadState('networkidle');
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
});
