import { defineConfig } from '@playwright/test'

/**
 * E2E tests for the faijs demo app.
 *
 * Starts the vite dev server (port 8899, matching vite.config.ts) and runs
 * the browser tests in e2e/*.spec.ts.
 *
 * Notes:
 * - OCCT wasm (~22MB) downloads on first run, geometry ops are slow →
 *   generous timeouts, serial execution (workers: 1).
 * - `--no-open` overrides the `open: true` in vite.config.ts so the CI
 *   run does not pop a browser window.
 */
export default defineConfig({
  testDir: './e2e',
  // preview-cdn.spec.ts 只针对 build 产物（vite preview），由
  // playwright.preview.config.ts 单独运行，dev server 模式跳过
  testMatch: ['**/demo.spec.ts', '**/debug.spec.ts'],
  // 120s was the old ceiling; occt-wasm 5.24.1 plus SwiftShader software WebGL
  // makes the heavy flows (project run + two canvas screenshots, or a BREP
  // export) routinely exceed it, so the whole test (not just one wait) timed
  // out mid-download/mid-screenshot. 240s is the new floor; the heaviest cases
  // raise it further with test.setTimeout().
  timeout: 240_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  // Headless Chromium occasionally crashes under WebGL + OCCT wasm memory
  // pressure ("session closed"). Retry once to keep CI robust.
  retries: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:8899',
    headless: true,
    viewport: { width: 1400, height: 900 },
    // Linux CI runners have a small /dev/shm, which crashes the renderer
    // process; point Chromium at /tmp instead. WebGL still works via
    // SwiftShader software rendering.
    launchOptions: {
      args: [
        '--disable-dev-shm-usage',
        // CI has no GPU: enable software WebGL (SwiftShader). Newer Chromium
        // builds block SwiftShader unless --enable-unsafe-swiftshader is set,
        // and the demo creates two WebGL contexts on page load — without this
        // the renderer process crashes with "session closed".
        '--enable-unsafe-swiftshader',
        '--use-angle=swiftshader',
      ],
    },
  },
  webServer: {
    command: 'npx vite --port 8899 --strictPort --no-open',
    url: 'http://localhost:8899',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
})
