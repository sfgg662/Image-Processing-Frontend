import { defineConfig, loadEnv } from 'vite';

// Configure a development-only same-origin proxy. Input is the Vite mode;
// output is the server configuration, with credentials kept in the Node process.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.FLASHWORLD_API_BASE || 'http://127.0.0.1:8000';
  const apiKey = env.FLASHWORLD_API_KEY;

  return {
    server: {
      proxy: {
        '/api': {
          target,
          changeOrigin: true,
          configure(proxy) {
            // Attach the server-side key to the outgoing request; never return it to the browser.
            proxy.on('proxyReq', (proxyRequest) => {
              proxyRequest.removeHeader('x-api-key');
              if (apiKey) proxyRequest.setHeader('X-API-Key', apiKey);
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
