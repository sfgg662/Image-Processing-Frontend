import { mkdir, writeFile } from 'node:fs/promises';
import { validateAssetPath } from '../src/api.js';

// Read-only local integration utility. It never sends a POST or reads credentials.
const args = process.argv.slice(2);
const inputs = new Map();
for (let i = 0; i < args.length; i += 2) inputs.set(args[i], args[i + 1]);
if (!['--original', '--realistic'].every((key) => /^[a-f0-9]{32}$/.test(inputs.get(key) || ''))) {
  console.error('用法：node scripts/fetch-viewer-assets.mjs --original <原画任务ID> --realistic <写实任务ID>');
  process.exit(1);
}
const origin = 'http://127.0.0.1:5173';
await mkdir(new URL('../.local-test-assets/', import.meta.url), { recursive: true });
try {
  for (const name of ['original', 'realistic']) {
    const job = inputs.get(`--${name}`);
    const response = await fetch(`${origin}/api/jobs/${job}`, { signal: AbortSignal.timeout(30000), redirect: 'error' });
    if (!response.ok) throw new Error(`${name} 任务 GET 返回 ${response.status}`);
    const result = await response.json();
    if (result.status !== 'completed' || result.expired || !result.assets?.spz || !result.assets?.metadata) {
      throw new Error(`${name} 的任务或资产不可用；未重新生成`);
    }
    for (const [key, extension] of [['metadata', 'json'], ['spz', 'spz']]) {
      const path = validateAssetPath(job, result.assets[key]);
      const asset = await fetch(origin + path, { signal: AbortSignal.timeout(120000), redirect: 'error' });
      if (!asset.ok) throw new Error(`${name} ${key} GET 返回 ${asset.status}`);
      const bytes = new Uint8Array(await asset.arrayBuffer());
      await writeFile(new URL(`../.local-test-assets/${name}.${extension}`, import.meta.url), bytes);
      console.log(`${name} ${key}: ${bytes.length} bytes`);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
