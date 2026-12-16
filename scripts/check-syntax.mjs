import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
for (const root of ['src', 'scripts', 'tests']) {
  for (const file of await readdir(root, { recursive: true })) {
    if (!/\.m?js$/.test(file)) continue;
    const result = spawnSync(process.execPath, ['--check', `${root}/${file}`], { encoding: 'utf8' });
    if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(1); }
  }
}
console.log('JavaScript syntax checks passed');
