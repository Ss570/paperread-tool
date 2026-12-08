import { useEffect, useRef, useState } from "react";
import { TextLayer, type PDFDocumentProxy, type PageViewport, type RenderTask } from "pdfjs-dist";
import { buildPageText, locateOffset, mergeRects, normToViewportRect, viewportRectToNorm, type PageTextMap, type Rect } from "./geometry";

export interface PageEntry {
  pageIndex: number;
  container: HTMLDivElement;
  textDivs: HTMLElement[];
  map: PageTextMap;
  viewport: PageViewport;
  rotation: number;
}

export type Registry = Map<number, PageEntry>;

export interface Mark {
  key: string;
  rects: Rect[];
  kind: "anchor" | "focus" | "candidate" | "selection" | "citation" | "citation-target";
  label?: string;
  interactive?: boolean;
  title?: string;
  hoverTitle?: string;
  appearance?: "plain" | "created" | "linked" | "published";
  published?: boolean;
}

/** 由頁面偏移建立 DOM Range（文字圖層必須已渲染）。 */
export function rangeFromOffsets(e: PageEntry, start: number, end: number): Range | null {
  const a = locateOffset(e.map, start);
  const b = locateOffset(e.map, end, true);
  if (!a || !b) return null;
  const n0 = e.textDivs[a[0]]?.firstChild;
  const n1 = e.textDivs[b[0]]?.firstChild;
  if (!n0 || !n1) return null;
  const r = document.createRange();
  r.setStart(n0, a[1]);
  r.setEnd(n1, b[1]);
  return r;
}

/** 由頁面偏移計算正規化矩形（未旋轉頁面座標，縮放/旋轉無關）。 */
export function rectsFromOffsets(e: PageEntry, start: number, end: number): Rect[] {
  const r = rangeFromOffsets(e, start, end);
  if (!r) return [];
  const box = e.container.getBoundingClientRect();
  const out: Rect[] = [];
  for (const cr of Array.from(r.getClientRects())) {
    const left = Math.max(0, cr.left - box.left);
    const top = Math.max(0, cr.top - box.top);
    const right = Math.min(e.viewport.width, cr.right - box.left);
    const bottom = Math.min(e.viewport.height, cr.bottom - box.top);
    if (right - left < 0.5 || bottom - top < 0.5) continue;
    out.push(viewportRectToNorm(e.viewport, left, top, right, bottom));
  }
  return mergeRects(out);
}

interface Props {
  doc: PDFDocumentProxy;
  pageIndex: number;
  scale: number;
  rotation: number;
  registry: Registry;
  marks: Mark[];
  onRendered: (pageIndex: number) => void;
  onActivate: (keys: string[]) => void;
}

export function PdfPage({ doc, pageIndex, scale, rotation, registry, marks, onRendered, onActivate }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ id: number; x: number; y: number; dragged: boolean; keys: string[] } | null>(null);
  const [hover, setHover] = useState<{ viewport: PageViewport; label: string } | null>(null);
  const [vp, setVp] = useState<PageViewport | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | undefined;
    let textLayer: TextLayer | undefined;
    (async () => {
      const page = await doc.getPage(pageIndex + 1);
      if (cancelled) return;
      const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
      const canvas = canvasRef.current!;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      renderTask = page.render({
        canvas, viewport, transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0],
      });
      await renderTask.promise;
      if (cancelled) return;
      const tc = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
      if (cancelled) return;
      const tl = textRef.current!;
      tl.replaceChildren();
      // PDF.js measures generic fonts in a canvas using the PDF language.
      // Match that language in the DOM, including PDFs with no language set.
      tl.lang = tc.lang ?? "";
      tl.style.setProperty("--total-scale-factor", String(viewport.scale * viewport.userUnit));
      textLayer = new TextLayer({ textContentSource: tc, container: tl, viewport });
      await textLayer.render();
      if (cancelled) return;
      const map = buildPageText(tc.items as { str?: string; hasEOL?: boolean }[]);
      // Canvas and DOM can still shape a run differently. Use its actual DOM
      // width before transforms to fit it to the advance reported by the PDF.
      const items = tc.items.filter((item) => "str" in item);
      const minFontScale = Number(tl.style.getPropertyValue("--min-font-size"));
      const scales = textLayer.textDivs.map((div, i) => {
        const item = items[i];
        if (!div.isConnected || !div.style.getPropertyValue("--scale-x")) return null;
        const width = parseFloat(getComputedStyle(div).width);
        const advance = tc.styles[item.fontName].vertical ? item.height : item.width;
        return width > 0 ? advance * viewport.scale * viewport.userUnit * minFontScale / width : null;
      });
      textLayer.textDivs.forEach((div, i) => {
        const correction = scales[i];
        if (correction && Number.isFinite(correction)) div.style.setProperty("--scale-x", String(correction));
        div.dataset.item = String(i);
      });
      registry.set(pageIndex, { pageIndex, container: containerRef.current!, textDivs: textLayer.textDivs, map, viewport, rotation });
      setVp(viewport);
      onRendered(pageIndex);
    })().catch((err) => { if (!cancelled) console.error(err); });
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
      registry.delete(pageIndex);
    };
  }, [doc, pageIndex, scale, rotation]); // eslint-disable-line react-hooks/exhaustive-deps

  const drawn = vp ? marks.map((mark) => ({
    mark, rects: mark.rects.map((rect) => normToViewportRect(vp, rect)),
  })) : [];

  function hits(clientX: number, clientY: number) {
    const box = containerRef.current!.getBoundingClientRect();
    const x = clientX - box.left;
    const y = clientY - box.top;
    if (!vp || vp.scale !== scale || x < 0 || y < 0 || x >= box.width || y >= box.height) return [];
    return drawn.filter(({ mark, rects }) => mark.interactive && rects.some(([left, top, width, height]) =>
      x >= left && x < left + width && y >= top && y < top + height)).map(({ mark }) => mark);
  }

  function checkDrag(clientX: number, clientY: number, pointerId: number) {
    if (press.current?.id === pointerId && Math.hypot(clientX - press.current.x, clientY - press.current.y) > 4) {
      press.current.dragged = true;
    }
  }

  const hoverLabel = hover?.viewport === vp && vp?.scale === scale ? hover?.label : undefined;

  return (
    <div
      ref={containerRef}
      className="pdf-page"
      data-page-index={pageIndex}
      data-anchor-hover={hoverLabel || undefined}
      title={hoverLabel}
      onPointerDown={(event) => {
        press.current = event.isPrimary && event.button === 0 && !(event.target as Element).closest("button")
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false,
              keys: hits(event.clientX, event.clientY).map((mark) => mark.key) } : null;
      }}
      onPointerMove={(event) => {
        checkDrag(event.clientX, event.clientY, event.pointerId);
        const label = !event.buttons && !(event.target as Element).closest("button")
          ? hits(event.clientX, event.clientY).map((mark) => mark.hoverTitle || mark.label).join(" / ") : "";
        setHover((old) => {
          if (!label || !vp) return null;
          return old?.label === label && old.viewport === vp ? old : { viewport: vp, label };
        });
      }}
      onPointerUp={(event) => checkDrag(event.clientX, event.clientY, event.pointerId)}
      onPointerCancel={() => { press.current = null; }}
      onPointerLeave={() => {
        setHover(null);
        if (press.current) press.current.dragged = true;
      }}
      onClick={(event) => {
        const start = press.current;
        press.current = null;
        if (!start || start.dragged || event.detail !== 1 || (event.target as Element).closest("button")
            || window.getSelection()?.isCollapsed === false) return;
        const hit = hits(event.clientX, event.clientY).map((mark) => mark.key).filter((key) => start.keys.includes(key));
        if (hit.length) onActivate(hit);
      }}
      style={{
        width: vp?.width, height: vp?.height,
        ["--scale-factor" as string]: scale, ["--total-scale-factor" as string]: scale,
        ["--scale-round-x" as string]: "1px", ["--scale-round-y" as string]: "1px",
      }}
    >
      <canvas ref={canvasRef} />
      <div className="hl-layer">
        {drawn.map(({ mark: m, rects }) => rects.map(([l, t, w, h], i) => {
          return <div key={`${m.key}-${i}`} className={`hl hl-${m.kind} ${m.appearance ? `mark-${m.appearance}` : ""}`} data-mark={m.key}
                      style={{ left: l, top: t, width: w, height: h }} />;
        }))}
      </div>
      <div ref={textRef} className="textLayer" />
      <div className="margin-layer">
        {/* 引用標籤直接點文字跳轉，不需要在邊界重複一顆按鈕。 */}
        {drawn.filter(({ mark, rects }) => mark.interactive && rects.length && mark.kind !== "citation").map(({ mark: m, rects }) => {
          const [, t] = rects[0];
          return (
            <button key={m.key} className={`margin-btn margin-${m.kind} ${m.appearance ? `mark-${m.appearance}` : ""}`} style={{ top: t }} onClick={() => onActivate([m.key])}
                    title={m.title} aria-label={m.title ?? m.label} data-published={m.published || undefined} data-mark-btn={m.key}>
              {m.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
