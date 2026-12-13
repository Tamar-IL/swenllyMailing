/**
 * apps/web/vite.config.ts
 *
 * `base: '/'` and a plain SPA build: the API serves `dist/` from the same origin
 * (apps/api/src/http/routes/webapp.ts), so there is one deployable, one origin and one cookie.
 * Founder question F5 makes every extra domain a place the product can fail to load, and a
 * same-origin dashboard also means the session cookie needs no cross-site relaxation and no CORS.
 *
 * The dev proxy points `/api` at the local API process, so `npm run dev` in this workspace gives
 * HMR against the real server rather than a mock — which matters here more than usual, because
 * half of what these screens render is the shape of a real tenant-scoped response.
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/',
  build: {
    outDir: 'dist',
    // Fingerprinted names, which is what lets the API serve /assets/* as immutable for a year.
    assetsDir: 'assets',
    sourcemap: false,
    // A private dashboard has no reason to inline assets as data: URIs, and inlining would
    // defeat the immutable caching above.
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: false },
      '/hooks': { target: 'http://localhost:3000', changeOrigin: false },
    },
  },
});
