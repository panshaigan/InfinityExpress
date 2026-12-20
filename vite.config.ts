import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import { devCatalog } from './devCatalog.ts'
import react from '@vitejs/plugin-react'

const host = process.env.TAURI_DEV_HOST
const disableNodeWebStorage = ['--no-webstorage', '--no-experimental-webstorage']
  .find((flag) => process.allowedNodeEnvironmentFlags.has(flag))
const pkg = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string }

export default defineConfig(({ mode }) => ({
  base: mode === 'demo' ? '/InfinityExpress/' : '/',
  plugins: [react(), mode === 'development' && devCatalog()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  // Prevent Vite from clearing the terminal so Rust errors stay visible.
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target:
      process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    // Vite 8 + Rolldown: use default/oxc minify (do not require standalone esbuild).
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
  test: {
    environment: 'jsdom',
    // Node's native storage globals prevent Vitest from installing jsdom's storage.
    execArgv: disableNodeWebStorage ? [disableNodeWebStorage] : [],
    globals: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/data/**', 'src/main.tsx', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'html', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage/frontend',
      thresholds: {
        lines: 37, statements: 36, functions: 33, branches: 33,
        'src/lib/**': { lines: 75, statements: 71, functions: 77, branches: 65 },
      },
    },
  },
}))
