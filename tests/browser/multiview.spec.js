import { test, expect } from '@playwright/test';
import { makeSceneFixture, metadataFixture } from '../fixtures.js';

const id = '0123456789abcdef0123456789abcdef';
const second = 'fedcba9876543210fedcba9876543210';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV1sAAAAASUVORK5CYII=', 'base64');
const file = (name, buffer = png, mimeType = 'image/png') => ({ name, buffer, mimeType });
const capability = (overrides = {}) => ({ enabled: true, min_images: 2, max_images: 8, max_total_upload_bytes: 10485760, ...overrides });

async function backend(page, { caps = capability(), reject = 0, beforePost, beforeHealth, jobStatus, metadataViews = 3 } = {}) {
  const calls = [];
  await page.route('https://fonts.**/*', (route) => route.abort());
  await page.route('**/src/main.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nglobalThis.__multiApp = { branches, get viewer() { return viewer; } };` });
  });
  // All APIs, including POST, are fulfilled locally. Never route.continue() to a GPU service.
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if(path === '/api/style/options') return route.fulfill({json:{enabled:false}});
    expect('x-api-key' in request.headers()).toBe(false);
    const call = { path, method: request.method() };
    calls.push(call);
    if (path === '/api/health') {
      expect(request.method()).toBe('GET');
      await beforeHealth?.();
      return route.fulfill({ json: { model: 'lyra2_dmd', ...(caps === null ? {} : { capabilities: { multiview: caps } }) } });
    }
    if (path === '/api/generate/multiview') {
      expect(request.method()).toBe('POST');
      const form = await new Response(request.postDataBuffer(), { headers: { 'content-type': request.headers()['content-type'] } }).formData();
      call.fields = [...form.keys()];
      call.files = form.getAll('images').map((value) => value.name);
      await beforePost?.();
      return reject ? route.fulfill({ status: reject, json: { detail: 'mock backend rejection' } })
        : route.fulfill({ status: 202, json: { job_id: id, status: 'queued' } });
    }
    if (request.method() !== 'GET') {
      await route.abort();
      throw Error(`Unexpected paid/single-image API: ${path}`);
    }
    if (path.startsWith('/api/jobs/')) {
      const job = path.split('/').at(-1);
      const status = jobStatus?.(job) || { status: 'completed' };
      return route.fulfill({ json: { job_id: job, model: 'lyra2_dmd', mode: job === id ? 'multiview' : 'single_image', ...status,
        ...(status.status && status.status !== 'completed' ? {} : { assets: { spz: `/api/assets/${job}/scene.spz`, metadata: `/api/assets/${job}/metadata.json` } }),
      } });
    }
    if (path.endsWith('/metadata.json')) {
      const metadata = metadataFixture(path.includes(second) ? [-1, 2, 3] : [5, 1, 2]);
      metadata.parameters = { ...metadata.parameters, input_views: metadataViews, preview_render_frames: 121, dmd: false };
      return route.fulfill({ json: metadata });
    }
    if (path.endsWith('/scene.spz')) return route.fulfill({ body: makeSceneFixture(), contentType: 'application/octet-stream' });
    await route.abort();
    throw Error(`Unexpected mock path: ${path}`);
  });
  return calls;
}

const enterMulti = async (page) => {
  await expect(page.locator('#original-mode option[value="multiview"]')).toBeEnabled();
  await page.locator('#original-mode').selectOption('multiview');
};
const names = (page) => page.locator('.view-copy > span').allTextContents();

for (const [name, caps] of [['missing', null], ['disabled', capability({ enabled: false })], ['incomplete', { enabled: true }]]) {
  test(`multiview ${name} capability disables the choice with an explanation`, async ({ page }) => {
    const calls = await backend(page, { caps });
    await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#original-mode')).toHaveValue('single_image');
    await expect(page.locator('#original-mode option[value="multiview"]')).toBeDisabled();
    await expect(page.locator('#multiview-support')).toContainText(name === 'incomplete' ? '未提供有效' : '尚不支持');
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
}

test('current original counts as reference; thumbnails reorder, promote and delete without submitting', async ({ page }, testInfo) => {
  const calls = await backend(page);
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await page.locator('#image-input').setInputFiles(file('original.png'));
  await enterMulti(page);
  await expect(page.locator('.view-item')).toHaveCount(1);
  await expect(page.locator('.view-copy strong').first()).toHaveText('参考图 · 第 1 张');
  await expect(page.locator('#generate')).toBeDisabled();
  await expect(page.locator('#multiview-message')).toContainText('当前 1 张');
  await expect(page.locator('#generation-view')).toBeHidden();
  await expect(page.locator('#generation-mode')).toBeDisabled();
  await page.locator('#views-input').setInputFiles([file('right.jpg', png, 'image/jpeg'), file('left.png')]);
  await expect(page.locator('#generate')).toBeEnabled();
  await page.getByRole('button', { name: '上移第 3 张视角', exact: true }).click();
  await page.getByRole('button', { name: '上移第 2 张视角', exact: true }).click();
  expect(await names(page)).toEqual(['left.png', 'original.png', 'right.jpg']);
  await page.getByRole('button', { name: '删除第 1 张视角', exact: true }).click();
  expect(await names(page)).toEqual(['original.png', 'right.jpg']);
  await page.getByRole('button', { name: '下移第 1 张视角', exact: true }).click();
  expect(await names(page)).toEqual(['right.jpg', 'original.png']);
  await expect(page.locator('#input-message')).toHaveText('right.jpg');
  await page.locator('#original-mode').selectOption('single_image');
  await expect(page.locator('#multiview-upload')).toBeHidden();
  await expect(page.locator('#generation-view')).toBeVisible();
  await expect(page.locator('#generation-mode option[value="lookback"]')).toHaveText('大视角重建（实验）');
  await enterMulti(page);
  expect(await names(page)).toEqual(['right.jpg', 'original.png']);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const box = await page.locator('#multiview-upload').boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`multiview-${width}.png`), fullPage: true });
  }
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
});

test('server limits include the original, reject excess total bytes and non-JPEG/PNG without changing the draft', async ({ page }) => {
  const calls = await backend(page, { caps: capability({ min_images: 3, max_images: 3, max_total_upload_bytes: png.length * 3 }) });
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await enterMulti(page);
  await page.locator('#views-input').setInputFiles([file('a.png'), file('b.png')]);
  await expect(page.locator('#generate')).toBeDisabled();
  await expect(page.locator('#multiview-message')).toContainText('需要 3–3 张');
  await page.locator('#views-input').setInputFiles(file('large.png', Buffer.alloc(png.length + 1)));
  await expect(page.locator('#multiview-message')).toContainText('超过服务上限');
  await page.locator('#views-input').setInputFiles(file('bad.webp', png, 'image/webp'));
  await expect(page.locator('#multiview-message')).toContainText('JPEG 或 PNG');
  expect(await names(page)).toEqual(['a.png', 'b.png']);
  await page.locator('#views-input').setInputFiles(file('c.png'));
  await expect(page.locator('#generate')).toBeEnabled();
  await page.locator('#views-input').setInputFiles(file('d.png'));
  await expect(page.locator('#multiview-message')).toContainText('当前 4 张');
  expect(await names(page)).toEqual(['a.png', 'b.png', 'c.png']);
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
});

test('multiview submits only ordered images, survives mode changes, preserves the other scene and refreshes GET-only', async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = await backend(page, { beforePost: () => gate });
  await page.goto(`/?realistic_job=${second}`);
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  await enterMulti(page);
  await page.locator('#views-input').setInputFiles([file('reference.png'), file('right.png'), file('left.png')]);
  await page.getByRole('button', { name: '上移第 3 张视角', exact: true }).click();
  await page.locator('#generate').click();
  await expect.poll(() => calls.filter((call) => call.method === 'POST').length).toBe(1);
  await page.locator('#original-mode').selectOption('single_image');
  await expect(page.locator('#original-branch')).toHaveAttribute('data-mode', 'multiview');
  release();
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'completed');
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  expect(calls.filter((call) => call.method === 'POST')).toEqual([{ path: '/api/generate/multiview', method: 'POST', fields: ['images', 'images', 'images'], files: ['reference.png', 'left.png', 'right.png'] }]);
  await expect(page.locator('#original-branch .branch-mode')).toHaveText('多图重建 · 输入 3 张');
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('painting-world.job-details.v1')));
  expect(saved.original).toEqual({ jobId: id, mode: 'multiview' });
  const state = () => page.evaluate(() => __multiApp.viewer.getViewState());
  expect((await state()).initialPosition).toEqual([5, 1, 2]);
  await page.getByRole('tab', { name: '写实场景', exact: true }).click();
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  expect((await state()).initialPosition).toEqual([-1, 2, 3]);
  const before = calls.length;
  await page.reload();
  await page.locator('#original-mode').selectOption('single_image');
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'completed');
  await expect(page.locator('#original-branch .branch-mode')).toHaveText('多图重建 · 输入 3 张');
  expect(calls.slice(before).every((call) => call.method === 'GET')).toBe(true);
  await expect(page.locator('#original-mode')).toHaveValue('single_image');
});

test('DMD model name does not invent a video phase or input counts from GS preview frames', async ({ page }) => {
  let complete = false;
  const calls = await backend(page, { metadataViews: 2, jobStatus: () => complete ? { status: 'completed' } : { status: 'running', stage: 'gaussian_reconstruction' } });
  await page.goto(`/?original_job=${id}`);
  await expect(page.locator('#original-branch .branch-detail')).toHaveText('正在重建高斯场景');
  await expect(page.locator('#original-branch progress')).toBeHidden();
  await expect(page.locator('#original-branch')).not.toContainText('正在生成视频');
  complete = true;
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'completed');
  await expect(page.locator('#original-branch .branch-mode')).toHaveText('多图重建 · 输入 2 张');
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
});

for (const [status, message] of [[422, '真实内容和尺寸'], [429, '队列已满']]) {
  test(`${status} submission has a clear hint, never retries, and is not backend generation failure`, async ({ page }) => {
    const calls = await backend(page, { reject: status });
    await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
    await enterMulti(page);
    await page.locator('#views-input').setInputFiles([file('first.png'), file('second.png')]);
    await page.locator('#generate').click();
    await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'unavailable');
    await expect(page.locator('#original-branch .branch-detail')).toContainText(message);
    await expect(page.locator('#original-branch .branch-detail')).toContainText('不会自动重试');
    await expect(page.locator('#retry-download')).toBeDisabled();
    await page.waitForLoadState('networkidle');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(calls.filter((call) => call.path.startsWith('/api/jobs/'))).toHaveLength(0);
  });
}

test('new multiview checks current capability again and submits nothing when it is revoked', async ({ page }) => {
  const caps = capability();
  const calls = await backend(page, { caps });
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await enterMulti(page);
  await page.locator('#views-input').setInputFiles([file('first.png'), file('second.png')]);
  caps.enabled = false;
  await page.locator('#generate').click();
  await expect(page.locator('#original-branch .branch-detail')).toContainText('尚不支持多图重建');
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
});
