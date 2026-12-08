import { expect, test, type Locator } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, startServer, stopServer } from "./server";

/**
 * 內文數字引用（如 [12]）點擊後跳到文末對應的參考文獻條目。
 * fixtures/citations.pdf：第 1 頁內文引用 [1] 與 [2, 3]，第 2 頁為 References 清單。
 */
test("R5 內文引用點擊後跳到文末對應的參考文獻並高亮", async ({ page }) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperread-citations-"));
  const server = await startServer(dir, Number(process.env.E2E_PORT ?? 8765) + 9);
  try {
    await page.goto(server.url);
    await page.getByTestId("import-new").setInputFiles(path.join(ROOT, "fixtures", "citations.pdf"));
    await expect(page.getByTestId("status")).toHaveText("解析完成");

    const citations = page.locator('[data-mark^="citation:"]');
    await expect(citations).toHaveCount(3); // "[1]"、"[2, 3]" 共三個可點擊數字
    // 引用標籤不佔用邊界按鈕，只是文字上的細底線，不應額外出現按鈕。
    await expect(page.locator('[data-mark-btn^="citation:"]')).toHaveCount(0);

    const target = page.locator('[data-mark="citation-target"]');
    const rowY = async (locator: Locator) => (await locator.boundingBox())!.y;

    const first = citations.nth(0); // "[1]" 裡的 "1"
    const box1 = (await first.boundingBox())!;
    const cx1 = box1.x + box1.width / 2, cy1 = box1.y + box1.height / 2;
    await page.mouse.move(cx1, cy1);
    await expect.poll(() => page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)!).cursor,
      [cx1, cy1])).toBe("pointer");

    await page.mouse.click(cx1, cy1);
    await expect(target).toBeInViewport();
    const aliceY = await rowY(page.getByText("Alice Smith"));
    await expect.poll(async () => Math.abs((await rowY(target)) - aliceY)).toBeLessThan(3);

    // 第二組 "[2, 3]" 裡的 "3"：各自獨立對應到自己的條目，不會都跳去同一條。
    const third = citations.nth(2);
    await third.scrollIntoViewIfNeeded();
    const box3 = (await third.boundingBox())!;
    await page.mouse.click(box3.x + box3.width / 2, box3.y + box3.height / 2);
    await expect(target).toBeInViewport();
    const carolY = await rowY(page.getByText("Carol Lee"));
    await expect.poll(async () => Math.abs((await rowY(target)) - carolY)).toBeLessThan(3);
  } finally {
    await stopServer(server);
  }
});
