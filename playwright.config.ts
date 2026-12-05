import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 145_000,
  expect: { timeout: 12_000 },
  use: { baseURL: "http://127.0.0.1:5173", channel: "chrome", viewport: { width: 1440, height: 900 } },
  webServer: {
    command: "npm run dev",
    url: "http://127.0.0.1:5173/api/bootstrap",
    env: { ORBIT_TEST: "1" },
    timeout: 30_000,
    reuseExistingServer: false,
  },
});
