import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, startServer, stopServer } from "./server";

test("AC01,02,04,11,12：閱讀位置、選取工具、詞庫、三模式與可調欄位", async ({ page }) => {
  const data = mkdtempSync(path.join(tmpdir(), "paperread-spec-reading-"));
  const port = Number(process.env.E2E_PORT ?? 8765) + 3;
  let server = await startServer(data, port);
  try {
    await page.goto(server.url);
    const importPdf = async (name: string) => {
      await page.getByTestId("import-new").setInputFiles(path.join(ROOT, "fixtures", name));
      await expect(page.getByTestId("status")).toHaveText("解析完成");
    };
    await importPdf("multi_page.pdf");
    const pageNumber = page.getByRole("spinbutton", { name: "頁碼" });
    await expect(page.getByTestId("page-total")).toHaveText("/ 3");
    await page.getByRole("button", { name: "搜尋本篇", exact: true }).click();
    await page.getByLabel("章節或段落關鍵字").fill("Synthetic reading test-page 2");
    await page.getByRole("button", { name: "搜尋", exact: true }).click();
    await page.getByRole("button", { name: "第 2 頁", exact: true }).click();
    await expect(pageNumber).toHaveValue("2");
    await page.getByRole("button", { name: "關閉搜尋" }).click();
    await expect.poll(() => page.locator(".reader-scroll").evaluate((e) => e.scrollTop)).toBeGreaterThan(500);
    await page.getByRole("button", { name: "放大" }).click();
    await expect(page.getByTestId("zoom")).toHaveText("130%");
    await expect.poll(async () => {
      const states = await (await page.request.get(`${server.url}/api/reading-states`)).json();
      return [states[0]?.page_index, states[0]?.zoom];
    }).toEqual([1, 1.3]);
    const divider = page.getByRole("separator", { name: "調整書庫寬度" });
    const width = Number(await divider.getAttribute("aria-valuenow"));
    await divider.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(divider).toHaveAttribute("aria-valuenow", String(width - 16));
    await importPdf("no_text_layer.pdf");
    await expect(page.getByText(/沒有可選取的文字層/)).toBeVisible();
    await page.getByRole("button", { name: "multi_page.pdf", exact: true }).click();
    await expect(pageNumber).toHaveValue("2");
    await expect(page.getByTestId("zoom")).toHaveText("130%");

    await stopServer(server);
    server = await startServer(data, port);
    await page.reload();
    await expect(pageNumber).toHaveValue("2");
    await expect(page.getByTestId("zoom")).toHaveText("130%");
    await expect(divider).toHaveAttribute("aria-valuenow", String(width - 16));
    await expect.poll(async () => {
      const reader = await page.locator(".reader-scroll").boundingBox();
      const restored = await page.locator('[data-page-index="1"]').boundingBox();
      return reader && restored ? Math.abs(restored.y - reader.y - 16) : Infinity;
    }).toBeLessThan(2);

    await page.getByRole("button", { name: "選字", exact: true }).click();
    const word = page.locator('[data-page-index="1"] .textLayer').getByText("momentum encoder", { exact: true }).first();
    await word.scrollIntoViewIfNeeded();
    const wordBox = (await word.boundingBox())!;
    await page.mouse.dblclick(wordBox.x + 16, wordBox.y + wordBox.height / 2);
    await expect(page.getByTestId("btn-lookup")).toBeEnabled();
    await page.getByTestId("btn-lookup").click();
    await expect(page.getByTestId("llm-result")).toContainText("動量");
    expect(await (await page.request.get(`${server.url}/api/vocabulary`)).json()).toEqual([]);
    await page.getByRole("button", { name: "儲存詞條" }).click();
    await expect(page.getByRole("button", { name: "已儲存詞條" })).toBeVisible();
    await page.getByRole("button", { name: "關閉", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("btn-lookup")).toHaveCount(0);

    const start = page.locator('[data-page-index="1"] .textLayer').getByText("An exponential moving average updates", { exact: true });
    const end = page.locator('[data-page-index="1"] .textLayer').getByText("the teacher parameters.", { exact: true });
    await start.scrollIntoViewIfNeeded();
    const a = (await start.boundingBox())!, b = (await end.boundingBox())!;
    await page.mouse.move(a.x + 1, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 1, b.y + b.height / 2, { steps: 12 });
    await page.mouse.up();
    await page.route("**/api/translate", (route) => route.fulfill({
      status: 502, json: { detail: "測試：模型連線中斷，請重試。" },
    }), { times: 1 });
    await page.getByTestId("btn-translate").click();
    await expect(page.getByRole("alert")).toContainText("模型連線中斷");
    await page.getByRole("button", { name: "重試", exact: true }).click();
    await expect(page.getByTestId("sent-text")).toContainText("the teacher parameters");
    await expect(page.getByTestId("llm-result")).toContainText("替身譯文");
    await page.getByLabel("翻譯模式").selectOption("idiomatic");
    await expect(page.getByTestId("llm-result")).toContainText("意譯替身");
    await page.getByLabel("翻譯模式").selectOption("deep");
    await expect(page.getByRole("heading", { name: "理解補充" })).toBeVisible();
    await expect(page.getByTestId("llm-result")).not.toContainText("替身補充");
    await expect(start).toBeVisible();
    if (process.env.E2E_SHOTS) {
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.E2E_SHOTS, "AC02-deep-translation.png") });
    }

    await page.getByRole("button", { name: "關閉", exact: true }).click();
    const second = page.locator('[data-page-index="1"] .textLayer').getByText("momentum encoder", { exact: true }).last();
    await second.scrollIntoViewIfNeeded();
    const repeat = (await second.boundingBox())!;
    await page.mouse.move(repeat.x + 1, repeat.y + repeat.height / 2);
    await page.mouse.down();
    await page.mouse.move(repeat.x + repeat.width - 1, repeat.y + repeat.height / 2, { steps: 12 });
    await page.mouse.up();
    await page.getByTestId("btn-new-card").click();
    await page.getByTestId("card-title").fill("Second occurrence");
    await page.getByTestId("card-submit").click();
    await expect(page.locator(".card-title")).toHaveText("Second occurrence");
    const cid = await page.locator(".card-panel").getAttribute("data-card-id");
    const card = await (await page.request.get(`${server.url}/api/cards/${cid}`)).json();
    const anchor = card.sources[0].anchor_id;
    expect(card.sources[0].page_index).toBe(1);

    await page.setViewportSize({ width: 750, height: 850 });
    await expect(page.getByRole("main")).toBeVisible();
    expect((await page.getByRole("main").boundingBox())!.width).toBeGreaterThanOrEqual(320);
    const marker = (await page.locator(`[data-mark="${anchor}"]`).first().boundingBox())!;
    const hit = (await second.boundingBox())!;
    const miss = (await word.boundingBox())!;
    expect(hit.x + hit.width / 2).toBeGreaterThan(marker.x);
    expect(hit.x + hit.width / 2).toBeLessThan(marker.x + marker.width);
    expect(miss.x + miss.width / 2).toBeLessThan(marker.x);
  } finally {
    await stopServer(server);
  }
});
