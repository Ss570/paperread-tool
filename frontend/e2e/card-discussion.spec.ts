import { expect, test, type Locator } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer, stopServer } from "./server";

test("討論公式可排版和查看原文；確認後才刪除卡片及圖譜關聯", async ({ page }) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperread-card-discussion-"));
  const server = await startServer(dir, Number(process.env.E2E_PORT ?? 8765) + 6);
  try {
    const createCard = async (title: string) => {
      const response = await page.request.post(server.url + "/api/cards", { data: { title } });
      expect(response.ok()).toBeTruthy();
      return (await response.json()).id as string;
    };
    const kept = await createCard("保留卡片");
    const deleted = await createCard("公式測試卡");
    const edge = await page.request.post(server.url + "/api/cards/" + deleted + "/edges", {
      data: { target_id: kept, kind: "RELATED_TO" },
    });
    expect(edge.ok()).toBeTruthy();
    await page.goto(server.url);
    await page.locator('[data-card-link="保留卡片"]').click();
    await page.locator('[data-card-link="公式測試卡"]').click();
    await page.getByRole("button", { name: "討論", exact: true }).click();
    const formula = String.raw`行內 \(\alpha_i\)，區塊 \[\frac{x}{y}\]`;
    // The offline provider echoes this fixture as an assistant message and persists it.
    await page.getByTestId("chat-input").fill(formula);
    await page.getByTestId("chat-send").click();
    const reply = page.locator(".msg-assistant[data-msg-id]");
    await expect(reply.locator(".katex")).toHaveCount(2);
    await expect(reply.locator(".katex-display")).toBeVisible();
    await reply.getByRole("button", { name: "檢視回答原文" }).click();
    await expect(reply).toContainText(formula);
    await reply.getByRole("button", { name: "檢視排版" }).click();
    await page.reload();
    await expect(reply.locator(".katex-display")).toBeVisible();

    await page.getByRole("button", { name: "刪除卡片", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "刪除「公式測試卡」？" });
    await expect(dialog).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.colorScheme = "dark"; });
    await expect(dialog).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(dialog).toHaveCSS("color", "rgb(20, 20, 19)");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(reply.locator(".katex-display")).toBeVisible();
    await page.getByRole("button", { name: "刪除卡片", exact: true }).click();
    await dialog.getByRole("button", { name: "確認刪除" }).click();
    await expect(page.locator(".card-title")).toHaveText("保留卡片");
    await expect(page.locator('[data-card-link="公式測試卡"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "關閉 公式測試卡 分頁" })).toHaveCount(0);
    expect((await page.request.get(server.url + "/api/cards/" + deleted)).status()).toBe(404);
    await page.reload();
    await expect(page.locator(".card-title")).toHaveText("保留卡片");
    await page.getByRole("button", { name: "知識圖譜", exact: true }).click();
    const graph = page.getByTestId("knowledge-graph");
    await expect(graph.locator(".react-flow__node")).toHaveText(["保留卡片"]);
    await expect(graph.locator(".react-flow__edge")).toHaveCount(0);
  } finally {
    await stopServer(server);
  }
});

test("總結保留完整討論及可點擊的子卡連結，並發布摘要、開啟新討論串", async ({ page }) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperread-discussion-archive-"));
  const server = await startServer(dir, Number(process.env.E2E_PORT ?? 8765) + 7);
  try {
    const creation = await page.request.post(server.url + "/api/cards", { data: { title: "總結測試" } });
    expect(creation.ok()).toBeTruthy();
    const card = await creation.json();
    const originalId = card.discussions[0].id as string;
    await page.goto(server.url);
    await page.locator('[data-card-link="總結測試"]').click();
    const discussion = page.getByRole("button", { name: "討論", exact: true });
    const recap = page.getByRole("button", { name: "總結", exact: true });
    await discussion.click();
    const threadId = page.getByTestId("discussion-thread-id");
    await expect(threadId).toHaveText(originalId);
    for (const [index, question] of ["第一輪合成問題", "第二輪合成問題"].entries()) {
      await page.getByTestId("chat-input").fill(question);
      await page.getByTestId("chat-send").click();
      await expect(page.locator(".msg-assistant[data-msg-id]")).toHaveCount(index + 1);
      await expect(threadId).toHaveText(originalId);
    }
    await page.getByRole("button", { name: "重新命名", exact: true }).click();
    await page.getByLabel("卡片新名稱").fill("合成研究筆記");
    await page.getByRole("button", { name: "儲存名稱", exact: true }).click();
    await expect(page.locator(".card-title")).toHaveText("合成研究筆記");
    await expect(page.locator('[data-card-link="合成研究筆記"]')).toBeVisible();
    await expect(threadId).toHaveText(originalId);
    await expect(page.locator(".msg-assistant[data-msg-id]")).toHaveCount(2);
    const reply = page.locator(".msg-assistant[data-msg-id]").first();
    const replyId = await reply.getAttribute("data-msg-id");
    const message = await (await page.request.get(server.url + "/api/messages/" + replyId)).json();
    const quote = "第一輪合成問題";
    const start = message.content.indexOf(quote);
    expect(start).toBeGreaterThanOrEqual(0);
    const child = await page.request.post(server.url + "/api/cards/" + card.id + "/branch", {
      data: { message_id: replyId, start, end: start + quote.length, quote, title: "延伸研究卡" },
    });
    expect(child.ok()).toBeTruthy();
    await page.reload();
    const branchLink = (container: Locator) => container.getByRole("group", { name: "子卡片連結" })
      .first().getByRole("button", { name: "延伸研究卡", exact: true });
    await branchLink(reply).click();
    await expect(page.locator(".card-title")).toHaveText("延伸研究卡");
    await page.getByTestId("goto-origin").click();
    await expect(page.locator("mark.origin-quote")).toHaveText(quote);
    await recap.click();
    const archive = page.getByRole("button", { name: "總結並開始新討論" });
    const route = "**/api/discussions/*/archive";
    await page.route(route, (intercept) =>
      intercept.fulfill({ status: 502, json: { detail: "合成的模型錯誤" } }));
    await archive.click();
    await expect(page.getByRole("alert")).toHaveText("合成的模型錯誤");
    await expect(threadId).toHaveText(originalId);
    await discussion.click();
    await expect(page.locator(".msg-assistant[data-msg-id]")).toHaveCount(2);
    await page.unroute(route);

    await recap.click();
    await archive.click();
    const saved = page.getByTestId("discussion-archive");
    await expect(saved).toContainText("第一輪合成問題");
    await expect(saved).toContainText("第二輪合成問題");
    await expect(threadId).not.toHaveText(originalId);
    const newId = await threadId.textContent();
    expect(newId).toBeTruthy();
    await branchLink(saved).click();
    await expect(page.locator(".card-title")).toHaveText("延伸研究卡");
    await page.getByTestId("goto-origin").click();
    await expect(saved.locator(".msg[data-msg-id]")).toHaveCount(4);
    await expect(saved.locator("mark.origin-quote")).toHaveText(quote);
    await expect(branchLink(saved.locator(".msg-assistant").first())).toBeVisible();
    await saved.getByRole("button", { name: "查看該版摘要" }).click();
    await expect(page.getByTestId("summary")).toContainText("已發布 v1");
    await expect(branchLink(page.getByTestId("summary"))).toBeVisible();
    await discussion.click();
    await expect(page.getByText("尚無對話。")).toBeVisible();
    await expect(threadId).toHaveText(newId!);
    await page.reload();
    await expect(threadId).toHaveText(newId!);
    await page.getByRole("button", { name: "版本", exact: true }).click();
    await page.getByRole("button", { name: "看原訊息", exact: true }).click();
    await expect(saved.locator(".msg[data-msg-id]")).toHaveCount(4);
  } finally {
    await stopServer(server);
  }
});
