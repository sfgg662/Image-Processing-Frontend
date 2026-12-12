import { defineConfig, loadEnv } from 'vite';
import http from 'node:http';
import https from 'node:https';

// Configure a development-only same-origin proxy. Input is the Vite mode;
// output is the server configuration, with credentials kept in the Node process.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.FLASHWORLD_API_BASE || 'http://127.0.0.1:8000';
  const apiKey = env.FLASHWORLD_API_KEY;
  const agent = new (target.startsWith('https:') ? https.Agent : http.Agent)({ keepAlive: true, maxSockets: 8, maxFreeSockets: 2 });

  return {
    plugins: [{ name: 'close-api-agent', configureServer(server) { server.httpServer?.once('close', () => agent.destroy()); } }],
    server: {
      proxy: {
        '/api': {
          target,
          changeOrigin: true,
          agent,
          proxyTimeout: 660000,
          timeout: 660000,
          configure(proxy) {
            // Attach the server-side key to the outgoing request; never return it to the browser.
            proxy.on('proxyReq', (proxyRequest, request) => {
              proxyRequest.removeHeader('x-api-key');
              if (apiKey) proxyRequest.setHeader('X-API-Key', apiKey);
              if (request.url?.startsWith('/api/assets/')) proxyRequest.setHeader('Accept-Encoding', 'identity');
            });
          },
          headers: {
            'ngrok-skip-browser-warning': '1',
          },
        },
      },
    },
  };
});
