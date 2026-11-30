import { defineConfig } from 'vitest/config';

// The port is fixed on purpose: OPFS storage belongs to the origin, so a port
// change would show an empty database. Port 8765 is taken on the dev machine.
const PORT = 5183;

// Timing tests measure the WASM engine. Run in parallel with other files, CPU
// contention made them fail on slower laptops. So each one runs alone, after
// the other tests.
const TIMING = ['g2-timing', 'stage2-timing', 'stage3-timing', 'import-timing'];

export default defineConfig({
  // Relative asset URLs, so the build also works under a sub-path (GitHub Pages).
  base: './',
  server: { port: PORT, strictPort: true },
  preview: { port: PORT, strictPort: true },
  worker: { format: 'es' },
  // Vite's dependency pre-bundling would move relate.js away from its .wasm file.
  optimizeDeps: { exclude: ['@relate/relate-wasm'] },
  test: {
    environment: 'node',
    passWithNoTests: true,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['test/**/*.test.ts'], exclude: ['test/**/*-timing.test.ts'] },
      },
      ...TIMING.map((file, i) => ({
        extends: true,
        test: { name: file, include: [`test/${file}.test.ts`], sequence: { groupOrder: i + 1 } },
      })),
    ],
  },
});
