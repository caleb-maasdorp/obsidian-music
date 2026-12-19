import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Obsidian Music PWA - Vite configuration
// - Dev server on http://localhost:3000, proxies /api to the Express server on :4000
// - Tailwind v3 + Autoprefixer are configured in postcss.config.cjs
// - The service worker (public/sw.js) and manifest are intentionally hand-written and
//   framework-free so they work identically on iOS 15.8 Safari and desktop Chromium.
// - allowedHosts: true enables Cloudflare quick tunnels (.trycloudflare.com) without
//   "Blocked request" errors. When VITE_API_BASE_URL is not set, API calls use relative
//   /api/... paths (Vite proxy forwards to http://localhost:4000).
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 3000,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: ['es2020', 'safari15'],
    sourcemap: false,
  },
});
