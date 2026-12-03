import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'esnext',
  },
  worker: {
    format: 'es',
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8417',
      '/ws': {
        target: 'ws://127.0.0.1:8417',
        ws: true,
      },
    },
  },
  preview: {
    proxy: {},
  },
});
