import { expect, test as base, type Page } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, startServer, stopServer, type Server } from "./server";

const QUOTE = "An exponential moving average updates\nthe teacher parameters.";
const SECOND_PAGE = '[data-page-index="1"]';

const test = base.extend<{ readerServer: Server }>({
  readerServer: async ({ browserName }, use) => {
    const dir = mkdtempSync(path.join(tmpdir(), `paperread-reader-${browserName}-`));
    const server = await startServer(dir, Number(process.env.E2E_PORT ?? 8765) + 5);
    try { await use(server); } finally { await stopServer(server); }
  },
});

async function openPageTwo(page: Page, url: string) {
  await page.goto(url);
  await page.getByTestId("import-new").setInputFiles(path.join(ROOT, "fixtures", "multi_page.pdf"));
  await expect(page.getByTestId("status")).toHaveText("解析完成");
  const version = new URL(page.url()).searchParams.get("v")!;
  const pageNumber = page.getByRole("spinbutton", { name: "頁碼" });
  await pageNumber.fill("2");
  await page.getByRole("button", { name: "跳頁" }).click();
  const reader = page.locator(".reader-scroll");
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(600);
  return { version, pageNumber, reader, library: page.getByTestId("toggle-library"),
    workspace: page.getByTestId("toggle-workspace") };
}

async function addCard(page: Page, url: string, version: string, title: string, quote = QUOTE) {
  const pages = await (await page.request.get(`${url}/api/versions/${version}/text`)).json();
  const start = pages.find((p: { page_index: number }) => p.page_index === 1).text.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  const response = await page.request.post(`${url}/api/cards`, {
    data: { title, anchor: { version_id: version, page_index: 1, start, end: start + quote.length, quote } },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}

test("R1 兩欄獨立收展，保留寬度、分頁及閱讀位置", async ({ page, readerServer }) => {
  const { version, reader, library, workspace, pageNumber } = await openPageTwo(page, readerServer.url);
  await addCard(page, readerServer.url, version, "Kept card");
  await page.reload();
  await page.locator('[data-card-link="Kept card"]').click();
  await expect(page.locator(".card-title")).toHaveText("Kept card");
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(600);
  const top = await reader.evaluate((el) => { el.scrollTop += 105; return el.scrollTop; });
  await expect.poll(async () => {
    const result = await page.request.get(`${readerServer.url}/api/reading-states`);
    return (await result.json())[0]?.scroll_offset ?? 0;
  }).toBeGreaterThan(0.1);

  for (const label of ["調整書庫寬度", "調整知識工作區寬度"]) {
    const handle = page.getByRole("separator", { name: label });
    await handle.focus();
    await page.keyboard.press("ArrowLeft");
  }
  const width = async (selector: string) => (await page.locator(selector).boundingBox())!.width;
  const left = await width("#paper-library");
  const right = await width("#knowledge-workspace");
  const both = await width(".reader-scroll");
  await library.click();
  await expect(library).toHaveText("展開書庫");
  await expect(page.locator("#paper-library")).toBeHidden();
  const onlyRight = await width(".reader-scroll");
  expect(onlyRight).toBeGreaterThan(both);
  await workspace.focus();
  await page.keyboard.press("Enter");
  await expect(workspace).toHaveText("展開知識工作區");
  await expect(page.locator("#knowledge-workspace")).toBeHidden();
  const full = await width(".reader-scroll");
  expect(full).toBeGreaterThan(onlyRight);
  await library.focus();
  await page.keyboard.press("Space");
  const onlyLeft = await width(".reader-scroll");
  expect(onlyLeft).toBeLessThan(full);
  expect(onlyLeft).toBeGreaterThan(both);
  await workspace.click();
  expect(await width("#paper-library")).toBe(left);
  expect(await width("#knowledge-workspace")).toBe(right);
  await expect(page.locator(".card-title")).toHaveText("Kept card");
  await expect(pageNumber).toHaveValue("2");
  expect(await reader.evaluate((el) => el.scrollTop)).toBe(top);

  await library.click();
  await workspace.click();
  await page.reload();
  await expect(library).toHaveAttribute("aria-expanded", "false");
  await expect(workspace).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBe(top);
  await workspace.click();
  await expect(page.locator(".knowledge-tabbar").getByRole("button", { name: "Kept card", exact: true })).toBeVisible();

  await page.setViewportSize({ width: 600, height: 850 });
  await expect(page.locator("#knowledge-workspace")).toHaveClass(/overlay-workspace/);
  if (await workspace.getAttribute("aria-expanded") === "true") await workspace.click();
  await expect(workspace).toHaveAttribute("aria-expanded", "false");
  const narrowBox = (await reader.boundingBox())!;
  for (const [button, selector] of [[library, "#paper-library"], [workspace, "#knowledge-workspace"]] as const) {
    await button.click();
    await expect(page.locator(selector)).toBeVisible();
    expect(await reader.boundingBox()).toEqual(narrowBox);
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(selector)).toBeHidden();
  }
  await expect(pageNumber).toHaveValue("2");
});

test("R2 第二頁 Ctrl＋滾輪縮放，放開 Ctrl 後恢復捲頁", async ({ page, readerServer }) => {
  const { version, reader, library, workspace, pageNumber } = await openPageTwo(page, readerServer.url);
  const card = await addCard(page, readerServer.url, version, "Wheel anchor");
  for (let i = 1; i <= 12; i++) {
    const response = await page.request.post(`${readerServer.url}/api/cards`, { data: { title: `Sidebar card ${i}` } });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  await library.click();
  await workspace.click();
  const zoom = page.getByTestId("zoom");
  // Use a horizontally scrolled viewport to exercise both axes without reaching the scroll limits.
  await page.setViewportSize({ width: 760, height: 900 });
  await page.getByTestId("zoom-in").click();
  await page.getByTestId("zoom-in").click();
  await expect(zoom).toHaveText("150%");
  const pdf = page.locator(SECOND_PAGE);
  const glyph = pdf.locator(".textLayer").getByText("momentum encoder", { exact: true }).last();
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(918, 0);
  await reader.evaluate((el) => { el.scrollLeft = 125; });
  const initial = (await glyph.boundingBox())!;
  const x = initial.x + initial.width / 2;
  const y = initial.y + initial.height / 2;
  const browserScale = () => page.evaluate(() => [window.visualViewport!.scale, window.devicePixelRatio]);
  const initialScale = await browserScale();
  const anchor = pdf.locator(`[data-mark="${card.sources[0].anchor_id}"]`).first();
  const anchorWidth = (await anchor.boundingBox())!.width;
  await page.mouse.move(x, y);
  const initialTop = await reader.evaluate((el) => el.scrollTop);
  await page.mouse.wheel(0, 90);
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBe(initialTop + 90);
  await expect(zoom).toHaveText("150%");
  await page.mouse.wheel(0, -90);
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBe(initialTop);

  async function ctrlWheel(delta: number) {
    await page.keyboard.down("Control");
    try { await page.mouse.wheel(0, delta); }
    finally { await page.keyboard.up("Control"); }
  }
  await ctrlWheel(-100);
  await expect(zoom).toHaveText("170%");
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(1040.4, 0);
  await expect.poll(async () => (await anchor.boundingBox())?.width ?? 0).toBeGreaterThan(anchorWidth);
  const displacement = async () => {
    const box = (await glyph.boundingBox())!;
    return Math.hypot(box.x + box.width / 2 - x, box.y + box.height / 2 - y);
  };
  await expect.poll(displacement).toBeLessThan(3);
  await expect(pageNumber).toHaveValue("2");
  await page.getByRole("button", { name: "選字", exact: true }).click();
  await page.mouse.move(x, y);
  await ctrlWheel(100);
  await expect(zoom).toHaveText("150%");
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(918, 0);
  await expect.poll(displacement).toBeLessThan(3);

  const afterZoom = await reader.evaluate((el) => el.scrollTop);
  await page.mouse.wheel(0, 40);
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBe(afterZoom + 40);
  await expect(zoom).toHaveText("150%");
  await page.keyboard.down("Control");
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -100);
  await expect(zoom).toHaveText("300%");
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(1836, 0);
  for (let i = 0; i < 16; i++) await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  await expect(zoom).toHaveText("50%");
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(306, 0);
  expect(await browserScale()).toEqual(initialScale);

  // At 50%, the right side of this wide reader is an unmarked gutter.
  const readerBox = (await reader.boundingBox())!;
  await page.mouse.move(readerBox.x + readerBox.width - 35, readerBox.y + 160);
  await ctrlWheel(-100);
  await expect(zoom).toHaveText("70%");
  await expect.poll(async () => (await page.locator('[data-page-index="0"]').boundingBox())?.width).toBeCloseTo(428.4, 0);
  await ctrlWheel(100);
  await expect(zoom).toHaveText("50%");
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(306, 0);
  const top = await reader.evaluate((el) => el.scrollTop);
  await page.mouse.wheel(0, 110);
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(top);
  await expect(zoom).toHaveText("50%");
  await reader.focus();
  const prior = await reader.evaluate((el) => el.scrollTop);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeLessThan(prior);
  await expect(zoom).toHaveText("50%");

  await page.setViewportSize({ width: 760, height: 310 });
  await library.click();
  const sidebar = page.locator("#paper-library");
  await expect(sidebar).toBeVisible();
  expect(await sidebar.evaluate((el) => el.scrollHeight)).toBeGreaterThan(await sidebar.evaluate((el) => el.clientHeight));
  const libraryBox = (await sidebar.boundingBox())!;
  await page.mouse.move(libraryBox.x + libraryBox.width / 2, libraryBox.y + 80);
  await page.mouse.wheel(0, 160);
  await expect.poll(() => sidebar.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(zoom).toHaveText("50%");
  await page.evaluate(() => {
    window.addEventListener("wheel", (event) => {
      if (event.ctrlKey && (event.target as Element).closest("#paper-library")) {
        document.body.dataset.sidebarCtrlWheel = String(event.defaultPrevented);
      }
    }, { once: true });
  });
  await ctrlWheel(-100);
  await expect(page.locator("body")).toHaveAttribute("data-sidebar-ctrl-wheel", "false");
  await expect(zoom).toHaveText("50%");
});

test("R3 點跨行原文開卡，空白、拖選及重疊各自處理", async ({ page, context, readerServer }) => {
  const { version, reader, workspace, pageNumber } = await openPageTwo(page, readerServer.url);
  const a = await addCard(page, readerServer.url, version, "Published note");
  const draft = await (await page.request.post(`${readerServer.url}/api/cards/${a.id}/drafts`, { data: {} })).json();
  await page.request.put(`${readerServer.url}/api/revisions/${draft.id}`, { data: { body: "A published summary" } });
  const published = await page.request.post(`${readerServer.url}/api/revisions/${draft.id}/publish`);
  expect(published.ok()).toBe(true);
  await page.reload();

  const pdf = page.locator(SECOND_PAGE);
  const marks = pdf.locator(`[data-mark="${a.sources[0].anchor_id}"]`);
  await expect(marks).toHaveCount(2);
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBeGreaterThan(600);
  await workspace.click();
  const first = (await marks.first().boundingBox())!;
  const last = (await marks.last().boundingBox())!;
  const centerX = last.x + last.width / 2;
  await page.mouse.move(centerX, (first.y + first.height + last.y) / 2);
  await expect(pdf).not.toHaveAttribute("data-anchor-hover");
  await page.mouse.click(centerX, (first.y + first.height + last.y) / 2);
  await expect(workspace).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("button", { name: "選字", exact: true }).click();
  await page.mouse.move(first.x + 3, first.y + first.height / 2);
  await expect(pdf).toHaveAttribute("title", "Published note");
  expect(await page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor,
    { x: first.x + 3, y: first.y + first.height / 2 })).toBe("pointer");
  await page.mouse.down();
  await page.mouse.move(first.x + first.width - 2, first.y + first.height / 2, { steps: 16 });
  await page.mouse.up();
  await expect(workspace).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("btn-translate")).toBeVisible();
  const selected = await page.evaluate(() => window.getSelection()?.toString());
  expect(selected).toContain("moving average");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: readerServer.url });
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(selected);
  await page.keyboard.press("Escape");

  const clickLine = async (line: number) => {
    const mark = marks.nth(line);
    await mark.scrollIntoViewIfNeeded();
    const box = (await mark.boundingBox())!;
    const top = await reader.evaluate((el) => el.scrollTop);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(workspace).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".card-panel")).toHaveAttribute("data-card-id", a.id);
    await expect(page.getByTestId("summary")).toContainText("A published summary");
    await expect(pageNumber).toHaveValue("2");
    expect(await reader.evaluate((el) => el.scrollTop)).toBe(top);
  };
  await clickLine(0);
  await workspace.click();
  await clickLine(1);
  await expect(page.locator(".knowledge-tabbar").getByRole("button", { name: "Published note", exact: true })).toHaveCount(1);

  await page.getByTestId("zoom-in").click();
  await page.getByTestId("rotate").click();
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(1029.6, 0);
  await workspace.click();
  await clickLine(1);

  const b = await addCard(page, readerServer.url, version, "Overlapping note");
  await page.reload();
  await expect(pdf.locator(`[data-mark="${b.sources[0].anchor_id}"]`)).toHaveCount(2);
  await workspace.click();
  await marks.first().scrollIntoViewIfNeeded();
  const box = (await marks.first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(workspace).toHaveAttribute("aria-expanded", "true");
  const chooser = page.locator("#knowledge-workspace .panel").filter({ has: page.getByRole("heading", { name: "此選區的卡片" }) });
  await expect(chooser.getByRole("button", { name: "Published note" })).toBeVisible();
  await chooser.getByRole("button", { name: "Overlapping note" }).click();
  await expect(page.locator(".card-panel")).toHaveAttribute("data-card-id", b.id);
  await expect(pageNumber).toHaveValue("2");
});

test("R4 預設手形可抓移雙軸，放開、取消與切回選字", async ({ page, context, readerServer }) => {
  await page.setViewportSize({ width: 1030, height: 850 });
  const { version, reader, workspace } = await openPageTwo(page, readerServer.url);
  const a = await addCard(page, readerServer.url, version, "Pan anchor");
  await page.reload();
  const hand = page.getByRole("button", { name: "手形", exact: true });
  const textTool = page.getByRole("button", { name: "選字", exact: true });
  await expect(hand).toHaveAttribute("aria-pressed", "true");
  await workspace.click();
  for (let i = 0; i < 3; i++) await page.getByTestId("zoom-in").click();
  const pdf = page.locator(SECOND_PAGE);
  await expect.poll(async () => (await pdf.boundingBox())?.width).toBeCloseTo(1040.4, 0);
  const glyph = pdf.locator(".textLayer").getByText("momentum encoder", { exact: true }).first();
  const readingBox = (await reader.boundingBox())!;
  const original = (await glyph.boundingBox())!;
  expect((await pdf.boundingBox())!.height).toBeGreaterThan(readingBox.height);
  const offsets = () => reader.evaluate((el) => [el.scrollLeft, el.scrollTop]);
  const start = await offsets();
  const x = original.x + original.width / 2, y = original.y + original.height / 2;
  const cursor = (x: number, y: number) => page.evaluate(([px, py]) =>
    getComputedStyle(document.elementFromPoint(px, py)!).cursor, [x, y]);
  await page.mouse.move(x, y);
  expect(await cursor(x, y)).toBe("grab");
  await page.mouse.down();
  await expect(reader).toHaveAttribute("data-grabbing", "true");
  expect(await cursor(x, y)).toBe("grabbing");
  await page.mouse.move(x - 65, y - 80, { steps: 12 });
  expect(await offsets()).toEqual([start[0] + 65, start[1] + 80]);
  const moved = (await glyph.boundingBox())!;
  expect(moved.x).toBeCloseTo(original.x - 65, 0);
  expect(moved.y).toBeCloseTo(original.y - 80, 0);
  await page.mouse.move(x, y, { steps: 12 });
  await page.mouse.up();
  await expect(reader).not.toHaveAttribute("data-grabbing");
  expect(await offsets()).toEqual(start);

  const first = pdf.locator(`[data-mark="${a.sources[0].anchor_id}"]`).first();
  const marked = (await first.boundingBox())!;
  const markX = marked.x + marked.width / 2, markY = marked.y + marked.height / 2;
  await page.mouse.move(markX, markY);
  await page.mouse.down();
  await page.mouse.move(markX - 30, markY - 45, { steps: 8 });
  await page.mouse.up();
  await expect(workspace).toHaveAttribute("aria-expanded", "false");
  await expect(reader).not.toHaveAttribute("data-grabbing");

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 45, readingBox.y - 18, { steps: 10 });
  await page.mouse.up();
  await expect(reader).not.toHaveAttribute("data-grabbing");
  const released = await offsets();
  await page.mouse.move(x, y);
  expect(await offsets()).toEqual(released);
  await page.mouse.down();
  await expect(reader).toHaveAttribute("data-grabbing", "true");
  await page.keyboard.press("Escape");
  await expect(reader).not.toHaveAttribute("data-grabbing");
  await page.mouse.up();

  const otherTab = await context.newPage();
  const cdp = await context.newCDPSession(page);
  // Playwright otherwise forces its Chromium pages to remain focused in the background.
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await page.bringToFront();
  try {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(reader).toHaveAttribute("data-grabbing", "true");
    await otherTab.bringToFront();
    await expect(reader).not.toHaveAttribute("data-grabbing");
  } finally {
    await page.bringToFront();
    await page.mouse.up();
    await otherTab.close();
    await cdp.detach();
  }

  await first.scrollIntoViewIfNeeded();
  const current = (await first.boundingBox())!;
  await page.mouse.click(current.x + current.width / 2, current.y + current.height / 2);
  await expect(page.locator(".card-panel")).toHaveAttribute("data-card-id", a.id);
  await workspace.click();
  await textTool.focus();
  await page.keyboard.press("Space");
  await expect(textTool).toHaveAttribute("aria-pressed", "true");
  await first.scrollIntoViewIfNeeded();
  const last = pdf.locator(`[data-mark="${a.sources[0].anchor_id}"]`).last();
  const f = (await first.boundingBox())!, l = (await last.boundingBox())!;
  await page.mouse.move(f.x + 2, f.y + f.height / 2);
  await page.mouse.down();
  await page.mouse.move(l.x + l.width - 2, l.y + l.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByTestId("btn-translate")).toBeVisible();
  await expect(workspace).toHaveAttribute("aria-expanded", "false");
  await page.getByTestId("btn-translate").click();
  await expect(page.getByTestId("sent-text")).toContainText("the teacher parameters");
  await page.locator(`[data-mark-btn="${a.sources[0].anchor_id}"]`).click();
  await expect(page.locator(".card-panel")).toHaveAttribute("data-card-id", a.id);
});
