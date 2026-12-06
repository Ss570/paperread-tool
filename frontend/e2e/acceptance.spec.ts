/**
 * MVP 驗收 A–E 的瀏覽器端到端測試（替身模型、真實 PDF.js、真實滑鼠選取）。
 * 依序執行，共用同一個資料目錄；A 會重啟後端，E 會匯出並在乾淨目錄還原後另起一個後端。
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cli, ROOT, startServer, stopServer, type Server } from "./server";

const FIX = path.join(ROOT, "fixtures");
const SHOTS = process.env.E2E_SHOTS ?? path.join(ROOT, "docs", "acceptance");
const PORT = Number(process.env.E2E_PORT ?? 8765);

const EMA_DINO = "exponential moving average (EMA) on the student\nweights";
const EMA_BYOL = "exponential\nmoving average (EMA) of the online parameters";
const ME = "momentum encoder";
const UPDATE = "the teacher is updated";
const RIGHT_COL_PARA = "The momentum encoder was first introduced for\ncontrastive learning with a queue of negatives. In our\nsetting the momentum encoder has no queue and acts\nmore like a form of model ensembling.";

let server: Server;
let page: Page;
const dataDir = mkdtempSync(path.join(tmpdir(), "paperread-e2e-"));
const ids: Record<string, string> = {};

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  server = await startServer(dataDir, PORT);
  page = await browser.newPage();
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
});

test.afterAll(async () => {
  await page?.close();
  if (server) await stopServer(server);
});

// ---------------------------------------------------------------- helpers
function nth(text: string, needle: string, n = 1): number {
  let pos = -1;
  for (let i = 0; i < n; i++) {
    pos = text.indexOf(needle, pos + 1);
    if (pos < 0) throw new Error(`第 ${n} 次 ${JSON.stringify(needle)} 不存在`);
  }
  return pos;
}

async function waitRendered(p: Page = page) {
  await p.waitForFunction(() => {
    const w = window as unknown as { __paperread?: { rendered(): number; pageText(i: number): string | null } };
    return !!w.__paperread && w.__paperread.rendered() > 0 && !!w.__paperread.pageText(0);
  });
}

async function pageText(p: Page = page, i = 0): Promise<string> {
  await waitRendered(p);
  return p.evaluate((i) => (window as any).__paperread.pageText(i), i);
}

type Box = { left: number; top: number; right: number; bottom: number };
async function charBox(i: number, offset: number, reveal = false, p: Page = page): Promise<Box> {
  const b = await p.evaluate(([i, o, r]) => (window as any).__paperread.charBox(i, o, r), [i, offset, reveal] as const);
  if (!b) throw new Error(`no char box at ${offset}`);
  return b;
}

/** 用真實滑鼠從第一個字元拖到最後一個字元。 */
async function dragSelect(start: number, end: number, pi = 0) {
  await page.getByRole("button", { name: "選字", exact: true }).click();
  await charBox(pi, start, true);
  const a = await charBox(pi, start);
  const b = await charBox(pi, end - 1);
  const wa = a.right - a.left, wb = b.right - b.left;
  await page.mouse.move(a.left + wa * 0.2, (a.top + a.bottom) / 2);
  await page.mouse.down();
  await page.mouse.move(b.right - wb * 0.2, (b.top + b.bottom) / 2, { steps: 15 });
  await page.mouse.up();
}

async function selectQuote(quote: string, n = 1): Promise<number> {
  const text = await pageText();
  const s = nth(text, quote, n);
  await dragSelect(s, s + quote.length);
  const bar = page.locator(".sel-toolbar");
  await expect(bar).toHaveAttribute("data-sel-start", String(s));
  await expect(bar).toHaveAttribute("data-sel-end", String(s + quote.length));
  return s;
}

/** 檢查某個標記的方框蓋住指定字元的中心點。 */
async function markCovers(key: string, offset: number, pi = 0): Promise<boolean> {
  const c = await charBox(pi, offset);
  const cx = (c.left + c.right) / 2, cy = (c.top + c.bottom) / 2;
  const rects = await page.$$eval(`.pdf-page[data-page-index="${pi}"] [data-mark="${key}"]`,
    (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
  return rects.some(([l, t, r, b]) => cx >= l - 2 && cx <= r + 2 && cy >= t - 2 && cy <= b + 2);
}

/** 比較兩欄每行的文字層右緣與整行畫布墨跡。 */
async function layerInkMisalignment(p: Page = page) {
  return p.evaluate(() => {
    const pg = document.querySelector('.pdf-page[data-page-index="0"]')!;
    const cv = pg.querySelector("canvas")!;
    const ctx = cv.getContext("2d")!;
    const pb = pg.getBoundingClientRect();
    const sx = cv.width / pb.width, sy = cv.height / pb.height;
    // Fixture 的欄間空白包含頁中央。掃描整個欄寬，量到的墨跡不依賴 span 右緣。
    const gutter = Math.round(cv.width / 2);
    const spans = Array.from(pg.querySelectorAll<HTMLElement>(".textLayer [data-item]")).slice(1);
    const rows = new Map<string, { x: number; top: number; bottom: number; right: number; text: string }>();
    for (const span of spans) {
      if (!span.textContent?.trim()) continue;
      const b = span.getBoundingClientRect();
      const x = b.left - pb.left < pb.width / 2 ? 0 : gutter;
      const top = Math.floor((b.top - pb.top) * sy);
      const bottom = Math.ceil((b.bottom - pb.top) * sy);
      const key = `${x}:${top}`;
      const row = rows.get(key);
      rows.set(key, { x, top, bottom: Math.max(row?.bottom ?? bottom, bottom),
        right: Math.max(row?.right ?? 0, b.right - pb.left),
        text: [row?.text, span.textContent].filter(Boolean).join(" ") });
    }
    return [...rows.values()].map(({ x, top, bottom, right, text }) => {
      const w = x === 0 ? gutter : cv.width - gutter;
      const pixels = ctx.getImageData(x, top, w, bottom - top).data;
      let last = -1;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] > 40 && pixels[i] < 160) last = Math.max(last, (i / 4) % w);
      }
      const inkRight = (x + last + 1) / sx;
      return { text, column: x === 0 ? "left" : "right",
        inkRight: last >= 0 ? inkRight : null, layerRight: right };
    });
  });
}

async function openVersion(label: string) {
  await page.locator(`[data-paper-title="${label}"]`).click();
  await expect(page.locator(`[data-paper-title="${label}"]`)).toHaveClass(/active/);
  await page.waitForTimeout(100);
  await waitRendered();
}

async function apiGet<T = any>(url: string, base = server.url): Promise<T> {
  const r = await page.request.get(base + url);
  expect(r.ok()).toBeTruthy();
  return r.json();
}

async function importPdf(testid: string, file: string, expectStatus: RegExp) {
  await page.setInputFiles(`[data-testid="${testid}"]`, path.join(FIX, file));
  await expect(page.getByTestId("status")).toContainText(expectStatus);
  await waitRendered();
}

async function createCardFromSelection(title: string, note: string) {
  await page.getByTestId("btn-new-card").click();
  const name = page.getByTestId("card-title");
  await expect(name).toHaveValue("");
  await expect(page.getByTestId("card-submit")).toBeDisabled();
  await name.fill(title);
  await page.getByTestId("card-note").fill(note);
  await page.getByTestId("card-submit").click();
  await expect(page.locator(".card-title")).toHaveText(title);
  return page.locator(".card-panel").getAttribute("data-card-id");
}

// ---------------------------------------------------------------- A
test("A 資料層與來源：兩份 PDF 的 EMA 選段連到同一卡，重啟後各自可回原文", async () => {
  await page.goto(server.url);
  await importPdf("import-new", "dino_v1.pdf", /解析完成/);
  await importPdf("import-new", "byol.pdf", /解析完成/);

  await openVersion("dino_v1");
  const sDino = await selectQuote(EMA_DINO);
  ids.ema = (await createCardFromSelection("EMA", "DINO：teacher 是 student 權重的 EMA"))!;

  await openVersion("byol");
  const sByol = await selectQuote(EMA_BYOL);
  await page.getByTestId("btn-link-card").click();
  await page.getByTestId("card-select").selectOption({ label: "EMA" });
  await page.getByTestId("card-note").fill("BYOL：target network 是 online 參數的 EMA");
  await page.getByTestId("card-submit").click();
  await expect(page.locator(".card-title")).toHaveText("EMA");

  // 重啟服務
  await stopServer(server);
  server = await startServer(dataDir, PORT);
  await page.reload();

  const card = await apiGet(`/api/cards/${ids.ema}`);
  expect(card.sources).toHaveLength(2);
  const byPaper = Object.fromEntries(card.sources.map((s: any) => [s.paper_title, s]));
  expect(byPaper.dino_v1.start_offset).toBe(sDino);
  expect(byPaper.byol.start_offset).toBe(sByol);
  for (const [k, q] of [["dino_v1", EMA_DINO], ["byol", EMA_BYOL]] as const) {
    const s = byPaper[k];
    expect(s.quote).toBe(q);
    expect(s.page_index).toBe(0);
    expect(s.rects.length).toBeGreaterThanOrEqual(2); // 多行選段 → 多個矩形
    expect(s.prefix.length).toBeGreaterThan(0);
    expect(s.suffix.length).toBeGreaterThan(0);
    expect(s.note).toContain(k === "dino_v1" ? "DINO" : "BYOL");
  }

  // 由卡片「回到原文」：開啟對應版本並以 focus 標記蓋住原選段
  await page.locator('[data-card-link="EMA"]').click();
  await page.locator('[data-tab="sources"]').click();
  for (const [k, q] of [["dino_v1", EMA_DINO], ["byol", EMA_BYOL]] as const) {
    const s = byPaper[k];
    await page.locator(`[data-source-id="${s.id}"] [data-testid="goto-source"]`).click();
    await waitRendered();
    await expect(page.locator(`[data-paper-title="${k}"]`)).toHaveClass(/active/);
    await expect(page.locator('[data-mark="focus"]').first()).toBeVisible();
    expect(await markCovers("focus", s.start_offset)).toBe(true);
    expect(await markCovers("focus", s.start_offset + q.length - 1)).toBe(true);
  }
  await page.screenshot({ path: path.join(SHOTS, "A-goto-source.png") });
});

// ---------------------------------------------------------------- B
test("B 閱讀器與定位：重複短語、多行、縮放、旋轉、重開、重新解析、獨立匯入", async () => {
  await openVersion("dino_v1");
  const text = await pageText();
  expect((text.match(/momentum encoder/g) ?? []).length).toBe(4);
  const s3 = await selectQuote(ME, 3);
  ids.me = (await createCardFromSelection("Momentum encoder（第三次出現）", "選右欄 has no queue 那一次"))!;
  const me = await apiGet(`/api/cards/${ids.me}`);
  const meAnchor = me.sources[0].anchor_id;
  expect(me.sources[0].start_offset).toBe(s3);

  const checkMarks = async (label: string) => {
    expect(await markCovers(meAnchor, s3), `${label}: 第三次`).toBe(true);
    expect(await markCovers(meAnchor, s3 + ME.length - 1), `${label}: 第三次結尾`).toBe(true);
    for (const n of [1, 2, 4]) expect(await markCovers(meAnchor, nth(text, ME, n)), `${label}: 不應蓋住第 ${n} 次`).toBe(false);
    const emaStart = nth(text, EMA_DINO);
    const ema = (await apiGet(`/api/cards/${ids.ema}`)).sources.find((x: any) => x.paper_title === "dino_v1");
    expect(await markCovers(ema.anchor_id, emaStart), `${label}: 多行首`).toBe(true);
    expect(await markCovers(ema.anchor_id, emaStart + EMA_DINO.length - 1), `${label}: 多行尾`).toBe(true);
  };
  await checkMarks("初始");
  const lines = await layerInkMisalignment();
  for (const column of ["left", "right"]) {
    expect(lines.filter((line) => line.column === column).length).toBeGreaterThan(5);
  }
  for (const { text, inkRight, layerRight } of lines) {
    expect(inkRight, `畫布應有該行的墨跡：${text}`).not.toBeNull();
    expect(Math.abs(layerRight - inkRight!), `${text} (文字層 ${layerRight}, 畫布 ${inkRight})`).toBeLessThan(3);
  }
  console.log("文字層與畫布的最大右緣差距 (px):", Math.max(...lines.map((line) =>
    Math.abs(line.layerRight - line.inkRight!))).toFixed(2));

  await page.getByTestId("zoom-in").click();
  await page.getByTestId("zoom-in").click();
  await expect(page.getByTestId("zoom")).toHaveText("150%");
  await page.waitForTimeout(300);
  await checkMarks("縮放 150%");
  await page.getByTestId("rotate").click();
  await expect(page.getByTestId("rotate")).toContainText("90");
  await page.waitForTimeout(300);
  await checkMarks("旋轉 90°");
  await page.screenshot({ path: path.join(SHOTS, "B-zoom-rotate-90.png") });
  await page.getByTestId("rotate").click();
  await page.waitForTimeout(300);
  await checkMarks("旋轉 180°");
  await page.getByTestId("rotate").click();
  await page.getByTestId("rotate").click();
  await page.getByTestId("zoom-out").click();
  await page.getByTestId("zoom-out").click();
  await page.waitForTimeout(300);

  // 再建一張「the teacher is updated」卡（換版後會出現兩個同分候選）
  await selectQuote(UPDATE);
  ids.update = (await createCardFromSelection("Teacher update", "teacher 何時更新"))!;

  // 重新解析：錨點 ID 與偏移不變
  const before = await apiGet(`/api/versions/${me.sources[0].version_id}/anchors`);
  await page.getByTestId("reparse").click();
  await expect(page.getByTestId("status")).toContainText("3 個錨點原位驗證通過、修正 0、未解 0");
  // 重開（重新載入頁面，網址保留版本）
  await page.reload();
  await waitRendered();
  const after = await apiGet(`/api/versions/${me.sources[0].version_id}/anchors`);
  expect(after.anchors.map((a: any) => [a.id, a.start_offset, a.end_offset]))
    .toEqual(before.anchors.map((a: any) => [a.id, a.start_offset, a.end_offset]));
  await page.waitForTimeout(200);
  await checkMarks("重開＋重新解析");

  // 第二個 PDF 應有自己的工作區。刻意連入既有卡才會共享來源。
  await importPdf("import-new", "dino_v2.pdf", /解析完成/);
  await expect(page.getByTestId("workspace-paper")).toHaveText("dino_v2");
  await expect(page.locator("[data-card-link]")).toHaveCount(0);
  await selectQuote(EMA_DINO);
  await page.getByTestId("btn-link-card").click();
  await page.getByTestId("card-select").selectOption({ label: "EMA" });
  await page.getByTestId("card-submit").click();
  await expect(page.locator(".card-title")).toHaveText("EMA");
  const card = await apiGet(`/api/cards/${ids.ema}`);
  expect(card.sources.map((source: any) => source.paper_title).sort()).toEqual(["byol", "dino_v1", "dino_v2"]);
});

// ---------------------------------------------------------------- C
test("C 查詞與翻譯：各自入口、只送出所選內容、原文與繁中結果同時可讀", async () => {
  await openVersion("dino_v1");
  // Collapse the library to keep a whole page visible beside the translation at 110%.
  await page.getByTestId("toggle-library").click();
  const sent: { url: string; body: unknown }[] = [];
  const onReq = (r: import("@playwright/test").Request) => {
    if (/\/api\/(lookup|translate)$/.test(r.url())) sent.push({ url: r.url(), body: r.postDataJSON() });
  };
  page.on("request", onReq);

  // 單字：在右欄雙擊 "momentum"（瀏覽器原生選字）
  const text = await pageText();
  const w = nth(text, ME, 2) + 3;
  await charBox(0, w, true);
  const b = await charBox(0, w);
  await page.getByRole("button", { name: "選字", exact: true }).click();
  await page.mouse.dblclick((b.left + b.right) / 2, (b.top + b.bottom) / 2);
  await expect(page.getByTestId("btn-lookup")).toBeEnabled();
  await page.getByTestId("btn-lookup").click();
  await expect(page.getByTestId("llm-result")).toContainText("動量");
  expect(sent.at(-1)).toEqual({ url: `${server.url}/api/lookup`, body: { term: "momentum" } });

  // 段落：右欄多行段落，送出內容只含所選段（不含左欄文字）
  await selectQuote(RIGHT_COL_PARA);
  await expect(page.getByTestId("btn-lookup")).toBeDisabled(); // 段落不能走查詞入口
  await page.getByTestId("btn-translate").click();
  await expect(page.getByTestId("llm-result")).toContainText("動量編碼器（momentum encoder）");
  expect(sent.at(-1)).toEqual({ url: `${server.url}/api/translate`, body: { text: RIGHT_COL_PARA } });
  expect(sent).toHaveLength(2);
  await expect(page.getByTestId("sent-text")).toHaveText(RIGHT_COL_PARA);
  await expect(page.locator(".badge.provider-fake")).toContainText("替身");

  // 原文與譯文同時在畫面上、互不遮擋：所選段落首尾字元落在可見的閱讀區內，譯文完整可見且在閱讀區之外
  const reader = (await page.locator(".reader-scroll").boundingBox())!;
  const resBox = (await page.getByTestId("llm-result").boundingBox())!;
  const vp = page.viewportSize()!;
  const ps = nth(text, RIGHT_COL_PARA);
  for (const off of [ps, ps + RIGHT_COL_PARA.length - 1]) {
    const c = await charBox(0, off);
    expect(c.left).toBeGreaterThanOrEqual(reader.x);
    expect(c.right).toBeLessThanOrEqual(reader.x + reader.width);
    expect(c.top).toBeGreaterThanOrEqual(reader.y);
    expect(c.bottom).toBeLessThanOrEqual(reader.y + reader.height);
  }
  expect(resBox.x).toBeGreaterThanOrEqual(reader.x + reader.width);
  expect(resBox.x + resBox.width).toBeLessThanOrEqual(vp.width);
  expect(resBox.y + resBox.height).toBeLessThanOrEqual(vp.height);
  const pdfBox = (await page.locator('.pdf-page[data-page-index="0"]').boundingBox())!;
  expect(pdfBox.x + pdfBox.width).toBeLessThanOrEqual(reader.x + reader.width); // 整頁寬度可見
  await page.screenshot({ path: path.join(SHOTS, "C-translate.png") });

  const log = await apiGet(`/api/llm-log?limit=2`);
  expect(log.map((l: any) => l.request.user)).toEqual([RIGHT_COL_PARA, "momentum"]);
  page.off("request", onReq);
  await page.getByTestId("toggle-library").click();
});

// ---------------------------------------------------------------- D
async function selectInMessage(quote: string) {
  const msg = page.locator(".msg-assistant .msg-content").last();
  await msg.scrollIntoViewIfNeeded();
  const [a, b] = await msg.evaluate((el, q) => {
    const text = el.textContent ?? "";
    const start = text.indexOf(q);
    if (start < 0) throw new Error(`找不到 ${q}`);
    const box = (offset: number) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        if (offset >= node.length) { offset -= node.length; continue; }
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const r = range.getBoundingClientRect();
        return [r.left, r.top, r.right, r.bottom];
      }
      throw new Error("找不到 DOM 字元");
    };
    return [box(start), box(start + q.length - 1)];
  }, quote);
  await page.mouse.move(a[0] + (a[2] - a[0]) * 0.2, (a[1] + a[3]) / 2);
  await page.mouse.down();
  await page.mouse.move(b[2] - (b[2] - b[0]) * 0.2, (b[1] + b[3]) / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator(".branch-bar")).toContainText(quote);
}

async function ask(q: string, expectInReply: string) {
  await page.locator('[data-tab="discussion"]').click();
  await page.getByTestId("chat-input").fill(q);
  await page.getByTestId("chat-send").click();
  await expect(page.locator(".msg-assistant .msg-content").last()).toContainText(expectInReply);
}

test("D 遞迴討論與摘要：兩層分支、各自對話、回到分支訊息、草稿與兩版發布", async () => {
  await page.locator('[data-card-link="EMA"]').click();
  await expect(page.locator(".card-title")).toHaveText("EMA");
  await ask("EMA 在 teacher 更新裡扮演什麼角色？", "Low-pass Filter");
  await selectInMessage("Low-pass Filter");
  await page.getByTestId("branch").click();
  await page.getByLabel("子卡片名稱").fill("Low-pass Filter");
  await page.getByRole("button", { name: "確認建立子卡" }).click();
  await expect(page.locator(".card-title")).toHaveText("Low-pass Filter");
  ids.lpf = (await page.locator(".card-panel").getAttribute("data-card-id"))!;

  await ask("Low-pass Filter 的直覺是什麼？", "cutoff frequency");
  await selectInMessage("cutoff frequency");
  await page.getByTestId("branch").click();
  await page.getByLabel("子卡片名稱").fill("cutoff frequency");
  await page.getByRole("button", { name: "確認建立子卡" }).click();
  await expect(page.locator(".card-title")).toHaveText("cutoff frequency");
  ids.cutoff = (await page.locator(".card-panel").getAttribute("data-card-id"))!;
  await ask("cutoff frequency 和動量係數的關係？", "截止頻率");

  // 回到引發分支的訊息與選句
  await page.getByTestId("goto-origin").click();
  await expect(page.locator(".card-title")).toHaveText("Low-pass Filter");
  await expect(page.locator("mark.origin-quote")).toHaveText("cutoff frequency");
  await page.screenshot({ path: path.join(SHOTS, "D-back-to-origin.png") });
  await page.getByTestId("goto-origin").click();
  await expect(page.locator(".card-title")).toHaveText("EMA");
  await expect(page.locator("mark.origin-quote")).toHaveText("Low-pass Filter");

  // 三張卡各自保存對話
  const firstUserMsg = async (cid: string) => {
    const c = await apiGet(`/api/cards/${cid}`);
    const m = await apiGet(`/api/discussions/${c.discussions[0].id}/messages`);
    return m.map((x: any) => x.role).join(",") + "|" + m[0].content;
  };
  expect(await firstUserMsg(ids.ema)).toBe("user,assistant|EMA 在 teacher 更新裡扮演什麼角色？");
  expect(await firstUserMsg(ids.lpf)).toBe("user,assistant|Low-pass Filter 的直覺是什麼？");
  expect(await firstUserMsg(ids.cutoff)).toBe("user,assistant|cutoff frequency 和動量係數的關係？");

  // 整理 → 編輯 → 發布 v1
  await page.locator('[data-tab="summary"]').click();
  await page.getByTestId("make-draft").click();
  const draft = page.locator("[data-draft-id]");
  await expect(draft).toHaveCount(1);
  await draft.locator("textarea").fill("EMA v1：teacher 參數是 student 參數的指數移動平均（EMA）。");
  await draft.getByTestId("publish").click();
  await expect(page.getByTestId("summary")).toContainText("已發布 v1");
  // 第二份草稿：儲存但未發布時，已發布版本不變
  await page.getByTestId("make-draft").click();
  await draft.locator("textarea").fill("EMA v2：EMA 等同對 student 權重做 Low-pass Filter。");
  await draft.getByRole("button", { name: "儲存草稿" }).click();
  await expect(page.getByTestId("summary")).toContainText("已發布 v1");
  await expect(page.getByTestId("summary")).toContainText("EMA v1：");
  const mid = await apiGet(`/api/cards/${ids.ema}`);
  expect(mid.latest_published.version_no).toBe(1);
  await draft.getByTestId("publish").click();
  await expect(page.getByTestId("summary")).toContainText("已發布 v2");
  await expect(page.getByTestId("summary")).toContainText("EMA v2：");

  // 兩篇論文的標記都開到最新發布版
  for (const label of ["dino_v1", "byol"]) {
    await openVersion(label);
    const card = await apiGet(`/api/cards/${ids.ema}`);
    const src = card.sources.find((s: any) => s.paper_title === label);
    const btn = page.locator(`[data-mark-btn="${src.anchor_id}"]`);
    await expect(btn).toHaveText("EMA v2");
    await btn.click();
    await expect(page.locator(".card-title")).toHaveText("EMA");
    await expect(page.getByTestId("summary")).toContainText("已發布 v2（最新）");
    await expect(page.getByTestId("summary")).toContainText("EMA v2：");
  }
  await page.screenshot({ path: path.join(SHOTS, "D-marker-opens-latest.png") });

  // 舊版與原訊息可查
  await page.locator('[data-tab="history"]').click();
  await expect(page.locator("[data-rev]")).toHaveCount(2);
  await page.locator('[data-rev="1"] button.link').click();
  await expect(page.getByTestId("summary")).toContainText("已發布 v1");
  await expect(page.getByTestId("summary")).toContainText("EMA v1：");
  await page.locator('[data-tab="history"]').click();
  await page.locator('[data-rev="1"]').getByRole("button", { name: "看原訊息" }).click();
  await expect(page.locator(".msg-user").first()).toContainText("EMA 在 teacher 更新裡扮演什麼角色？");
});

// ---------------------------------------------------------------- E
test("E 備份與還原：匯出後在乾淨目錄還原，資料與 PDF 一致", async ({ browser }) => {
  const download = page.waitForEvent("download");
  await page.getByTestId("export").click();
  const work = mkdtempSync(path.join(tmpdir(), "paperread-restore-"));
  const zip = path.join(work, "backup.zip");
  await (await download).saveAs(zip);

  const clean = path.join(work, "clean-data");
  cli("restore", zip, "--data-dir", clean);
  const before = JSON.parse(cli("dump", "--data-dir", dataDir));
  const after = JSON.parse(cli("dump", "--data-dir", clean));
  expect(after).toEqual(before);
  expect(before.cards).toHaveLength(5);
  expect(before.card_revisions.filter((x: any) => x.status === "published")).toHaveLength(2);

  const restored = await startServer(clean, PORT + 1);
  try {
    const p2 = await browser.newPage();
    for (const cid of Object.values(ids)) {
      const a = await (await page.request.get(`${server.url}/api/cards/${cid}`)).json();
      const b = await (await p2.request.get(`${restored.url}/api/cards/${cid}`)).json();
      expect(b).toEqual(a);
    }
    await p2.goto(restored.url);
    await p2.locator('[data-paper-title="byol"]').click();
    await waitRendered(p2);
    await expect(p2.locator(".pdf-page canvas")).toBeVisible();
    await expect(p2.locator("[data-mark-btn]").first()).toHaveText("EMA v2");
    await p2.locator("[data-mark-btn]").first().click();
    await p2.locator('[data-tab="sources"]').click();
    await expect(p2.locator("[data-source-id]")).toHaveCount(3); // 兩份獨立 DINO PDF 與 BYOL
    await expect(p2.locator(".card-panel textarea").first()).toHaveValue(/DINO|BYOL/);
    await p2.screenshot({ path: path.join(SHOTS, "E-restored.png") });
    await p2.close();
  } finally {
    await stopServer(restored);
  }
  const env = {
    platform: process.platform, arch: process.arch, provider: "fake", model: "fake-deterministic-v1",
    release: (await import("node:os")).release(),
    browser: page.context().browser()?.version(), node: process.version,
  };
  writeFileSync(path.join(SHOTS, "e2e-environment.json"), JSON.stringify(env, null, 2));
  console.log("E2E environment:", JSON.stringify(env));
});
