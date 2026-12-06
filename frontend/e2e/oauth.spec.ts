import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer, stopServer } from "./server";

test("閱讀器可發起 ChatGPT OAuth 並自動更新登入狀態", async ({ page }) => {
  const data = mkdtempSync(path.join(tmpdir(), "paperread-oauth-ui-"));
  const server = await startServer(data, Number(process.env.E2E_PORT ?? 8765) + 2);
  try {
    let state = "signed_out";
    await page.route("**/api/health", (route) =>
      route.fulfill({ json: { provider: "codex", model: "gpt-6-luna" } }));
    await page.route("**/api/codex/status", (route) =>
      route.fulfill({ json: { state, catalogListed: state === "signed_in" ? true : null } }));
    await page.route("**/api/codex/login", async (route) => {
      expect(route.request().method()).toBe("POST");
      state = "signing_in";
      await route.fulfill({ json: { authUrl: "https://auth.openai.com/oauth/authorize?state=synthetic" } });
    });

    await page.goto(server.url);
    await expect(page.getByTestId("provider")).toContainText("gpt-6-luna");
    await page.getByRole("button", { name: "ChatGPT 登入與狀態" }).click();
    await expect(page.getByRole("button", { name: /未登入/ })).toBeVisible();
    await page.getByRole("button", { name: "使用 ChatGPT 登入" }).click();
    const link = page.getByRole("link", { name: "開啟 OpenAI 授權頁" });
    await expect(link).toHaveAttribute("href", "https://auth.openai.com/oauth/authorize?state=synthetic");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.getByRole("button", { name: /等待授權/ })).toBeVisible();
    state = "signed_in";
    await expect(page.getByRole("button", { name: /已登入/ })).toBeVisible();
    await expect(page.getByText(/模型目錄列有 GPT-6 Luna/)).toBeVisible();
    await expect(link).toHaveCount(0);
  } finally {
    await stopServer(server);
    rmSync(data, { recursive: true, force: true });
  }
});
