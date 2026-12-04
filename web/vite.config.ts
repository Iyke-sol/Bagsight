import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Vite configuration.
 * Security hardening:
 *  - `envPrefix` is locked to `LONGTAIL_PUBLIC_` so accidental `VITE_*` variables
 *    can never leak server secrets into the browser bundle.
 *  - `/api` is proxied to the Node backend in local development.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  envPrefix: 'LONGTAIL_PUBLIC_',
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.BACKEND_ORIGIN || 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.BACKEND_ORIGIN || 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    sourcemap: false,
    target: 'es2022',
  },
});
