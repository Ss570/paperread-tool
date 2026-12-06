import { defineConfig } from "@playwright/test";

// 預設使用系統 Chromium（Omarchy: /usr/bin/chromium）；設 PW_CHROMIUM="" 改用 Playwright 自帶瀏覽器
//（需先 npx playwright install chromium）。後端由測試自行啟停（見 e2e/server.ts），以驗證重啟與還原。
const executablePath = process.env.PW_CHROMIUM ?? (process.platform === "linux" ? "/usr/bin/chromium" : "");

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    viewport: { width: 1500, height: 950 },
    launchOptions: executablePath ? { executablePath } : {},
    trace: "retain-on-failure",
    actionTimeout: 15_000,
  },
});
