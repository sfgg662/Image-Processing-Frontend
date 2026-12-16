import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createServer } from 'vite';

test('trusted Vite proxy preserves multiview multipart and new path and injects only the Node fixture key', async () => {
  // Isolated loopback backend: this test cannot contact the configured GPU service.
  const key = 'multiview-local-fixture-only';
  const seen = [];
  const backend = http.createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers['content-type'] } }).formData();
      seen.push({ path: request.url, method: request.method, key: request.headers['x-api-key'], names: [...form.keys()], files: form.getAll('images').map((value) => value.name) });
      response.writeHead(202, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ job_id: 'a'.repeat(32), status: 'queued' }));
    } catch { response.writeHead(500).end(); }
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  // Vite 5 treats port=0 as its default; reserve a genuine ephemeral port instead.
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const frontendPort = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const oldBase = process.env.FLASHWORLD_API_BASE;
  const oldKey = process.env.FLASHWORLD_API_KEY;
  let vite;
  try {
    process.env.FLASHWORLD_API_BASE = `http://127.0.0.1:${backend.address().port}`;
    process.env.FLASHWORLD_API_KEY = key;
    vite = await createServer({ configFile: new URL('../vite.config.js', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'),
      mode: 'test', logLevel: 'silent', server: { host: '127.0.0.1', port: frontendPort, strictPort: true }, optimizeDeps: { noDiscovery: true, include: [] } });
    await vite.listen();
    const form = new FormData();
    form.append('images', new File(['first'], 'reference.png', { type: 'image/png' }));
    form.append('images', new File(['second'], 'side.jpg', { type: 'image/jpeg' }));
    const response = await fetch(`http://127.0.0.1:${vite.httpServer.address().port}/api/generate/multiview`, {
      method: 'POST', body: form, headers: { 'X-API-Key': 'untrusted-browser-fixture' }, signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 202);
    const body = await response.text();
    assert.ok(!body.includes(key));
    assert.deepEqual(seen, [{ path: '/api/generate/multiview', method: 'POST', key, names: ['images', 'images'], files: ['reference.png', 'side.jpg'] }]);
  } finally {
    await vite?.close();
    await new Promise((resolve) => backend.close(resolve));
    if (oldBase === undefined) delete process.env.FLASHWORLD_API_BASE; else process.env.FLASHWORLD_API_BASE = oldBase;
    if (oldKey === undefined) delete process.env.FLASHWORLD_API_KEY; else process.env.FLASHWORLD_API_KEY = oldKey;
  }
});
