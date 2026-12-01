import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'module';

const APP_VERSION = createRequire(import.meta.url)('./package.json').version;

// In dev the /api/* routes are served by the real server.js (run it alongside
// Vite: `npm run dev` does both), so dev and prod share one implementation.
const API_TARGET = process.env.API_PROXY_TARGET || 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        // Long-running local LLM / transcription requests: never time out in the proxy.
        timeout: 0,
        proxyTimeout: 0,
      },
    },
  },
  // Embed the package.json version into the bundle as a global. Read in
  // src/lib/constants.js as `__APP_VERSION__`.
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
});
