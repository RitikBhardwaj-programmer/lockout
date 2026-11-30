import { defineConfig } from 'vitest/config';

// The port is fixed on purpose: OPFS storage belongs to the origin, so a port
// change would show an empty database. Port 8765 is taken on the dev machine.
const PORT = 5183;

export default defineConfig({
  // Relative asset URLs, so the build also works under a sub-path (GitHub Pages).
  base: './',
  server: { port: PORT, strictPort: true },
  preview: { port: PORT, strictPort: true },
  worker: { format: 'es' },
  // Vite's dependency pre-bundling would move relate.js away from its .wasm file.
  optimizeDeps: { exclude: ['@relate/relate-wasm'] },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: true,
  },
});
