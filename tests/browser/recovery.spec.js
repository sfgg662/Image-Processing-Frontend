import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { makeSceneFixture, metadataFixture } from '../fixtures.js';

const id = '0123456789abcdef0123456789abcdef';
const second = 'fedcba9876543210fedcba9876543210';
const bytes = makeSceneFixture();

async function routes(page, status, asset) {
  const calls = [];
  await page.route('https://fonts.**/*', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect('x-api-key' in request.headers()).toBe(false);
    const path = new URL(request.url()).pathname;
    if(path === '/api/style/options') return route.fulfill({json:{enabled:false}});
    if (path === '/api/health') return route.fulfill({ json: { model: 'flashworld' } });
    calls.push(path);
    const job = path.includes(second) ? second : id;
    if (path.startsWith('/api/jobs/')) return status(route, job);
    if (path.endsWith('/metadata.json')) {
      const metadata = metadataFixture(job === id ? [0, 0, 0] : [1, 2, 3]);
      metadata.scene = { gaussian_count: 120, files: { 'scene.spz': { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } } };
      return route.fulfill({ json: metadata });
    }
    if (path.endsWith('/scene.spz')) return asset ? asset(route, job) : route.fulfill({ body: bytes, contentType: 'application/octet-stream', headers: { 'content-length': String(bytes.length), etag: '"fixture"' } });
    throw Error('Unexpected API request');
  });
  return calls;
}
const complete = (job) => ({ status: 'completed', job_id: job, assets: { spz: `/api/assets/${job}/scene.spz`, metadata: `/api/assets/${job}/metadata.json` } });

test('query recovery survives transient 500 and refresh, downloads both branch cameras, and sends only GET', async ({ page }) => {
  let reads = 0;
  const calls = await routes(page, (route, job) => {
    reads += 1;
    if (reads === 1) return route.fulfill({ status: 500, body: 'temporary proxy failure' });
    return route.fulfill({ json: complete(job) });
  });
  await page.goto(`/?original_job=${id}&realistic_job=${second}`);
  await expect(page.locator('#lateral-demo')).toBeEnabled({ timeout: 15000 });
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'completed');
  await expect(page.locator('#realistic-branch')).toHaveAttribute('data-status', 'completed');
  await expect(page.locator('#original-branch .transfer-detail')).toContainText('100.0%');
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('painting-world.jobs.v1')));
  expect(saved).toEqual({ original: id, realistic: second });
  await page.getByRole('tab', { name: '写实场景' }).click();
  await expect(page.locator('#viewer-status')).toContainText('可交互');
  await page.reload();
  await expect(page.locator('#lateral-demo')).toBeEnabled({ timeout: 15000 });
  expect(calls.filter((path) => path.startsWith('/api/jobs/')).length).toBeGreaterThanOrEqual(5);
});

test('queued and terminal failed tasks cannot be restarted with the download button', async ({ page }) => {
  let failed = false;
  await routes(page, (route, job) => route.fulfill({ json: failed
    ? { status: 'failed', job_id: job, error: { message: 'controlled backend failure' } }
    : { status: 'queued', job_id: job } }));
  await page.goto(`/?realistic_job=${id}`);
  await expect(page.locator('#realistic-branch .branch-detail')).toContainText('排队中');
  await expect(page.locator('#retry-download')).toBeDisabled();
  failed = true;
  await page.reload();
  await expect(page.locator('#realistic-branch')).toHaveAttribute('data-status', 'failed');
  await expect(page.locator('#realistic-branch .branch-detail')).toContainText('后台生成失败');
  await expect(page.locator('#retry-download')).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('painting-world.jobs.v1')).realistic)).toBe(id);
});

test('invalid IDs are rejected before requests, 404 is not retried, and session-only refresh restores GET', async ({ page }) => {
  const calls = await routes(page, (route) => route.fulfill({ status: 404, body: 'not found' }));
  await page.goto('/?original_job=external.invalid');
  await expect(page.locator('#download-message')).toContainText('无效');
  expect(calls).toEqual([]);
  await page.goto(`/?original_job=${id}`);
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'unavailable');
  expect(calls.length).toBe(1);
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'unavailable');
  expect(calls.length).toBe(2);
});

test('desktop and mobile show only a compact retry button without task ID inputs', async ({ page }) => {
  const calls = await routes(page, (route, job) => route.fulfill({ json: complete(job) }));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
    await expect(page.getByRole('button', { name: '重新下载', exact: true })).toHaveCount(1);
    await expect(page.locator('#retry-download')).toBeDisabled();
    await expect(page.locator('#restore-jobs, #original-job, #realistic-job, .read-job')).toHaveCount(0);
    await expect(page.locator('#download-message')).toBeHidden();
    const branches = await page.locator('.branch-list').boundingBox();
    const button = await page.locator('#retry-download').boundingBox();
    expect(button.y).toBeGreaterThan(branches.y + branches.height);
  }
  expect(calls).toEqual([]);
});

test('interrupted current task resumes via one button and Range without any POST or ID entry', async ({ page }) => {
  let canResume = false;
  const ranges = [];
  const half = Math.floor(bytes.length / 2);
  const calls = await routes(page, (route, job) => route.fulfill({ json: complete(job) }), (route, job) => {
    const range = route.request().headers().range;
    if (job === id && range) {
      expect(range).toBe(`bytes=${half}-`);
      expect(route.request().headers()['if-range']).toBe('"fixture"');
      ranges.push(range);
      if (!canResume) return route.fulfill({ status: 503, body: 'temporary fixture outage' });
      return route.fulfill({ status: 206, body: bytes.subarray(half), contentType: 'application/octet-stream',
        headers: { 'content-range': `bytes ${half}-${bytes.length - 1}/${bytes.length}`, 'content-length': String(bytes.length - half), etag: '"fixture"' } });
    }
    return route.fulfill({ body: bytes, contentType: 'application/octet-stream', headers: { 'content-length': String(bytes.length), etag: '"fixture"' } });
  });
  await page.addInitScript((job) => {
    const nativeFetch = window.fetch.bind(window);
    let interrupted = false;
    window.fetch = async (input, options) => {
      const response = await nativeFetch(input, options);
      if (interrupted || !String(input).endsWith(`/api/assets/${job}/scene.spz`) || response.status !== 200) return response;
      interrupted = true;
      const data = await response.arrayBuffer();
      return new Response(data.slice(0, Math.floor(data.byteLength / 2)), { headers: response.headers });
    };
  }, id);
  await page.goto(`/?original_job=${id}&realistic_job=${second}`);
  await expect(page.locator('#retry-download')).toBeEnabled({ timeout: 20000 });
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'interrupted');
  await page.getByRole('tab', { name: '写实场景' }).click();
  await expect(page.locator('#retry-download')).toBeDisabled();
  await page.getByRole('tab', { name: '古风场景' }).click();
  await expect(page.locator('#retry-download')).toBeEnabled();
  const readsBefore = calls.filter((path) => path === `/api/jobs/${id}`).length;
  canResume = true;
  await page.locator('#retry-download').click();
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'completed', { timeout: 10000 });
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  await expect(page.locator('#retry-download')).toBeDisabled();
  await expect(page.locator('#original-branch .transfer-detail')).toContainText('100.0%');
  expect(calls.filter((path) => path === `/api/jobs/${id}`).length).toBe(readsBefore + 1);
  expect(ranges.length).toBe(4);
});
