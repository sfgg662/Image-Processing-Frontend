import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { makeSceneFixture, metadataFixture } from '../fixtures.js';

const id = '0123456789abcdef0123456789abcdef';
const second = 'fedcba9876543210fedcba9876543210';
const bytes = makeSceneFixture();

async function routes(page, status) {
  const calls = [];
  await page.route('https://fonts.**/*', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect('x-api-key' in request.headers()).toBe(false);
    const path = new URL(request.url()).pathname;
    calls.push(path);
    const job = path.includes(second) ? second : id;
    if (path.startsWith('/api/jobs/')) return status(route, job);
    if (path.endsWith('/metadata.json')) {
      const metadata = metadataFixture(job === id ? [0, 0, 0] : [1, 2, 3]);
      metadata.scene = { gaussian_count: 120, files: { 'scene.spz': { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } } };
      return route.fulfill({ json: metadata });
    }
    if (path.endsWith('/scene.spz')) return route.fulfill({ body: bytes, contentType: 'application/octet-stream', headers: { 'content-length': String(bytes.length), etag: '"fixture"' } });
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

test('manual recovery, long queue, pause and continuation do not fail the model; server failed is explicit', async ({ page }) => {
  let failed = false;
  const calls = await routes(page, (route, job) => route.fulfill({ json: failed
    ? { status: 'failed', job_id: job, error: { message: 'controlled backend failure' } }
    : { status: 'queued', job_id: job } }));
  await page.goto('/');
  await page.locator('#realistic-job').fill(id);
  await page.locator('#restore-jobs button').click();
  await expect(page.locator('#realistic-branch .branch-detail')).toContainText('排队中');
  await page.locator('#realistic-branch .read-job').click();
  await expect(page.locator('#realistic-branch')).toHaveAttribute('data-status', 'interrupted');
  await expect(page.locator('#realistic-branch .branch-detail')).toContainText('后台任务继续');
  const before = calls.length;
  await page.waitForTimeout(250);
  expect(calls.length).toBe(before);
  failed = true;
  await page.locator('#realistic-branch .read-job').click();
  await expect(page.locator('#realistic-branch')).toHaveAttribute('data-status', 'failed');
  await expect(page.locator('#realistic-branch .branch-detail')).toContainText('后台生成失败');
  await expect(page.locator('#realistic-job')).toHaveValue(id);
});

test('invalid IDs are rejected before requests, 404 is not retried, and session-only refresh restores GET', async ({ page }) => {
  const calls = await routes(page, (route) => route.fulfill({ status: 404, body: 'not found' }));
  await page.goto('/?original_job=external.invalid');
  await expect(page.locator('#recovery-message')).toContainText('无效');
  expect(calls).toEqual([]);
  await page.goto(`/?original_job=${id}`);
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'unavailable');
  expect(calls.length).toBe(1);
  await page.goto('/');
  await expect(page.locator('#original-branch')).toHaveAttribute('data-status', 'unavailable');
  expect(calls.length).toBe(2);
});
