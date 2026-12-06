/**
 * 頁面文字與座標的純函式（不依賴 DOM，可在 Node 中測試）。
 *
 * 頁面文字 = 依序串接 PDF.js text item 的 str，item.hasEOL 時補一個 "\n"。
 * 後端以同一份字串計算錨點偏移，因此前後端必須共用這個規則。
 */

export interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
}

export interface PageTextMap {
  text: string;
  /** starts[i] = 第 i 個（有 str 的）item 在頁面文字中的起點 */
  starts: number[];
  /** 每個有 str 的 item 字串長度 */
  lengths: number[];
}

export function buildPageText(items: TextItemLike[]): PageTextMap {
  let text = "";
  const starts: number[] = [];
  const lengths: number[] = [];
  for (const it of items) {
    if (it.str === undefined) continue; // marked content
    starts.push(text.length);
    lengths.push(it.str.length);
    text += it.str;
    if (it.hasEOL) text += "\n";
  }
  return { text, starts, lengths };
}

/** 去除選段頭尾空白，回傳新的偏移。 */
export function trimOffsets(text: string, start: number, end: number): [number, number] {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return [start, end];
}

/** 由頁面偏移找回 item 索引與 item 內偏移（end=true 時，item 邊界歸前一個 item）。 */
export function locateOffset(map: PageTextMap, offset: number, end = false): [number, number] | null {
  for (let i = 0; i < map.starts.length; i++) {
    const s = map.starts[i];
    const e = s + map.lengths[i];
    if (end ? offset > s && offset <= e : offset >= s && offset < e) return [i, offset - s];
  }
  return null;
}

export type Rect = [number, number, number, number];

/** 只需要 PDF.js PageViewport 的這兩個方法。 */
export interface ViewportLike {
  viewBox: number[];
  convertToPdfPoint(x: number, y: number): number[];
  convertToViewportPoint(x: number, y: number): number[];
}

/** 視窗（已縮放/旋轉）座標的矩形 → 未旋轉頁面上 0..1、左上原點的正規化矩形。 */
export function viewportRectToNorm(vp: ViewportLike, x0: number, y0: number, x1: number, y1: number): Rect {
  const [vx0, vy0, vx1, vy1] = vp.viewBox;
  const w = vx1 - vx0;
  const h = vy1 - vy0;
  const a = vp.convertToPdfPoint(x0, y0);
  const b = vp.convertToPdfPoint(x1, y1);
  const nx0 = (Math.min(a[0], b[0]) - vx0) / w;
  const nx1 = (Math.max(a[0], b[0]) - vx0) / w;
  const ny0 = (vy1 - Math.max(a[1], b[1])) / h;
  const ny1 = (vy1 - Math.min(a[1], b[1])) / h;
  return [nx0, ny0, nx1, ny1].map((v) => Math.round(v * 1e5) / 1e5) as Rect;
}

/** 正規化矩形 → 目前視窗座標 [left, top, width, height]。 */
export function normToViewportRect(vp: ViewportLike, r: Rect): [number, number, number, number] {
  const [vx0, vy0, vx1, vy1] = vp.viewBox;
  const w = vx1 - vx0;
  const h = vy1 - vy0;
  const pdf = [vx0 + r[0] * w, vy1 - r[1] * h, vx0 + r[2] * w, vy1 - r[3] * h];
  const [a, b] = vp.convertToViewportPoint(pdf[0], pdf[1]);
  const [c, d] = vp.convertToViewportPoint(pdf[2], pdf[3]);
  return [Math.min(a, c), Math.min(b, d), Math.abs(c - a), Math.abs(d - b)];
}

/** 合併同一行上相鄰的矩形，減少標記數量。 */
export function mergeRects(rects: Rect[]): Rect[] {
  const sorted = [...rects].sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  const out: Rect[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - r[1]) < 0.004 && Math.abs(last[3] - r[3]) < 0.004 && r[0] <= last[2] + 0.01) {
      last[2] = Math.max(last[2], r[2]);
    } else {
      out.push([...r] as Rect);
    }
  }
  return out;
}

export function isWordLike(s: string): boolean {
  const t = s.trim();
  return t.length > 0 && t.length <= 60 && t.split(/\s+/).length <= 4;
}
