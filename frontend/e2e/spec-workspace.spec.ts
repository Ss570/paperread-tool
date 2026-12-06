import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, startServer, stopServer } from "./server";

test("AC05,06,07,09,12,13：獨立分頁、取消草稿、摘要選句與循環圖譜", async ({ page }) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperread-spec-workspace-"));
  const port = Number(process.env.E2E_PORT ?? 8765) + 4;
  let server = await startServer(dir, port);
  const getCard = async (id: string) => (await page.request.get(`${server.url}/api/cards/${id}`)).json();
  try {
    await page.goto(server.url);
    await page.getByTestId("import-new").setInputFiles(path.join(ROOT, "fixtures", "multi_page.pdf"));
    await expect(page.getByTestId("status")).toHaveText("解析完成");
    await page.getByRole("spinbutton", { name: "頁碼" }).fill("2");
    await page.getByRole("button", { name: "跳頁" }).click();
    const reader = page.locator(".reader-scroll");
    await expect.poll(() => reader.evaluate((node) => node.scrollTop)).toBeGreaterThan(600);
    const before = await reader.evaluate((node) => node.scrollTop);

    const makeCard = async (title: string) => {
      await page.getByRole("button", { name: "新增知識分頁" }).click();
      await page.getByLabel("新卡片名稱").fill(title);
      await page.getByRole("button", { name: "建立", exact: true }).click();
      await expect(page.locator(".card-title")).toHaveText(title);
      return (await page.locator(".card-panel").getAttribute("data-card-id"))!;
    };
    const chat = async (question: string) => {
      await page.locator('[data-tab="discussion"]').click();
      await page.getByTestId("chat-input").fill(question);
      await page.getByTestId("chat-send").click();
      await expect(page.locator(".msg-assistant[data-msg-id]")).toHaveCount(1);
    };
    const first = await makeCard("EMA");
    await chat("EMA 的第一個問題");
    const second = await makeCard("Optimization");
    await chat("第二張卡片的問題");
    const tabs = page.locator(".knowledge-tabbar");
    await tabs.getByRole("button", { name: "EMA", exact: true }).click();
    await expect(page.locator(".msg-user")).toContainText("EMA 的第一個問題");
    expect(await reader.evaluate((node) => node.scrollTop)).toBe(before);

    // Hold this request before it reaches the backend, then cancel through the normal UI.
    let release: (() => void) | undefined;
    await page.route("**/api/discussions/*/stream", async (route) => {
      await new Promise<void>((resolve) => { release = resolve; });
      await route.abort().catch(() => undefined);
    });
    await page.getByTestId("chat-input").fill("這個未完成的問題");
    await page.getByTestId("chat-send").click();
    await expect.poll(() => typeof release).toBe("function");
    await page.getByRole("button", { name: "停止", exact: true }).click();
    release?.();
    await expect(page.getByRole("alert")).toContainText("已停止");
    await page.unroute("**/api/discussions/*/stream");
    await expect(page.getByTestId("chat-input")).toHaveValue("這個未完成的問題");
    await expect(page.locator(".msg-user[data-msg-id]")).toHaveCount(1);
    await page.getByTestId("chat-input").fill("重新送出 EMA");
    await page.getByTestId("chat-send").click();
    await expect(page.locator(".msg-user[data-msg-id]")).toHaveCount(2);

    await tabs.getByRole("button", { name: "關閉 Optimization 分頁" }).click();
    await page.locator('[data-card-link="Optimization"]').click();
    await expect(page.locator(".msg-user")).toContainText("第二張卡片的問題");
    expect(await reader.evaluate((node) => node.scrollTop)).toBe(before);
    await tabs.getByRole("button", { name: "EMA", exact: true }).click();
    await page.locator('[data-tab="summary"]').click();
    await page.getByTestId("make-draft").click();
    let draft = page.locator("[data-draft-id]");
    await draft.locator("textarea").fill("一個 **摘要選句**\n\n公式 $x^2$");
    await draft.getByTestId("publish").click();
    await expect(page.locator(".summary-body .katex")).toBeVisible();
    await page.getByTestId("make-draft").click();
    draft = page.locator("[data-draft-id]");
    await draft.locator("textarea").fill("請勿發布");
    await draft.getByRole("button", { name: "取消草稿" }).click();
    await expect(draft).toHaveCount(0);
    expect((await getCard(first)).latest_published.version_no).toBe(1);
    const quote = page.locator(".summary-body strong");
    const box = (await quote.boundingBox())!;
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator(".branch-bar")).toContainText("摘要選句");
    await page.getByRole("button", { name: "連結既有卡片", exact: true }).click();
    await page.getByLabel("目標卡片").selectOption(second);
    await page.getByLabel("關係類型").selectOption("APPLIED_IN");
    await page.getByRole("button", { name: "儲存關聯" }).click();
    await expect(page.locator(".card-title")).toHaveText("Optimization");
    await page.getByTestId("goto-origin").click();
    await expect(page.locator("mark.origin-quote")).toHaveText("摘要選句");
    await tabs.getByRole("button", { name: "Optimization", exact: true }).click();
    await page.locator('[data-tab="sources"]').click();
    await page.getByLabel("目標卡片").selectOption(first);
    await page.getByLabel("關係類型").selectOption("CONTRASTS_WITH");
    await page.getByRole("button", { name: "儲存關聯" }).click();
    await expect(page.locator(".relation")).toHaveCount(2);

    await stopServer(server);
    server = await startServer(dir, port);
    await page.reload();
    await expect.poll(() => reader.evaluate((node) => node.scrollTop)).toBe(before);
    await page.getByRole("button", { name: "知識圖譜", exact: true }).click();
    const graph = page.getByTestId("knowledge-graph");
    await expect(graph.locator(".react-flow__node")).toHaveCount(2);
    await expect(graph.locator(".react-flow__edge")).toHaveCount(2);
    if (process.env.E2E_SHOTS) {
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.E2E_SHOTS, "AC13-graph.png") });
    }
    await graph.getByText("EMA", { exact: true }).click();
    await expect(page.locator(".card-title")).toHaveText("EMA");
    expect((await getCard(first)).latest_published.version_no).toBe(1);

    await page.locator('[data-tab="summary"]').click();
    await page.getByTestId("make-draft").click();
    await page.locator("[data-draft-id] textarea").fill("更新過的內容");
    await page.locator("[data-draft-id]").getByTestId("publish").click();
    await expect(page.getByTestId("summary")).toContainText("已發布 v2");
    await page.locator('[data-tab="history"]').click();
    await page.locator('[data-rev="1"]').getByRole("button", { name: "回復為新版" }).click();
    await expect(page.getByTestId("summary")).toContainText("已發布 v3");
    await expect(page.getByTestId("summary")).toContainText("摘要選句");
    expect((await getCard(first)).revisions.filter((r: { status: string }) => r.status === "published")).toHaveLength(3);

    const branchQuote = async (quote: string) => {
      const reply = page.locator(".msg-assistant[data-msg-id] .msg-content").first();
      await expect(reply).toContainText(quote);
      await reply.scrollIntoViewIfNeeded();
      const endpoint = await reply.evaluate((element, text) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
          const offset = n.data.indexOf(text);
          if (offset < 0) continue;
          const box = (i: number) => {
            const r = document.createRange();
            r.setStart(n!, i);
            r.setEnd(n!, i + 1);
            return r.getBoundingClientRect().toJSON();
          };
          return [box(offset), box(offset + text.length - 1)];
        }
        throw new Error("找不到分支文字");
      }, quote);
      const [a, b] = endpoint;
      await page.mouse.move(a.left + a.width * 0.2, a.top + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.right - b.width * 0.2, b.top + b.height / 2, { steps: 12 });
      await page.mouse.up();
      await expect(page.locator(".branch-bar")).toContainText(quote);
      await page.getByTestId("branch").click();
      const title = page.getByLabel("子卡片名稱");
      const create = page.getByRole("button", { name: "確認建立子卡" });
      await expect(title).toHaveValue("");
      await title.fill("  ");
      await expect(create).toBeDisabled();
      await title.fill(`${quote} 筆記`);
      await create.click();
      await expect(page.locator(".card-title")).toHaveText(`${quote} 筆記`);
      return (await page.locator(".card-panel").getAttribute("data-card-id"))!;
    };
    await page.locator('[data-tab="discussion"]').click();
    const movingAverage = await branchQuote("Moving Average");
    await chat("Explain the Low-pass Filter relation to EMA.");
    const third = await branchQuote("cutoff frequency");
    const thirdCard = await getCard(third);
    expect(thirdCard.parents[0]).toMatchObject({ parent_card_id: movingAverage, origin_quote: "cutoff frequency" });
    expect((await getCard(movingAverage)).parents[0]).toMatchObject({ parent_card_id: first, origin_quote: "Moving Average" });
  } finally {
    await stopServer(server);
  }
});
