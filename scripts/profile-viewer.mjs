import { chromium } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { validateJobId } from '../src/api.js';

// GET-only integration and GPU profiling. CLI inputs are deliberately not embedded in product code.
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const label = args.get('--label') || 'viewer';
if (!/^[a-z0-9-]+$/i.test(label)) throw Error('Invalid report label');
const job = args.get('--job');
const compareJob = args.get('--compare-job');
const cached = args.get('--cached');
if (job) validateJobId(job);
if (compareJob) validateJobId(compareJob);
if (!job && !/^[a-z0-9-]+$/i.test(cached || '')) throw Error('Use --job <job_id> or --cached <local fixture basename>');
const root = new URL('../.local-test-assets/', import.meta.url);
await mkdir(root, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: cached ? 2 : 1 });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  const apiRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path.endsWith('/scene.spz')) requests.push({ path, status: response.status(),
      range: response.request().headers().range || null, ifRange: response.request().headers()['if-range'] || null,
      contentRange: response.headers()['content-range'] || null });
  });
  await page.route('https://fonts.**/*', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    apiRequests.push({ method: route.request().method(), path });
    if (route.request().method() !== 'GET' || (path !== '/api/health' && ![job, compareJob].filter(Boolean).some((id) => path === `/api/jobs/${id}` || path.startsWith(`/api/assets/${id}/`)))) {
      await route.abort();
      throw Error('Profiler prevented an unauthorized API request');
    }
    await route.continue();
  });
  if (job) {
    await page.route('**/src/main.js*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${await response.text()}\nglobalThis.__profileApp = { get viewer() { return viewer; }, branches, restoreJobs };` });
    });
    await page.route('**/src/viewer.js*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace('diagnostics = false', 'diagnostics = true') });
    });
    if (args.get('--interrupt') === 'true') await page.addInitScript(() => {
      const nativeFetch = window.fetch.bind(window);
      let interrupted = false;
      window.fetch = async (input, options) => {
        const response = await nativeFetch(input, options);
        if (interrupted || !String(input).endsWith('/scene.spz') || response.status !== 200) return response;
        interrupted = true;
        const reader = response.body.getReader();
        let received = 0;
        return new Response(new ReadableStream({
          async pull(controller) {
            if (received > 1048576) {
              await reader.cancel();
              controller.error(new TypeError('Controlled client stream interruption for resume verification'));
              return;
            }
            const next = await reader.read();
            if (next.done) controller.close();
            else { received += next.value.length; controller.enqueue(next.value); }
          }, cancel() { return reader.cancel(); },
        }), { status: response.status, headers: response.headers });
      };
    });
    await page.goto(`http://127.0.0.1:5173/?realistic_job=${job}`);
    // Observe the module already loaded by HTML, including Vite's timestamp URL.
    // Importing /src/main.js again could execute a second application instance.
    await page.waitForFunction(() => Boolean(globalThis.__profileApp));
  } else {
    const bytes = await readFile(new URL(`${cached}.spz`, root));
    const metadata = JSON.parse(await readFile(new URL(`${cached}.json`, root), 'utf8'));
    await page.route('**/__perf.html', (route) => route.fulfill({ contentType: 'text/html', body: '<style>body{margin:0}#canvas-container{width:1280px;height:720px}</style><div id="canvas-container"></div><script type="module">import {initViewer} from "/src/viewer.js";globalThis.viewer=initViewer(document.querySelector("#canvas-container"),{diagnostics:true});</script>' }));
    await page.route('**/__profile-asset', (route) => route.fulfill({ body: bytes, contentType: 'application/octet-stream' }));
    await page.goto('http://127.0.0.1:5173/__perf.html');
    await page.waitForFunction(() => Boolean(globalThis.viewer));
    await page.evaluate(async (metadata) => { await viewer.loadScene(await (await fetch('/__profile-asset')).blob(), metadata); }, metadata);
  }
  const results = [];
  async function measure(name, branch) {
    await page.waitForFunction(({ branch, job }) => {
      const viewer = job ? globalThis.__profileApp?.viewer : globalThis.viewer;
      return viewer?.getViewState().ready && (!job || __profileApp.branches[branch]?.scene);
    }, { branch, job }, { timeout: 300000 });
    const canvases = await page.locator('#canvas-container canvas').count();
    if (canvases !== 1) throw Error(`Expected one canvas, observed ${canvases}`);
    await page.evaluate((job) => (job ? __profileApp.viewer : viewer).startDemo(), job);
    await page.waitForTimeout(8000);
    const result = await page.evaluate(({ job, branch }) => {
      const target = job ? __profileApp.viewer : viewer;
      target.stopDemo();
      const data = job ? __profileApp.branches[branch] : null;
      return { ...target.getPerformanceSnapshot(), camera: target.getViewState(),
        download: data?.downloadMetrics, metadataCount: data?.metadata?.scene?.gaussian_count,
        reconstructionResolution: data?.metadata?.parameters?.resolution };
    }, { job, branch });
    result.label = name;
    result.browser = await browser.version();
    result.network = job ? 'live same-origin Vite GET' : 'cached real GET asset';
    result.canvases = canvases;
    results.push(result);
    await page.screenshot({ path: new URL(`${label}-${name}.png`, root).pathname.replace(/^\/(\w:)/, '$1') });
    console.log(JSON.stringify({ label: name, fps: result.fps, decodeMs: result.decodeMs, sourceUploadGpuMs: result.sourceUploadGpuMs, prepareMs: result.prepareMs, resolution: [result.width, result.height], sourceSplats: result.sourceSplats, displayedSplats: result.displayedSplats, download: result.download }));
    await writeFile(new URL(`${label}.json`, root), JSON.stringify({ results, requests, apiRequests, errors }, null, 2));
  }
  await measure('initial', 'realistic');
  if (compareJob) {
    await page.evaluate(({ original, realistic }) => __profileApp.restoreJobs({ original, realistic }), { original: compareJob, realistic: job });
    await page.waitForFunction(() => __profileApp.viewer?.getViewState().ready && __profileApp.branches.original?.scene && document.querySelector('[data-branch="original"]').getAttribute('aria-selected') === 'true', null, { timeout: 300000 });
    await measure('large', 'original');
    await page.locator('[data-branch="realistic"]').click();
    await measure('switched-back', 'realistic');
  }
  if (errors.length) throw Error(`Browser reported ${errors.length} runtime errors`);
  await page.evaluate((job) => (job ? __profileApp.viewer : viewer).dispose(), job);
} finally { await browser.close(); }
