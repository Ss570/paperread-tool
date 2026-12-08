import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { buildPageText, trimOffsets, type Rect } from "./geometry";
import type { ReadingPosition } from "../api";
import { PdfPage, rangeFromOffsets, rectsFromOffsets, type Mark, type Registry } from "./PdfPage";
import { buildCitationIndex, type CitationTarget } from "./citations";

GlobalWorkerOptions.workerSrc = workerUrl;

export const EXTRACTOR = "pdfjs-dist@6/textContent+EOL";

export interface Selection {
  pageIndex: number; start: number; end: number; sourceStart: number; sourceEnd: number; quote: string; rects: Rect[];
  x: number; y: number; top: number;
}

export interface Focus { pageIndex: number; start: number; end: number; quote?: string; rects?: Rect[]; nonce: number }

export interface ZoomPoint {
  pageIndex: number;
  pdfX: number;
  pdfY: number;
  clientX: number;
  clientY: number;
}

export type ReadingTarget = ReadingPosition & { nonce: number; point?: ZoomPoint };

interface PanGesture {
  pointerId: number;
  x: number;
  y: number;
  left: number;
  top: number;
  moved: boolean;
}

export interface MarkSpec {
  key: string; pageIndex: number; rects: Rect[]; start: number; end: number;
  kind: Mark["kind"]; utf16?: boolean; appearance?: Mark["appearance"]; published?: boolean; quote?: string; label?: string; title?: string; hoverTitle?: string; interactive?: boolean;
  /** 沒有儲存的矩形時，以偏移計算後回呼（換版自動定位的錨點）。 */
  onGeometry?: (rects: Rect[]) => void;
}

interface Props {
  fileUrl: string;
  scale: number;
  rotation: number;
  marks: MarkSpec[];
  focus: Focus | null;
  target: ReadingTarget | null;
  onWheelZoom: (direction: number, point: ZoomPoint) => boolean;
  onActivate: (keys: string[]) => void;
  onPosition: (position: ReadingPosition) => void;
  onTextAvailability: (hasText: boolean) => void;
  onSelection: (s: Selection | null) => void;
  onEmptySelection: () => void;
  onDocument?: (doc: PDFDocumentProxy) => void;
}

/** 逐頁抽取頁面文字（與文字圖層同一份 textContent 規則）。 */
export async function extractText(doc: PDFDocumentProxy) {
  const pages = [];
  for (let i = 0; i < doc.numPages; i++) {
    const page = await doc.getPage(i + 1);
    const tc = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
    pages.push({ page_index: i, text: buildPageText(tc.items as { str?: string; hasEOL?: boolean }[]).text });
  }
  return pages;
}

export function Reader({ fileUrl, scale, rotation, marks, focus, target, onWheelZoom, onActivate, onPosition, onTextAvailability, onSelection, onEmptySelection, onDocument }: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const registry = useRef<Registry>(new Map());
  const [renderTick, setRenderTick] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const lastTarget = useRef<number | undefined>(undefined);
  const lastFocus = useRef<number | undefined>(undefined);
  const pendingZoom = useRef<{ point: ZoomPoint; x: number; y: number } | null>(null);
  const pan = useRef<PanGesture | null>(null);
  const suppressClick = useRef(false);
  const [grabbing, setGrabbing] = useState(false);
  const ready = useCallback(() => doc && registry.current.size === doc.numPages
    && [...registry.current.values()].every((entry) => entry.viewport.scale === scale && entry.rotation === rotation),
  [doc, scale, rotation]);
  const scrolled = useCallback(() => {
    const node = scroller.current;
    if (!node || !ready()) return;
    const top = node.getBoundingClientRect().top + 16;
    const entries = [...registry.current.values()].sort((a, b) => a.pageIndex - b.pageIndex);
    const entry = entries.find((p) => p.container.getBoundingClientRect().bottom > top) ?? entries.at(-1);
    if (!entry) return;
    const rect = entry.container.getBoundingClientRect();
    onPosition({ page_index: entry.pageIndex, scroll_offset: Math.max(0, Math.min(1, (top - rect.top) / rect.height)) });
  }, [ready, onPosition]);

  const finishPan = useCallback((cancelled: boolean, pointerId?: number) => {
    const gesture = pan.current;
    if (!gesture || (pointerId !== undefined && gesture.pointerId !== pointerId)) return;
    pan.current = null;
    suppressClick.current ||= cancelled || gesture.moved;
    const node = scroller.current;
    if (node?.hasPointerCapture(gesture.pointerId)) node.releasePointerCapture(gesture.pointerId);
    setGrabbing(false);
  }, []);

  useEffect(() => {
    const release = (event: globalThis.PointerEvent) => finishPan(false, event.pointerId);
    const cancel = (event: globalThis.PointerEvent) => finishPan(true, event.pointerId);
    const blur = () => finishPan(true);
    const visibility = () => { if (document.hidden) blur(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") blur(); };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", escape);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", escape);
      document.removeEventListener("visibilitychange", visibility);
      blur();
    };
  }, [finishPan]);

  // 手形／選字已合併：有文字的地方維持原生選取，其餘空白處才抓移。
  function isOverSelectableText(target: Element) {
    const span = target.closest(".textLayer span, .textLayer br");
    return !!span?.textContent?.trim();
  }

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    const target = event.target as Element;
    if (target.closest("button, a, input") || isOverSelectableText(target)) return;
    const node = event.currentTarget;
    // A scroll bar lives outside the scrollport. Leave its native interaction enabled.
    const bounds = node.getBoundingClientRect();
    if (event.clientX >= bounds.left + node.clientWidth || event.clientY >= bounds.top + node.clientHeight) return;
    pan.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: node.scrollLeft, top: node.scrollTop, moved: false };
    setGrabbing(true);
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const gesture = pan.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (!(event.buttons & 1)) { finishPan(true); return; }
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    const node = event.currentTarget;
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) <= 4) return;
      gesture.moved = true;
      node.setPointerCapture(event.pointerId);
    }
    node.scrollTo(gesture.left - dx, gesture.top - dy);
  }

  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setError(null);
    // 未內嵌的標準字型由 PDF.js 的本機資源提供。
    const task = getDocument({ url: fileUrl, standardFontDataUrl: "/pdfjs/standard_fonts/", cMapUrl: "/pdfjs/cmaps/", cMapPacked: true, useSystemFonts: false });
    task.promise.then((d) => {
      if (cancelled) return;
      setDoc(d);
      onDocument?.(d);
    }, (e) => !cancelled && setError(String(e)));
    return () => { cancelled = true; task.destroy(); };
  }, [fileUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const node = scroller.current;
    if (!node || !doc) return;
    const zoomAtPointer = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (!event.deltaY) return;
      const { clientX, clientY } = event;
      const pending = pendingZoom.current;
      let point: ZoomPoint | undefined;
      if (pending && Math.abs(clientX - pending.x) < 1 && Math.abs(clientY - pending.y) < 1) {
        // Fast wheel events keep the same PDF point while a new viewport renders.
        point = pending.point;
      } else {
        const area = node.getBoundingClientRect();
        let distance = Infinity;
        for (const entry of registry.current.values()) {
          const box = entry.container.getBoundingClientRect();
          if (box.bottom <= area.top || box.top >= area.bottom) continue;
          const x = Math.max(box.left, Math.min(box.right, clientX));
          const y = Math.max(box.top, Math.min(box.bottom, clientY));
          const gap = Math.hypot(x - clientX, y - clientY);
          if (gap >= distance) continue;
          distance = gap;
          const [pdfX, pdfY] = entry.viewport.convertToPdfPoint(x - box.left, y - box.top);
          point = { pageIndex: entry.pageIndex, pdfX, pdfY, clientX: x, clientY: y };
        }
      }
      if (point && onWheelZoom(event.deltaY < 0 ? 1 : -1, point)) {
        pendingZoom.current = { point, x: clientX, y: clientY };
      }
    };
    node.addEventListener("wheel", zoomAtPointer, { passive: false });
    return () => node.removeEventListener("wheel", zoomAtPointer);
  }, [doc, onWheelZoom]);

  const onRendered = useCallback(() => setRenderTick((t) => t + 1), []);

  // 頁面比閱讀區寬而橫向捲動時，頁邊標記會被捲出可視範圍。
  // 依目前可視左緣計算每頁的 --margin-pin，讓標記貼齊閱讀區左緣而不被切掉。
  const pinMargins = useCallback(() => {
    const node = scroller.current;
    if (!node) return;
    const left = node.getBoundingClientRect().left + node.clientLeft;
    for (const page of node.querySelectorAll<HTMLElement>(".pdf-page")) {
      // margin-layer 位於頁面左緣 -8px；標記至少留 4px 與閱讀區左緣的間距
      page.style.setProperty("--margin-pin", `${Math.round(left + 4 - (page.getBoundingClientRect().left - 8))}px`);
    }
  }, []);
  useLayoutEffect(pinMargins);
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver(pinMargins);
    observer.observe(node);
    node.addEventListener("scroll", pinMargins, { passive: true });
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", pinMargins);
    };
  }, [doc, pinMargins]);

  // 內文數字引用（如 [12]）點擊後跳到文末對應的參考文獻條目。全部頁面渲染完成後才能掃描到完整文字。
  const citationIndex = useMemo(() => {
    if (!doc || registry.current.size !== doc.numPages) return { marks: [], targets: new Map<number, CitationTarget>() };
    const pages = [...registry.current.values()].sort((a, b) => a.pageIndex - b.pageIndex)
      .map((e) => ({ pageIndex: e.pageIndex, text: e.map.text }));
    return buildCitationIndex(pages);
  }, [doc, renderTick]);

  const citationLookup = useMemo(() => {
    const map = new Map<string, CitationTarget>();
    for (const m of citationIndex.marks) {
      const t = citationIndex.targets.get(m.number);
      if (t) map.set(m.key, t);
    }
    return map;
  }, [citationIndex]);

  const [citationJump, setCitationJump] = useState<(CitationTarget & { nonce: number }) | null>(null);
  const lastCitationJump = useRef<number | undefined>(undefined);

  const handleActivate = useCallback((keys: string[]) => {
    const forwarded: string[] = [];
    for (const key of keys) {
      const t = citationLookup.get(key);
      if (t) setCitationJump({ ...t, nonce: performance.now() });
      else forwarded.push(key);
    }
    if (forwarded.length) onActivate(forwarded);
  }, [citationLookup, onActivate]);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !doc || !citationJump || !ready() || lastCitationJump.current === citationJump.nonce) return;
    const entry = registry.current.get(citationJump.pageIndex);
    if (!entry) return;
    lastCitationJump.current = citationJump.nonce;
    const mark = entry.container.querySelector('[data-mark="citation-target"]');
    (mark ?? entry.container).scrollIntoView({ block: "center", inline: "nearest" });
    scrolled();
  }, [doc, citationJump, renderTick, ready, scrolled]);

  // 合併外部標記（錨點／聚焦／選取）與內部計算出的引用標記。
  const allMarks = useMemo(() => {
    const list: MarkSpec[] = [...marks, ...citationIndex.marks.map((m) => ({
      key: m.key, pageIndex: m.pageIndex, rects: [], start: m.start, end: m.end,
      kind: "citation" as const, interactive: true, hoverTitle: `跳到參考文獻 [${m.number}]`,
    }))];
    if (citationJump) {
      list.push({ key: "citation-target", pageIndex: citationJump.pageIndex, rects: [],
        start: citationJump.start, end: citationJump.end, kind: "citation-target" });
    }
    return list;
  }, [marks, citationIndex, citationJump]);

  // 沒有矩形的標記：在頁面渲染後以偏移計算
  const resolved = useMemo(() => {
    const out = new Map<number, Mark[]>();
    const missingGeometry: { save: (rects: Rect[]) => void; rects: Rect[] }[] = [];
    for (const m of allMarks) {
      const e = registry.current.get(m.pageIndex);
      // 舊資料可能由修正前的文字層取框。偏移與引文相符時，以目前的文字層重畫。
      const chars = e && !m.utf16 && /[\uD800-\uDBFF]/.test(e.map.text) ? Array.from(e.map.text) : null;
      const start = chars ? chars.slice(0, m.start).join("").length : m.start;
      const end = chars ? start + chars.slice(m.start, m.end).join("").length : m.end;
      const canResolve = e && (!m.rects.length || m.quote === undefined || e.map.text.slice(start, end) === m.quote);
      const measured = canResolve ? rectsFromOffsets(e, start, end) : [];
      const rects = measured.length ? measured : m.rects;
      if (!m.rects.length && measured.length && m.onGeometry) {
        missingGeometry.push({ save: m.onGeometry, rects: measured });
      }
      const list = out.get(m.pageIndex) ?? [];
      list.push({ key: m.key, rects, kind: m.kind, label: m.label, title: m.title, hoverTitle: m.hoverTitle, appearance: m.appearance, published: m.published, interactive: m.interactive });
      out.set(m.pageIndex, list);
    }
    return { pages: out, missingGeometry };
  }, [allMarks, renderTick]);

  useEffect(() => {
    for (const { save, rects } of resolved.missingGeometry) save(rects);
  }, [resolved]);

  useEffect(() => {
    if (!doc || registry.current.size !== doc.numPages) return;
    onTextAvailability([...registry.current.values()].some((p) => p.map.text.trim()));
  }, [doc, renderTick, onTextAvailability]);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !doc || !ready()) return;
    if (focus && lastFocus.current !== focus.nonce) {
      const entry = registry.current.get(focus.pageIndex);
      if (!entry) return;
      lastFocus.current = focus.nonce;
      pendingZoom.current = null;
      lastTarget.current = target?.nonce;
      const mark = entry.container.querySelector('[data-mark="focus"]');
      (mark ?? entry.container).scrollIntoView({ block: "center", inline: "nearest" });
      scrolled();
    } else if (target && lastTarget.current !== target.nonce) {
      const index = target.point?.pageIndex ?? Math.min(target.page_index, doc.numPages - 1);
      const entry = registry.current.get(index);
      if (!entry) return;
      lastTarget.current = target.nonce;
      const rect = entry.container.getBoundingClientRect();
      if (target.point) {
        const { pdfX, pdfY, clientX, clientY } = target.point;
        const [x, y] = entry.viewport.convertToViewportPoint(pdfX, pdfY);
        node.scrollTo(node.scrollLeft + rect.left + x - clientX, node.scrollTop + rect.top + y - clientY);
      } else {
        node.scrollTop += rect.top - node.getBoundingClientRect().top - 16 + target.scroll_offset * rect.height;
      }
      pendingZoom.current = null;
      scrolled();
    }
  }, [doc, focus, target, renderTick, ready, scrolled]);

  const handleMouseUp = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { onSelection(null); return; }
    const range = sel.getRangeAt(0);
    for (const e of [...registry.current.values()].sort((a, b) => a.pageIndex - b.pageIndex)) {
      let first = -1, last = -1;
      e.textDivs.forEach((d, i) => {
        const n = d.firstChild;
        if (n && d.isConnected && range.intersectsNode(n)) { if (first < 0) first = i; last = i; }
      });
      if (first < 0) continue;
      const n0 = e.textDivs[first].firstChild, n1 = e.textDivs[last].firstChild;
      let start = e.map.starts[first] + (range.startContainer === n0 ? range.startOffset : 0);
      let end = e.map.starts[last] + (range.endContainer === n1 ? range.endOffset : e.map.lengths[last]);
      [start, end] = trimOffsets(e.map.text, start, end);
      if (end <= start) break;
      const box = range.getBoundingClientRect();
      onSelection({
        pageIndex: e.pageIndex, start, end, quote: e.map.text.slice(start, end),
        sourceStart: Array.from(e.map.text.slice(0, start)).length,
        sourceEnd: Array.from(e.map.text.slice(0, end)).length,
        rects: rectsFromOffsets(e, start, end), x: box.left + box.width / 2, y: box.bottom, top: box.top,
      });
      return;
    }
    onSelection(null);
    onEmptySelection();
  }, [onSelection, onEmptySelection]);

  // 供端到端測試讀取頁面文字（不影響功能）
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__paperread = {
      pageText: (i: number) => registry.current.get(i)?.map.text ?? null,
      rendered: () => registry.current.size,
      /** 某字元在螢幕上的矩形，讓測試把滑鼠移到正確位置做真實拖曳選取。 */
      charBox: (i: number, offset: number, reveal = false) => {
        const e = registry.current.get(i);
        const r = e && rangeFromOffsets(e, offset, offset + 1);
        if (!r) return null;
        if (reveal) (r.startContainer.parentElement as HTMLElement).scrollIntoView({ block: "center" });
        const b = r.getBoundingClientRect();
        return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      },
    };
  }, []);

  if (error) return <div className="reader-error">PDF 載入失敗：{error}</div>;
  if (!doc) return <div className="reader-loading">載入 PDF…</div>;
  return (
    <div className="reader-scroll" ref={scroller} data-grabbing={grabbing || undefined}
         onPointerDownCapture={startPan} onPointerMoveCapture={movePan}
         onLostPointerCapture={(e) => finishPan(true, e.pointerId)}
         onClickCapture={(e) => {
           if (e.detail && suppressClick.current) {
             e.preventDefault();
             e.stopPropagation();
           }
         }}
         onMouseUp={handleMouseUp} onScroll={scrolled}
         tabIndex={0} aria-label="PDF 閱讀區"
         onKeyUp={(e) => { if (e.shiftKey && e.key.startsWith("Arrow")) handleMouseUp(); }}
         onMouseDown={(e) => { if (e.detail === 1) onSelection(null); }}>
      {Array.from({ length: doc.numPages }, (_, i) => (
        <PdfPage key={i} doc={doc} pageIndex={i} scale={scale} rotation={rotation} registry={registry.current}
                 marks={resolved.pages.get(i) ?? []} onRendered={onRendered} onActivate={handleActivate} />
      ))}
    </div>
  );
}
