import { test, expect } from '@playwright/test';
import { readFile, access } from 'node:fs/promises';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { makeSceneFixture, metadataFixture } from '../fixtures.js';

const state = (page) => page.evaluate(() => globalThis.__testApp.viewer.getViewState());
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const difference = (a, b) => a.map((v, i) => v - b[i]);
const sameQuaternion = (a, b) => Math.abs(a.reduce((sum, v, i) => sum + v * b[i], 0));

async function instrumentApp(page) {
  await page.route('https://fonts.**/*', (route) => route.abort());
  // Test adapter appended to Vite's transformed module, never shipped in product JavaScript.
  await page.route('**/src/main.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nglobalThis.__testApp = { branches, switchScene, get viewer() { return viewer; }, handleImageSelect };` });
  });
  await page.goto('/');
  await page.locator('#original-mode').selectOption('single_image');
  await page.waitForFunction(() => Boolean(globalThis.__testApp));
}

async function loadBranches(page) {
  await page.evaluate(async () => {
    const { downloadSceneAssets } = await import('/src/api.js');
    for (const name of ['original', 'realistic']) {
      const job = `fixture-${name}`;
      Object.assign(__testApp.branches[name], await downloadSceneAssets(job, {
        spz: `/api/assets/${job}/scene.spz`, metadata: `/api/assets/${job}/metadata.json`,
      }));
    }
    await __testApp.switchScene('original');
  });
  await expect(page.locator('#lateral-demo')).toBeEnabled();
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    expect(route.request().method(), 'Tests must never submit a generation request').toBe('GET');
    expect('x-api-key' in route.request().headers()).toBe(false);
    const url = new URL(route.request().url());
    if(url.pathname === '/api/style/options') return route.fulfill({json:{enabled:false}});
    if (url.pathname === '/api/health') return route.fulfill({ json: { model: 'flashworld' } });
    const name = url.pathname.includes('fixture-realistic') ? 'realistic' : 'original';
    if (url.pathname.endsWith('/scene.spz')) return route.fulfill({ body: makeSceneFixture(), contentType: 'application/octet-stream' });
    if (url.pathname.endsWith('/metadata.json')) {
      const metadata = metadataFixture(name === 'original' ? [0, 0, 0] : [3, 1, 4]);
      if (name === 'realistic') {
        metadata.camera.generation_input_c2w_exported = [[0, 0, 1, 3], [0, 1, 0, 1], [-1, 0, 0, 4], [0, 0, 0, 1]];
        metadata.camera.generation_input_intrinsics_pixels[0][0] = 700;
      }
      return route.fulfill({ json: metadata });
    }
    throw new Error(`Unexpected API call: ${url.pathname}`);
  });
  await instrumentApp(page);
});

test.afterEach(async ({ page }) => {
  await page.evaluate(() => globalThis.__testApp?.viewer?.dispose()).catch(() => {});
});

async function dragCanvas(page, { button = 'left', shift = false, dx = 70, dy = 25 } = {}) {
  const box = await page.locator('#canvas-container canvas').boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down({ button });
  await page.mouse.move(box.x + box.width * 0.5 + dx, box.y + box.height * 0.45 + dy, { steps: 10 });
  await page.mouse.up({ button });
  if (shift) await page.keyboard.up('Shift');
}

test('canvas receives gestures beneath hints; rotate, wheel, right pan, Shift pan and scoped context menu', async ({ page }) => {
  await loadBranches(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const hit = await page.locator('#viewer-label').evaluate((label) => {
    const box = label.getBoundingClientRect();
    return document.elementFromPoint(box.x + 10, box.y + 10).tagName;
  });
  expect(hit).toBe('CANVAS');
  let before = await state(page);
  await dragCanvas(page);
  let after = await state(page);
  expect(sameQuaternion(before.quaternion, after.quaternion)).toBeLessThan(0.9999);
  await page.locator('#reset-camera').click();
  before = await state(page);
  await page.locator('canvas').hover();
  await page.mouse.wheel(0, -180);
  await expect.poll(async () => distance((await state(page)).position, before.target)).toBeLessThan(distance(before.position, before.target));
  await page.mouse.wheel(0, 360);
  await expect.poll(async () => distance((await state(page)).position, before.target)).toBeGreaterThan(distance(before.position, before.target));
  for (const options of [{ button: 'right' }, { shift: true }]) {
    await page.locator('#reset-camera').click();
    before = await state(page);
    await dragCanvas(page, options);
    after = await state(page);
    expect(distance(before.position, after.position)).toBeGreaterThan(0.001);
    expect(distance(difference(after.position, before.position), difference(after.target, before.target))).toBeLessThan(1e-8);
    expect(sameQuaternion(before.quaternion, after.quaternion)).toBeCloseTo(1, 9);
  }
  expect(await page.evaluate(() => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.querySelector('canvas').dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(true);
  expect(await page.evaluate(() => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.querySelector('h1').dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);
  expect(errors).toEqual([]);
});

test('focused WASDQE movement, blur stops held keys, inputs and Ctrl shortcuts remain usable', async ({ page }) => {
  await loadBranches(page);
  await page.locator('canvas').click();
  for (const key of ['w', 'a', 's', 'd', 'q', 'e']) {
    const before = await state(page);
    await page.keyboard.down(key);
    await expect.poll(async () => distance(before.position, (await state(page)).position)).toBeGreaterThan(0.001);
    await page.keyboard.up(key);
    const after = await state(page);
    expect(distance(difference(after.position, before.position), difference(after.target, before.target))).toBeLessThan(1e-8);
  }
  await page.keyboard.down('w');
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'test-input';
    document.querySelector('.input-panel').append(input);
    input.focus();
  });
  const stopped = await state(page);
  await page.locator('#test-input').fill('wasdqe');
  await page.keyboard.up('w');
  await page.waitForTimeout(150);
  expect(distance(stopped.position, (await state(page)).position)).toBeLessThan(1e-10);
  await expect(page.locator('#test-input')).toHaveValue('wasdqe');
  await page.locator('canvas').click();
  const beforeShortcut = await state(page);
  await page.keyboard.press('Control+a');
  await page.waitForTimeout(150);
  expect(distance(beforeShortcut.position, (await state(page)).position)).toBeLessThan(1e-10);
  await page.keyboard.down('w');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const blurred = await state(page);
  await page.waitForTimeout(150);
  await page.keyboard.up('w');
  expect(distance(blurred.position, (await state(page)).position)).toBeLessThan(1e-10);
});

test('touch rotation and two-finger pan/pinch work in a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loadBranches(page);
  await page.locator('canvas').scrollIntoViewIfNeeded();
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const box = await page.locator('canvas').boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const touch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
  const before = await state(page);
  await touch('touchStart', [{ x, y, id: 1 }]);
  await touch('touchMove', [{ x: x + 30, y: y + 10, id: 1 }]);
  await touch('touchEnd', []);
  expect(sameQuaternion((await state(page)).quaternion, before.quaternion)).toBeLessThan(0.9999);
  await page.locator('#reset-camera').click();
  const beforePan = await state(page);
  await touch('touchStart', [{ x: x - 25, y, id: 1 }, { x: x + 25, y, id: 2 }]);
  await touch('touchMove', [{ x: x - 15, y: y + 20, id: 1 }, { x: x + 35, y: y + 20, id: 2 }]);
  await touch('touchEnd', []);
  const panned = await state(page);
  expect(distance(beforePan.target, panned.target)).toBeGreaterThan(0.001);
  expect(sameQuaternion(beforePan.quaternion, panned.quaternion)).toBeCloseTo(1, 8);
  await touch('touchStart', [{ x: x - 25, y, id: 1 }, { x: x + 25, y, id: 2 }]);
  await touch('touchMove', [{ x: x - 45, y, id: 1 }, { x: x + 45, y, id: 2 }]);
  await touch('touchEnd', []);
  const pinched = await state(page);
  expect(distance(pinched.position, pinched.target)).toBeLessThan(distance(panned.position, panned.target));
  await session.detach();
});

test('image selection retains upload preview and clears previous scenes without submitting a task', async ({ page }) => {
  await loadBranches(page);
  await page.locator('#image-input').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64') });
  await expect(page.locator('#source-image')).toBeVisible();
  await expect(page.locator('#generate')).toBeEnabled();
  await expect(page.locator('#lateral-demo')).toBeDisabled();
  expect((await state(page)).ready).toBe(false);
  expect(await page.evaluate(() => Object.keys(__testApp.branches.original).includes('scene'))).toBe(false);
});

test('branch camera association, non-identity rotation, resize and rapid scene switches', async ({ page }) => {
  await loadBranches(page);
  expect(distance((await state(page)).position, [0, 0, 0])).toBeLessThan(1e-8);
  await page.getByRole('tab', { name: '写实场景' }).click();
  await expect.poll(async () => (await state(page)).ready).toBe(true);
  let view = await state(page);
  expect(distance(view.position, [3, 1, 4])).toBeLessThan(1e-8);
  expect(sameQuaternion(view.quaternion, [0, Math.SQRT1_2, 0, Math.SQRT1_2])).toBeCloseTo(1, 8);
  const originalProjection = view.projection;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => JSON.stringify((await state(page)).projection)).not.toBe(JSON.stringify(originalProjection));
  expect(distance((await state(page)).position, [3, 1, 4])).toBeLessThan(1e-8);
  const canvasBox = await page.locator('canvas').boundingBox();
  view = await state(page);
  expect(view.projection[0] / view.projection[5]).toBeCloseTo(700 / 563.2 * canvasBox.height / canvasBox.width, 5);
  await page.evaluate(async () => {
    await Promise.all([__testApp.switchScene('original'), __testApp.switchScene('realistic'), __testApp.switchScene('original')]);
  });
  expect(distance((await state(page)).position, [0, 0, 0])).toBeLessThan(1e-8);
  await expect(page.getByRole('tab', { name: '古风场景' })).toHaveAttribute('aria-selected', 'true');
});

test('OrbitControls preserves backend pitch and roll across frames and reset', async ({ page }) => {
  await loadBranches(page);
  const quaternion = new Quaternion().setFromEuler(new Euler(0.3, 0.7, -0.4));
  const matrix = new Matrix4().compose(new Vector3(3, -4, 7), quaternion, new Vector3(1, 1, 1));
  const rows = Array.from({ length: 4 }, (_, row) => Array.from({ length: 4 }, (_, col) => matrix.elements[col * 4 + row]));
  await page.evaluate(async (rows) => {
    __testApp.branches.realistic.metadata.camera.generation_input_c2w_exported = rows;
    await __testApp.switchScene('realistic');
  }, rows);
  await page.waitForTimeout(100);
  let view = await state(page);
  expect(distance(view.position, [3, -4, 7])).toBeLessThan(1e-8);
  expect(sameQuaternion(view.quaternion, quaternion.toArray())).toBeCloseTo(1, 8);
  await dragCanvas(page);
  await page.locator('#reset-camera').click();
  await page.waitForTimeout(100);
  view = await state(page);
  expect(distance(view.position, [3, -4, 7])).toBeLessThan(1e-8);
  expect(sameQuaternion(view.quaternion, quaternion.toArray())).toBeCloseTo(1, 8);
});

test('lateral playback translates without rotation, stops for manual takeover, reset, switch and disposal', async ({ page }) => {
  await loadBranches(page);
  await page.locator('#lateral-demo').click();
  const initial = await state(page);
  expect(initial.playing).toBe(true);
  expect(initial.amplitude / (2 * initial.depth / initial.projection[0])).toBeCloseTo(0.025, 10);
  await expect(page.locator('#demo-status')).toContainText('播放中');
  await expect.poll(async () => distance((await state(page)).position, initial.initialPosition)).toBeGreaterThan(0.001);
  const moving = await state(page);
  expect(moving.position[1]).toBeCloseTo(initial.position[1], 9);
  expect(moving.position[2]).toBeCloseTo(initial.position[2], 9);
  expect(sameQuaternion(moving.quaternion, initial.quaternion)).toBeCloseTo(1, 10);
  expect(distance(difference(moving.position, initial.position), difference(moving.target, initial.target))).toBeLessThan(1e-8);
  await page.locator('#lateral-demo').click();
  const stopped = await state(page);
  await page.waitForTimeout(150);
  expect(distance((await state(page)).position, stopped.position)).toBeLessThan(1e-9);
  await page.locator('#lateral-demo').click();
  await dragCanvas(page);
  expect((await state(page)).playing).toBe(false);
  await page.locator('#lateral-demo').click();
  await page.locator('#reset-camera').click();
  expect((await state(page)).playing).toBe(false);
  expect(distance((await state(page)).position, [0, 0, 0])).toBeLessThan(1e-8);
  await page.locator('#lateral-demo').click();
  await page.getByRole('tab', { name: '写实场景' }).click();
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  expect((await state(page)).playing).toBe(false);
  expect(distance((await state(page)).position, [3, 1, 4])).toBeLessThan(1e-8);
  await page.evaluate(() => __testApp.viewer.disposeScene());
  expect((await state(page)).playing).toBe(false);
  expect((await state(page)).ready).toBe(false);
});

test('metadata unavailable falls back, empty/loading disables demo, stale loads cannot replace last choice', async ({ page }) => {
  await expect(page.locator('#lateral-demo')).toBeDisabled();
  await page.route('**/api/assets/fixture-original/metadata.json', (route) => route.fulfill({ status: 404, body: 'expired' }));
  await loadBranches(page);
  await expect(page.locator('#camera-notice')).toContainText('回退');
  expect((await state(page)).position.every(Number.isFinite)).toBe(true);
  await page.evaluate(async () => {
    const { viewer } = __testApp;
    const old = __testApp.branches.original.scene;
    let release;
    const pending = viewer.loadScene({ arrayBuffer: () => new Promise((resolve) => { release = resolve; }) }, null);
    const newest = __testApp.switchScene('realistic');
    release(await old.arrayBuffer());
    await Promise.all([pending, newest]);
  });
  expect(distance((await state(page)).position, [3, 1, 4])).toBeLessThan(1e-8);
  await page.evaluate(async () => { __testApp.branches.original = {}; await __testApp.switchScene('original'); });
  await expect(page.locator('#lateral-demo')).toBeDisabled();
  expect((await state(page)).ready).toBe(false);
});

test('page lifecycle releases canvas and animation, and restores the selected branch from browser cache', async ({ page }) => {
  await loadBranches(page);
  await page.locator('#lateral-demo').click();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.locator('#lateral-demo')).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect(page.locator('#lateral-demo')).toBeEnabled();
  await expect(page.locator('canvas')).toHaveCount(1);
  expect((await state(page)).playing).toBe(false);
  expect(distance((await state(page)).position, [0, 0, 0])).toBeLessThan(1e-8);
});

test('GET-downloaded original and realistic SPZ load with their metadata (optional local assets)', async ({ page }, testInfo) => {
  test.setTimeout(180000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const local = new URL('../../.local-test-assets/', import.meta.url);
  try { await access(new URL('original.spz', local)); await access(new URL('realistic.spz', local)); }
  catch { test.skip(true, 'Existing remote assets not downloaded; no regeneration permitted'); }
  await page.route('**/api/assets/local-*/*', async (route) => {
    expect(route.request().method()).toBe('GET');
    const path = new URL(route.request().url()).pathname;
    const branch = path.includes('local-realistic') ? 'realistic' : 'original';
    const json = path.endsWith('.json');
    await route.fulfill({ body: await readFile(new URL(branch + (json ? '.json' : '.spz'), local)), contentType: json ? 'application/json' : 'application/octet-stream' });
  });
  for (const name of ['original', 'realistic']) {
    await page.evaluate(async (name) => {
      const { downloadSceneAssets } = await import('/src/api.js');
      const job = `local-${name}`;
      Object.assign(__testApp.branches[name], await downloadSceneAssets(job, { spz: `/api/assets/${job}/scene.spz`, metadata: `/api/assets/${job}/metadata.json` }));
      await __testApp.switchScene(name);
    }, name);
    expect((await state(page)).warning).toBe('');
    await expect(page.locator('#lateral-demo')).toBeEnabled();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: testInfo.outputPath(`${name}-initial.png`) });
    await dragCanvas(page, { button: 'right' });
    await page.locator('#reset-camera').click();
    await page.locator('#lateral-demo').click();
    await expect(page.locator('#demo-status')).toContainText('播放中');
    await testInfo.attach(`${name}-camera.json`, { body: Buffer.from(JSON.stringify(await state(page), null, 2)), contentType: 'application/json' });
    await page.locator('#lateral-demo').click();
  }
  expect(errors).toEqual([]);
});
