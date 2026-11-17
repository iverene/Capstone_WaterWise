import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

const local = (path) => fileURLToPath(new URL(path, import.meta.url))

// Separate from vite.config.js so the PWA plugin and dev proxy never load in tests.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // main.jsx imports this virtual module; tests never register a service worker.
      'virtual:pwa-register': local('./src/test/stubs/pwaRegister.js'),
      // Under Node's "node" export condition react-router-dom resolves to its
      // CJS build (which requires react-router's CJS build) while App imports
      // react-router's ESM build: two Router contexts, tests only. Vite's
      // browser build resolves both to ESM. Pin both to ESM here.
      'react-router-dom': local('./node_modules/react-router-dom/dist/index.mjs'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.js'],
    include: ['src/**/*.test.{js,jsx}'],
    env: { TZ: 'Asia/Manila' },
    css: false,
    // ...and process both through Vite so react-router-dom's
    // `export * from "react-router"` reuses the same module instance.
    server: { deps: { inline: ['react-router', 'react-router-dom'] } },
    restoreMocks: true,
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,jsx}'],
      exclude: ['src/test/**', 'src/**/*.test.{js,jsx}', 'src/main.jsx', 'src/sw.js', 'src/services/apiCache.backup.js'],
      reporter: ['text-summary', 'html', 'lcov'],
    },
  },
})
