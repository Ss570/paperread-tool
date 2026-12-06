import { expect, test } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, startServer, stopServer } from "./server";

test("匯入及切換論文會隔離卡片、圖譜與討論，切回時恢復各自的分頁", async ({ page }) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperread-paper-workspaces-"));
  const server = await startServer(dir, Number(process.env.E2E_PORT ?? 8765) + 8);
  try {
    const legacy = await page.request.post(server.url + "/api/cards", { data: { title: "未歸屬筆記" } });
    expect(legacy.ok()).toBeTruthy();
    await page.goto(server.url);
    const pdf = (file: string) => path.join(ROOT, "fixtures", file);
    const workspace = page.getByTestId("workspace-paper");
    const tabs = page.getByLabel("知識分頁");
    const cardLink = (title: string) => page.locator(`[data-card-link="${title}"]`);
    const graphButton = page.getByRole("button", { name: "知識圖譜", exact: true });
    const paperButton = page.getByRole("button", { name: "論文", exact: true });
    const graph = page.getByTestId("knowledge-graph");
    const createAndDiscuss = async (title: string, question: string) => {
      await page.getByRole("button", { name: "新增知識分頁" }).click();
      await page.getByLabel("新卡片名稱").fill(title);
      await page.getByRole("button", { name: "建立", exact: true }).click();
      await expect(page.locator(".card-title")).toHaveText(title);
      await page.getByRole("button", { name: "討論", exact: true }).click();
      await page.getByTestId("chat-input").fill(question);
      await page.getByTestId("chat-send").click();
      await expect(page.locator(".msg-assistant[data-msg-id]")).toHaveCount(1);
      return (await page.getByTestId("discussion-thread-id").textContent())!;
    };

    await page.getByTestId("import-new").setInputFiles(pdf("dino_v1.pdf"));
    await expect(page.getByTestId("status")).toHaveText("解析完成");
    await expect(workspace).toHaveText("dino_v1");
    await expect(cardLink("未歸屬筆記")).toHaveCount(0);
    const a = await createAndDiscuss("第一篇卡", "第一篇的問答");

    await page.getByTestId("import-new").setInputFiles(pdf("byol.pdf"));
    await expect(workspace).toHaveText("byol");
    await expect(cardLink("第一篇卡")).toHaveCount(0);
    await expect(tabs.getByRole("button", { name: "第一篇卡", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("discussion-thread-id")).toHaveCount(0);
    await graphButton.click();
    await expect(page.getByText("沒有符合的卡片。")).toBeVisible();
    const b = await createAndDiscuss("第二篇卡", "第二篇的問答");
    expect(a).not.toBe(b);
    await graphButton.click();
    await expect(graph.locator(".react-flow__node")).toHaveText(["第二篇卡"]);

    await paperButton.click();
    await page.locator('[data-paper-title="dino_v1"]').click();
    await expect(workspace).toHaveText("dino_v1");
    await expect(page.getByTestId("discussion-thread-id")).toHaveText(a);
    await expect(page.locator(".msg-user")).toHaveText(/第一篇的問答/);
    await expect(cardLink("第二篇卡")).toHaveCount(0);
    await page.getByTestId("import-new").setInputFiles(pdf("dino_v2.pdf"));
    await expect(workspace).toHaveText("dino_v2");
    await expect(page.getByTestId("discussion-thread-id")).toHaveCount(0);
    await page.locator('[data-paper-title="dino_v1"]').click();
    await expect(page.getByTestId("discussion-thread-id")).toHaveText(a);
    await graphButton.click();
    await expect(graph.locator(".react-flow__node")).toHaveText(["第一篇卡"]);

    await paperButton.click();
    await page.locator('[data-paper-title="byol"]').click();
    await expect(graph.locator(".react-flow__node")).toHaveText(["第二篇卡"]);
    await graph.getByText("第二篇卡", { exact: true }).click();
    await expect(page.getByTestId("discussion-thread-id")).toHaveText(b);
    await expect(page.locator(".msg-user")).toHaveText(/第二篇的問答/);
    await page.reload();
    await expect(workspace).toHaveText("byol");
    await expect(page.getByTestId("discussion-thread-id")).toHaveText(b);
    await page.getByRole("button", { name: "刪除論文 byol", exact: true }).click();
    const deletion = page.getByRole("dialog", { name: "刪除「byol」？" });
    await deletion.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByTestId("discussion-thread-id")).toHaveText(b);
    await page.getByRole("button", { name: "刪除論文 byol", exact: true }).click();
    await deletion.getByRole("button", { name: "確認刪除" }).click();
    await expect(page.locator('[data-paper-title="byol"]')).toHaveCount(0);
    await expect(cardLink("未歸屬筆記")).toBeVisible();
    await page.locator('[data-paper-title="dino_v1"]').click();
    await expect(cardLink("第一篇卡")).toBeVisible();
    expect((await (await page.request.get(server.url + "/api/cards")).json())
      .map((card: { title: string }) => card.title)).not.toContain("第二篇卡");
    await page.getByRole("button", { name: "開啟未歸屬卡片" }).click();
    await expect(cardLink("未歸屬筆記")).toBeVisible();
    await expect(cardLink("第二篇卡")).toHaveCount(0);
  } finally {
    await stopServer(server);
  }
});
