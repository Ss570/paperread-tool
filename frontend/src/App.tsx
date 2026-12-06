import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { api, type Anchor, type CardSummary, type Health, type Paper, type ReadingPosition, type ReadingState, type Vocabulary, type Source, type Version } from "./api";
import { Splitter } from "./components/Splitter";
import { KnowledgeGraph } from "./components/KnowledgeGraph";
import { LookupPanel } from "./components/LookupPanel";
import { PaperSearch } from "./components/PaperSearch";
import { useStored } from "./workspaceState";
import { CodexStatus } from "./components/CodexStatus";
import { CardPanel, type MessageFocus } from "./components/CardPanel";
import { isWordLike, type Rect } from "./pdf/geometry";
import { EXTRACTOR, extractText, Reader, type Focus, type MarkSpec, type ReaderTool, type ReadingTarget, type Selection, type ZoomPoint } from "./pdf/Reader";

type Panel =
  | { kind: "none" }
  | { kind: "card"; cardId: string; focus?: MessageFocus | null; summaryRequest?: number }
  | { kind: "blank-card" }
  | { kind: "graph" }
  | { kind: "paper-search" }
  | { kind: "anchor-cards"; cards: Anchor["cards"] }
  | { kind: "lookup" | "translate"; source: ReturnType<typeof selectedAnchor>; nonce: number }
  | { kind: "new-card" | "link-card"; sel: Selection };

interface PaperWorkspace { tabs: string[]; activeCard: string | null; graph?: boolean }

function stepZoom(zoom: number, direction: number) {
  return Math.max(0.5, Math.min(3, Number((zoom + direction * 0.2).toFixed(2))));
}

function selectedAnchor(version: Version, selection: Selection) {
  return { version_id: version.id, page_index: selection.pageIndex, start: selection.sourceStart,
    end: selection.sourceEnd, quote: selection.quote, rects: selection.rects };
}

export default function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [papers, setPapers] = useState<Paper[]>([]);
  const [paperToDelete, setPaperToDelete] = useState<Paper | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deletingPaper, setDeletingPaper] = useState(false);
  const paperDialog = useRef<HTMLDialogElement>(null);
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [version, setVersion] = useState<Version | null>(null);
  const [anchors, setAnchors] = useState<Anchor[]>([]);
  const [tool, setTool] = useState<ReaderTool>("hand");
  const [scale, setScale] = useState(1.1);
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const [layout, setLayout] = useStored("paperread-layout-v2", { left: 0.16, right: 0.4, library: true, workspace: true });
  const [narrowLibrary, setNarrowLibrary] = useState(false);
  const [narrowWorkspace, setNarrowWorkspace] = useState(false);
  const [section, setSection] = useState<"papers" | "cards" | "dictionary" | "graph">("papers");
  const [search, setSearch] = useState("");
  const [vocabulary, setVocabulary] = useState<Vocabulary[]>([]);
  const [readingIds, setReadingIds] = useState<string[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [pageEntry, setPageEntry] = useState("1");
  const [totalPages, setTotalPages] = useState(0);
  const [hasText, setHasText] = useState(true);
  const [target, setTarget] = useState<ReadingTarget | null>(null);
  const readings = useRef(new Map<string, ReadingState>());
  const currentReading = useRef<ReadingState | null>(null);
  const savedReading = useRef("");
  const saveTimer = useRef<number | undefined>(undefined);
  const toolbar = useRef<HTMLDivElement>(null);
  const closeSelection = useCallback(() => { window.getSelection()?.removeAllRanges(); setSel(null); }, []);
  const [toolbarPosition, setToolbarPosition] = useState({ left: 0, top: 0 });
  const [rotation, setRotation] = useState(0);
  const [sel, setSel] = useState<Selection | null>(null);
  const [legacyTabs] = useStored<string[]>("paperread-card-tabs", []);
  const [legacyActiveCard] = useStored<string | null>("paperread-active-card", null);
  const [workspaces, setWorkspaces] = useStored<Record<string, PaperWorkspace>>("paperread-paper-workspaces", {});
  const [panelOverride, setPanelOverride] = useState<Panel | null>(null);
  const workspace = useRef<HTMLElement>(null);
  const [scrolls, setScrolls] = useStored<Record<string, number>>("paperread-card-scroll", {});
  const [focus, setFocus] = useState<Focus | null>(null);
  const [status, setStatus] = useState<string>("");
  const [refreshKey, setRefreshKey] = useState(0);
  const activeVersion = useRef<string | null>(null);
  const activePaper = useRef("");
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const geometryDone = useRef(new Set<string>());

  const paperId = version?.paper_id ?? "";
  const scopedCards = useMemo(() => cards.filter((card) =>
    paperId ? card.paper_ids.includes(paperId) : card.paper_ids.length === 0), [cards, paperId]);
  const savedWorkspace: PaperWorkspace = workspaces[paperId] ?? { tabs: legacyTabs, activeCard: legacyActiveCard };
  const tabs = savedWorkspace.tabs.filter((id) => scopedCards.some((card) => card.id === id));
  const activeCard = tabs.find((id) => id === savedWorkspace.activeCard) ?? null;
  const panel: Panel = panelOverride ?? (savedWorkspace.graph ? { kind: "graph" }
    : activeCard ? { kind: "card", cardId: activeCard }
    : section === "graph" ? { kind: "graph" } : { kind: "none" });
  const setPanel = useCallback((next: Panel) => {
    if (activePaper.current === paperId) setPanelOverride(next);
  }, [paperId]);

  const reloadLists = useCallback(async () => {
    const [p, c] = await Promise.all([api.papers(), api.cards()]);
    setPapers(p);
    setCards(c);
  }, []);
  const reloadAnchors = useCallback(async (vid: string) => {
    const r = await api.anchors(vid);
    if (activeVersion.current !== vid) return;
    setAnchors(r.anchors);
  }, []);

  const flushReading = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    const reading = currentReading.current;
    if (!reading) return;
    const serialized = JSON.stringify(reading);
    if (savedReading.current === serialized) return;
    savedReading.current = serialized;
    api.saveReading(reading).catch(() => {
      if (savedReading.current === serialized) savedReading.current = "";
    });
  }, []);

  const remember = useCallback((position: ReadingPosition) => {
    if (!currentReading.current) return;
    const reading = { ...currentReading.current, ...position };
    currentReading.current = reading;
    readings.current.set(reading.version_id, reading);
    setPageIndex(reading.page_index);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flushReading, 180);
  }, [flushReading]);

  const openVersion = useCallback(async (v: Version, f?: Focus) => {
    if (activePaper.current !== v.paper_id) {
      activePaper.current = v.paper_id;
      setPanelOverride(null);
      setStatus("");
    }
    if (activeVersion.current !== v.id) {
      flushReading();
      activeVersion.current = v.id;
      docRef.current = null;
      setAnchors([]);
      setTotalPages(v.page_count ?? 0);
      setHasText(true);
      const reading = readings.current.get(v.id) ?? { version_id: v.id, page_index: 0, scroll_offset: 0, zoom: 1.1, rotation: 0 };
      currentReading.current = reading;
      setScale(reading.zoom);
      setRotation(reading.rotation);
      setPageIndex(reading.page_index);
      setTarget({ ...reading, nonce: performance.now() });
      setReadingIds((ids) => [v.id, ...ids.filter((id) => id !== v.id)]);
      flushReading();
    }
    setVersion(v);
    setNarrowLibrary(false);
    setSel(null);
    setFocus(f ?? null);
    history.replaceState(null, "", `?v=${v.id}`);
    await reloadAnchors(v.id);
  }, [reloadAnchors, flushReading]);

  const openUnassigned = useCallback(() => {
    flushReading();
    currentReading.current = null;
    activeVersion.current = null;
    activePaper.current = "";
    docRef.current = null;
    setVersion(null);
    setAnchors([]);
    setFocus(null);
    setSel(null);
    setHasText(true);
    setStatus("");
    setPanelOverride(null);
    history.replaceState(null, "", "?workspace=unassigned");
  }, [flushReading]);

  useEffect(() => {
    let active = true;
    api.health().then(setHealth).catch((e) => setStatus(String(e)));
    reloadLists().catch((e) => setStatus(String(e)));
    api.readingStates().then(async (states) => {
      if (!active || activeVersion.current) return;
      readings.current = new Map(states.map((item) => [item.version_id, item]));
      setReadingIds(states.map((s) => s.version_id));
      const params = new URLSearchParams(location.search);
      if (params.get("workspace") === "unassigned") return;
      const vid = params.get("v") ?? states[0]?.version_id;
      if (vid) {
        const v = await api.version(vid);
        if (active && !activeVersion.current) await openVersion(v);
      }
    }).catch((e) => setStatus(String(e)));
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    window.addEventListener("pagehide", flushReading);
    return () => {
      active = false;
      window.removeEventListener("resize", resize);
      window.removeEventListener("pagehide", flushReading);
      window.clearTimeout(saveTimer.current);
    };
  }, [flushReading, openVersion, reloadLists]);

  useEffect(() => setPageEntry(String(pageIndex + 1)), [pageIndex]);
  useEffect(() => {
    if (section === "dictionary") api.vocabulary().then(setVocabulary).catch((e) => setStatus(String(e)));
  }, [section]);

  // 在瀏覽器繪製前定位，避免工具列先閃現在左上角
  useLayoutEffect(() => {
    if (!sel) return;
    const rect = toolbar.current?.getBoundingClientRect();
    const width = rect?.width ?? 300;
    const height = rect?.height ?? 40;
    setToolbarPosition({ left: Math.max(8, Math.min(sel.x - width / 2, window.innerWidth - width - 8)),
      top: sel.y + height + 8 < window.innerHeight ? sel.y + 6 : Math.max(8, sel.top - height - 6) });
  }, [sel, viewportWidth]);

  useEffect(() => {
    if (!sel) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") closeSelection(); };
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Element && !toolbar.current?.contains(e.target) && !e.target.closest(".reader-scroll")) closeSelection();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
    };
  }, [sel, closeSelection, viewportWidth]);

  const changeView = useCallback((zoom: number, angle: number, point?: ZoomPoint) => {
    const current = currentReading.current;
    if (!current || (current.zoom === zoom && current.rotation === angle)) return false;
    currentReading.current = { ...current, zoom, rotation: angle };
    setScale(zoom);
    setRotation(angle);
    setFocus(null);
    if (point) closeSelection();
    setTarget({ page_index: current.page_index, scroll_offset: current.scroll_offset, nonce: performance.now(), point });
    remember({ page_index: current.page_index, scroll_offset: current.scroll_offset });
    return true;
  }, [closeSelection, remember]);

  const wheelZoom = useCallback((direction: number, point: ZoomPoint) => {
    const reading = currentReading.current;
    return reading ? changeView(stepZoom(reading.zoom, direction), reading.rotation, point) : false;
  }, [changeView]);

  function jumpPage(e: React.FormEvent) {
    e.preventDefault();
    const next = Number(pageEntry) - 1;
    if (!Number.isInteger(next) || next < 0 || next >= totalPages) { setPageEntry(String(pageIndex + 1)); return; }
    setFocus(null);
    setTarget({ page_index: next, scroll_offset: 0, nonce: performance.now() });
  }

  const parseCurrent = useCallback(async (doc: PDFDocumentProxy, v: Version, manual: boolean) => {
    setStatus("解析文字中…");
    const pages = await extractText(doc);
    const r = await api.parse(v.id, doc.numPages, pages, EXTRACTOR);
    if (activeVersion.current !== v.id) return;
    setVersion(r.version);
    const a = r.anchors;
    setStatus(manual
      ? `重新解析完成：${a.verified} 個錨點原位驗證通過、修正 ${a.repaired.length}、未解 ${a.unresolved.length}（第 ${r.version.parse_count} 次解析）`
      : "解析完成");
    await reloadAnchors(v.id);
    await reloadLists();
  }, [reloadAnchors, reloadLists]);

  const onDocument = useCallback((doc: PDFDocumentProxy) => {
    if (!version || activeVersion.current !== version.id) return;
    docRef.current = doc;
    setTotalPages(doc.numPages);
    if (version.parse_count === 0) parseCurrent(doc, version, false).catch((e) => setStatus(String(e)));
  }, [version, parseCurrent]);

  const paper = papers.find((p) => p.id === version?.paper_id);

  const revealWorkspace = useCallback(() => {
    setLayout((l) => l.workspace ? l : { ...l, workspace: true });
    setNarrowWorkspace(true);
  }, [setLayout]);

  const openScopedCard = useCallback((scope: string, cardId: string, f?: MessageFocus, summary = false) => {
    if (activePaper.current !== scope) return;
    setWorkspaces((previous) => {
      const existing = previous[scope]?.tabs ?? legacyTabs;
      return { ...previous, [scope]: {
        tabs: existing.includes(cardId) ? existing : [...existing, cardId], activeCard: cardId, graph: false,
      } };
    });
    revealWorkspace();
    setPanelOverride({ kind: "card", cardId, focus: f ?? null, summaryRequest: summary ? performance.now() : undefined });
  }, [legacyTabs, revealWorkspace, setWorkspaces]);

  const openCard = useCallback((cardId: string, f?: MessageFocus, summary = false) => {
    if (activePaper.current !== paperId) return;
    const card = cards.find((entry) => entry.id === cardId);
    const local = !card || (paperId ? card.paper_ids.includes(paperId) : card.paper_ids.length === 0);
    if (local) {
      openScopedCard(paperId, cardId, f, summary);
      return;
    }
    const target = papers.find((entry) => card.paper_ids.includes(entry.id));
    const targetVersion = target?.versions.at(-1);
    if (targetVersion) void openVersion(targetVersion).catch((error) => setStatus(String(error)));
    else openUnassigned();
    openScopedCard(targetVersion?.paper_id ?? "", cardId, f, summary);
  }, [cards, openScopedCard, openUnassigned, openVersion, paperId, papers]);

  const displayedCardId = panel.kind === "card" ? panel.cardId : null;
  useEffect(() => {
    if (workspace.current) workspace.current.scrollTop = displayedCardId ? scrolls[displayedCardId] ?? 0 : 0;
  }, [displayedCardId, paperId]); // eslint-disable-line react-hooks/exhaustive-deps
  function closeCard(id: string) {
    const next = tabs.filter((tab) => tab !== id);
    const replacement = id === activeCard ? next[Math.max(0, tabs.indexOf(id) - 1)] ?? null : activeCard;
    setWorkspaces((previous) => ({
      ...previous, [paperId]: { ...previous[paperId], tabs: next, activeCard: replacement },
    }));
    if (id === displayedCardId) setPanelOverride(null);
  }

  function cardDeleted(id: string) {
    closeCard(id);
    setWorkspaces((previous) => Object.fromEntries(Object.entries(previous).map(([scope, state]) => [scope, {
      ...state, tabs: state.tabs.filter((tab) => tab !== id), activeCard: state.activeCard === id ? null : state.activeCard,
    }])));
    setCards((items) => items.filter((card) => card.id !== id));
    setAnchors((items) => items.map((anchor) => ({ ...anchor, cards: anchor.cards.filter((card) => card.card_id !== id) })));
    setScrolls(({ [id]: _removed, ...rest }) => rest);
    try {
      for (const key of ["composer", "message-scroll", "drafts", "card-section", "discussion-thread"]) {
        localStorage.removeItem(`paperread-${key}:${id}`);
      }
    } catch { /* browser storage unavailable */ }
  }

  const openSource = useCallback(async (s: Source) => {
    const v = await api.version(s.version_id);
    if (activePaper.current !== paperId) return;
    const f: Focus = { pageIndex: s.page_index, start: s.start_offset, end: s.end_offset, quote: s.quote, rects: s.rects, nonce: Date.now() };
    if (version?.id === v.id) setFocus(f);
    else {
      const opening = openVersion(v, f);
      if (displayedCardId && v.paper_id !== paperId) openScopedCard(v.paper_id, displayedCardId);
      await opening;
    }
  }, [version, openVersion, openScopedCard, paperId, displayedCardId]);

  const activateAnchors = useCallback((keys: string[]) => {
    const matches = anchors.filter((a) => keys.includes(a.id));
    const cards = [...new Map(matches.flatMap((a) => a.cards).map((c) => [c.card_id, c])).values()];
    if (cards.length === 1) openCard(cards[0].card_id, undefined, true);
    else if (cards.length > 1) {
      revealWorkspace();
      setPanel({ kind: "anchor-cards", cards });
    }
  }, [anchors, openCard, revealWorkspace]);

  const marks: MarkSpec[] = useMemo(() => {
    const out: MarkSpec[] = anchors.filter((a) => a.cards.length || a.in_vocabulary).map((a) => {
      const c = a.cards[0];
      return {
        key: a.id, pageIndex: a.page_index, rects: a.rects, start: a.start_offset, end: a.end_offset, kind: "anchor",
        label: c ? `${c.title}${c.published_version ? ` v${c.published_version}` : ""}${a.cards.length > 1 ? ` +${a.cards.length - 1}` : ""}` : "詞條",
        appearance: c?.link_kind === "linked" ? "linked" : c?.published_version ? "published" : c ? "created" : "plain",
        published: !!c?.published_version,
        title: c ? `${c.title} · ${c.published_version ? `已發布 v${c.published_version}` : "尚未發布"} · ${a.quote}` : a.quote,
        quote: a.quote,
        interactive: !!c, hoverTitle: a.cards.map((card) => card.title).join(" / "),
        onGeometry: (rects: Rect[]) => {
          if (geometryDone.current.has(a.id)) return;
          geometryDone.current.add(a.id);
          api.putGeometry(a.id, rects).catch(() => geometryDone.current.delete(a.id));
        },
      };
    });
    if (focus) out.push({ key: "focus", pageIndex: focus.pageIndex, rects: focus.rects ?? [], start: focus.start, end: focus.end, quote: focus.quote, kind: "focus" });
    if (sel && (panel.kind === "new-card" || panel.kind === "link-card")) {
      out.push({ key: "selection", pageIndex: sel.pageIndex, rects: sel.rects, start: sel.start, end: sel.end, kind: "selection", utf16: true });
    }
    return out;
  }, [anchors, focus, panel, sel]);

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const r = await api.importPdf(file);
      await reloadLists();
      const opening = openVersion(r.version);
      setStatus(r.deduplicated ? "此 PDF 已匯入過，已開啟原有論文與標記。" : `已匯入 ${r.paper.title}`);
      await opening;
    } catch (e) { setStatus(String(e)); }
  };

  async function deletePaper() {
    if (!paperToDelete || deletingPaper) return;
    setDeletingPaper(true);
    setDeleteError("");
    const id = paperToDelete.id;
    const pdfIds = new Set(paperToDelete.versions.map((pdf) => pdf.id));
    try {
      const result = await api.deletePaper(id);
      const deletedCards = new Set(result.deleted_card_ids);
      if (activePaper.current === id) openUnassigned();
      for (const vid of pdfIds) readings.current.delete(vid);
      setReadingIds((items) => items.filter((vid) => !pdfIds.has(vid)));
      setPapers((items) => items.filter((entry) => entry.id !== id));
      setCards((items) => items.flatMap((card) => deletedCards.has(card.id) ? [] : [{
        ...card, paper_ids: card.paper_ids.filter((scope) => scope !== id),
      }]));
      setWorkspaces((previous) => Object.fromEntries(Object.entries(previous).filter(([scope]) => scope !== id)
        .map(([scope, state]) => [scope, {
          ...state, tabs: state.tabs.filter((cardId) => !deletedCards.has(cardId)),
          activeCard: state.activeCard && !deletedCards.has(state.activeCard) ? state.activeCard : null,
        }])));
      paperDialog.current?.close();
      setStatus(result.file_removed ? "已刪除論文。" : "已刪除論文記錄，暫時無法移除 PDF 檔案。");
      await Promise.all([reloadLists(), api.vocabulary().then(setVocabulary)]);
      setRefreshKey((key) => key + 1);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (paperDialog.current?.open) setDeleteError(message);
      else setStatus(message);
    } finally {
      setDeletingPaper(false);
    }
  }

  const filtered = (name: string) => name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  const allVersions = papers.flatMap((p) => p.versions);
  const overlayLibrary = viewportWidth < 850;
  const overlayWorkspace = viewportWidth < 660;
  const showLibrary = layout.library && !overlayLibrary;
  const showWorkspace = layout.workspace && !overlayWorkspace;
  const maxLeft = Math.max(160, viewportWidth - (showWorkspace ? 660 : 330));
  const leftWidth = showLibrary ? Math.round(Math.max(160, Math.min(maxLeft, viewportWidth * layout.left))) : 0;
  const maxRight = Math.max(320, viewportWidth - leftWidth - 334);
  const rightWidth = showWorkspace ? Math.round(Math.max(320, Math.min(maxRight, viewportWidth * layout.right))) : 0;
  const columns = `${leftWidth}px ${showLibrary ? 6 : 0}px minmax(0,1fr) ${showWorkspace ? 6 : 0}px ${rightWidth}px`;
  const libraryExpanded = overlayLibrary ? narrowLibrary : showLibrary;
  const workspaceExpanded = overlayWorkspace ? narrowWorkspace : showWorkspace;
  function showLookup(kind: "lookup" | "translate", v: Version, s: Selection) {
    revealWorkspace();
    setPanel({ kind, source: selectedAnchor(v, s), nonce: performance.now() });
  }
  const closePanel = () => activeCard ? openCard(activeCard) : setPanel({ kind: "none" });

  return (
    <div className="app" style={{ "--columns": columns } as CSSProperties}>
      <header className="topbar">
        <div className="brand">
          {/* 點 KG 圖標收合／展開書庫；圖標字樣由 CSS 繪製，按鈕文字與名稱仍是「收合書庫／展開書庫」 */}
          <button type="button" className="brand-mark" data-testid="toggle-library" aria-controls="paper-library"
            aria-expanded={libraryExpanded} aria-label={libraryExpanded ? "收合書庫" : "展開書庫"}
            title={libraryExpanded ? "收合書庫" : "展開書庫"}
            onClick={() => overlayLibrary ? setNarrowLibrary((open) => !open)
              : setLayout((l) => ({ ...l, library: !l.library }))}>
            <span className="sr-only">{libraryExpanded ? "收合書庫" : "展開書庫"}</span>
          </button>
          <strong>Knowledge Graph Paper Reader</strong>
        </div>
        <span className={`provider provider-${health?.provider}`} data-testid="provider"
          title={health ? (health.provider === "fake" ? "模型：替身（fake，非真實模型）" : `模型：${health.provider} · ${health.model}`) : undefined}>
          模型：{health ? (health.provider === "fake" ? "替身（fake，非真實模型）" : `${health.provider} · ${health.model}`) : "…"}
        </span>
        {health?.provider === "codex" && <CodexStatus />}
        {health && health.provider !== "fake" && <span className="muted topbar-note">外部模型會接收所選文字與必要的對話上下文</span>}
        <span className="spacer" />
        {version && (
          <div className="toolbar-group" aria-label="PDF 檢視">
            <div role="group" aria-label="PDF 操作工具" className="reader-tools segmented">
              {(["hand", "text"] as const).map((mode) => (
                <button key={mode} type="button" aria-pressed={tool === mode} onClick={() => {
                  if (tool !== mode) closeSelection();
                  setTool(mode);
                }}>{mode === "hand" ? "手形" : "選字"}</button>
              ))}
            </div>
            <div className="zoom-group">
              <button className="icon" onClick={() => changeView(stepZoom(scale, -1), rotation)} aria-label="縮小" data-testid="zoom-out">－</button>
              <span className="zoom-value" data-testid="zoom">{Math.round(scale * 100)}%</span>
              <button className="icon" onClick={() => changeView(stepZoom(scale, 1), rotation)} aria-label="放大" data-testid="zoom-in">＋</button>
            </div>
            <button className="ghost" onClick={() => changeView(scale, (rotation + 90) % 360)} data-testid="rotate" title="旋轉 90°"><ToolIcon name="rotate" /><span className="btn-label">旋轉</span> {rotation}°</button>
            <button className="ghost" onClick={() => docRef.current && parseCurrent(docRef.current, version, true)} data-testid="reparse" title="重新解析"><ToolIcon name="reparse" /><span className="btn-label">重新解析</span></button>
          </div>
        )}
        <div className="toolbar-group">
          <button className="ghost" data-testid="toggle-workspace" aria-controls="knowledge-workspace" aria-expanded={workspaceExpanded}
            onClick={() => overlayWorkspace ? setNarrowWorkspace((open) => !open)
              : setLayout((l) => ({ ...l, workspace: !l.workspace }))} title={workspaceExpanded ? "收合知識工作區" : "展開知識工作區"}><ToolIcon name="workspace" /><span className="btn-label">{workspaceExpanded ? "收合知識工作區" : "展開知識工作區"}</span></button>
          <a className="button" href="/api/backup/export" data-testid="export" title="匯出備份"><ToolIcon name="export" /><span className="btn-label">匯出備份</span></a>
        </div>
      </header>

      <aside id="paper-library" className={`library ${overlayLibrary ? "overlay-library" : ""}`}
        hidden={!libraryExpanded} aria-label="書庫">
        <nav className="library-nav" aria-label="書庫分類">
          {(["papers", "cards", "graph", "dictionary"] as const).map((id, index) =>
            <button key={id} aria-pressed={section === id} onClick={() => {
              setSection(id);
              setSearch("");
              if (id === "graph") {
                setNarrowLibrary(false);
                revealWorkspace();
                setWorkspaces((previous) => ({ ...previous, [paperId]: { tabs, activeCard, graph: true } }));
                setPanel({ kind: "graph" });
              }
            }}>
              {["論文", "知識卡片", "知識圖譜", "單字庫"][index]}
            </button>)}
        </nav>
        <label className="library-search">搜尋<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        {section === "papers" && <>
        <label className="button file primary">匯入 PDF（新論文）
          <input type="file" accept="application/pdf" data-testid="import-new" onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {papers.map((entry) => {
          const pdf = entry.versions[0];
          if (!pdf || (!filtered(entry.title) && !filtered(pdf.filename))) return null;
          return <div key={entry.id} className="paper-row" data-paper-id={entry.id}>
            <button className={`version ${paperId === entry.id ? "active" : ""}`}
              data-paper-title={entry.title} aria-current={paperId === entry.id ? "true" : undefined}
              onClick={() => openVersion(pdf)}>{entry.title}</button>
            <button className="small danger" aria-label={`刪除論文 ${entry.title}`} onClick={() => {
              setPaperToDelete(entry);
              setDeleteError("");
              paperDialog.current?.showModal();
            }}>刪除</button>
          </div>;
        })}
        </>}
        {(section === "papers" || section === "cards") && <><h3 className="section-title">{paperId ? "本篇卡片" : "未歸屬卡片"}</h3>
        {paperId && cards.some((card) => card.paper_ids.length === 0) &&
          <button className="small" onClick={openUnassigned}>開啟未歸屬卡片</button>}
        {scopedCards.length === 0 && <p className="muted">尚無卡片。</p>}
        {scopedCards.filter((c) => filtered(c.title)).map((c) => (
          <button key={c.id} className="card-link" onClick={() => openCard(c.id)} data-card-link={c.title}>
            <span className="card-link-title">{c.title}</span> <span className="muted">· {c.source_count} 來源{c.published_version ? ` · v${c.published_version}` : ""}</span>
          </button>
        ))}</>}
        {section === "dictionary" && <dl>{vocabulary.filter((v) => filtered(v.term)).map((v) =>
          <div key={v.id}><dt>{v.term}</dt><dd>{v.definition}<span className="muted"> {v.provider === "fake" ? "替身詞庫" : "AI 解釋"}</span>
            {v.source_anchor_id && <button className="link" onClick={async () => {
              try {
                const a = await api.anchor(v.source_anchor_id!);
                await openVersion(await api.version(a.version_id), { pageIndex: a.page_index,
                  start: a.start_offset, end: a.end_offset, quote: a.quote, rects: a.rects, nonce: performance.now() });
              } catch (e) { setStatus(String(e)); }
            }}>回到詞條原文</button>}
          </dd></div>)}</dl>}
        <h3 className="section-title">閱讀中</h3>
        {readingIds.map((id) => allVersions.find((v) => v.id === id)).filter((v): v is Version => !!v).map((v) =>
          <button key={v.id} className={`version ${version?.id === v.id ? "active" : ""}`}
            aria-current={version?.id === v.id ? "true" : undefined} onClick={() => openVersion(v)}>
            {v.filename}
          </button>)}
      </aside>
      {showLibrary && <Splitter label="調整書庫寬度" width={leftWidth} min={160} max={maxLeft}
        onChange={(width) => setLayout((l) => ({ ...l, left: width / viewportWidth }))} />}

      <main className="reader">
        {version && <form className="pdf-controls" onSubmit={jumpPage}>
          <span title={version.filename}>{version.filename}</span>
          <label>頁碼 <input type="number" min={1} max={totalPages || 1} value={pageEntry}
            onChange={(e) => setPageEntry(e.target.value)} /></label>
          <span data-testid="page-total">/ {totalPages || "…"}</span>
          <button type="submit" disabled={!totalPages}>跳頁</button>
          <button type="button" onClick={() => {
            revealWorkspace();
            setPanel({ kind: "paper-search" });
          }}>搜尋本篇</button>
        </form>}
        {!hasText && <div className="status" role="status">這份 PDF 沒有可選取的文字層，可閱讀原頁面。尚未支援 OCR。</div>}
        {status && <div className="status" data-testid="status">{status}</div>}
        {version ? (
          <Reader key={version.id} tool={tool} fileUrl={api.fileUrl(version.id)} scale={scale} rotation={rotation} marks={marks} focus={focus}
                  target={target} onWheelZoom={wheelZoom} onActivate={activateAnchors} onPosition={remember} onTextAvailability={setHasText}
                  onSelection={setSel} onDocument={onDocument}
                  onEmptySelection={() => setStatus("沒有可用的選段，請選取 PDF 文字。")} />
        ) : <div className="empty">
          <div className="empty-mark" aria-hidden="true">PDF</div>
          <p className="empty-title">從左側匯入或開啟 PDF。</p>
          <p className="muted">匯入後選取原文即可查詞、翻譯，或建立知識卡片。</p>
        </div>}
        {sel && (
          <div className="sel-toolbar" ref={toolbar} style={toolbarPosition} data-sel-start={sel.start} data-sel-end={sel.end} onMouseDown={(e) => e.preventDefault()}>
            <button disabled={!isWordLike(sel.quote)} onClick={() => version && showLookup("lookup", version, sel)} data-testid="btn-lookup" title="只送出選取的單字">查詞</button>
            <button onClick={() => version && showLookup("translate", version, sel)} data-testid="btn-translate" title="只送出選取的段落">翻譯</button>
            <button onClick={() => setPanel({ kind: "new-card", sel })} data-testid="btn-new-card">建立卡片</button>
            <button disabled={!cards.length} onClick={() => setPanel({ kind: "link-card", sel })} data-testid="btn-link-card">連入既有卡</button>
          </div>
        )}
      </main>

      {showWorkspace && <Splitter label="調整知識工作區寬度" width={rightWidth} min={320} max={maxRight} reverse
        onChange={(width) => setLayout((l) => ({ ...l, right: width / viewportWidth }))} />}
      <aside id="knowledge-workspace" className={`side ${overlayWorkspace ? "overlay-workspace" : ""}`} ref={workspace}
        hidden={!workspaceExpanded} aria-label="知識工作區"
        onScroll={(e) => {
          if (!displayedCardId) return;
          const top = e.currentTarget.scrollTop;
          setScrolls((prev) => prev[displayedCardId] === top ? prev : { ...prev, [displayedCardId]: top });
        }}>
        <div className="workspace-paper muted" data-testid="workspace-paper">{paper?.title ?? (version ? version.filename : "未歸屬卡片")}</div>
        <div className="knowledge-tabbar" aria-label="知識分頁">
          {tabs.map((id) => {
            const card = cards.find((c) => c.id === id);
            return card && <div className={displayedCardId === id ? "active" : ""} key={id}>
              <button aria-pressed={displayedCardId === id} onClick={() => openCard(id)}>{card.title}</button>
              <button aria-label={`關閉 ${card.title} 分頁`} onClick={() => closeCard(id)}>×</button>
            </div>;
          })}
          <button aria-label="新增知識分頁" onClick={() => setPanel({ kind: "blank-card" })}>＋</button>
        </div>
        {panel.kind === "graph" && <KnowledgeGraph key={paperId} paperId={paperId} onCard={openCard} />}
        {panel.kind === "paper-search" && version && <PaperSearch key={version.id} pdfId={version.id}
          onClose={closePanel} onPage={(pageIndex) => {
            setFocus(null);
            setTarget({ page_index: pageIndex, scroll_offset: 0, nonce: performance.now() });
          }} />}
        {panel.kind === "anchor-cards" && <div className="panel">
          <h2>此選區的卡片</h2>
          {panel.cards.map((card) =>
            <button key={card.card_id} onClick={() => openCard(card.card_id, undefined, true)}>{card.title}</button>)}
          <button onClick={closePanel}>取消選卡</button>
        </div>}
        {panel.kind === "blank-card" && <form className="panel" onSubmit={async (e) => {
          e.preventDefault();
          const title = String(new FormData(e.currentTarget).get("title") ?? "").trim();
          if (!title) return;
          try {
            const card = await api.createCard(title, undefined, "", paperId || undefined);
            await reloadLists();
            openScopedCard(paperId, card.id);
          }
          catch (error) { setStatus(String(error)); }
        }}>
          <label>新卡片名稱<input name="title" required maxLength={240} autoFocus /></label>
          <div className="row"><button type="submit" className="primary">建立</button><button type="button" onClick={closePanel}>取消</button></div>
        </form>}
        {panel.kind === "card" && (
          <CardPanel key={`${paperId}:${panel.cardId}`} cardId={panel.cardId} paperId={paperId}
                     focusMessage={panel.focus} summaryRequest={panel.summaryRequest} initialScroll={scrolls[panel.cardId] ?? 0}
                     refreshKey={refreshKey} cards={cards} onOpenCard={openCard}
                     onOpenSource={openSource} onDeleted={cardDeleted}
                     onChanged={async () => { await reloadLists(); if (version) await reloadAnchors(version.id); }} />
        )}
        {(panel.kind === "lookup" || panel.kind === "translate") && (
          <LookupPanel key={panel.nonce} kind={panel.kind} source={panel.source} onClose={closePanel}
            onSaved={() => api.vocabulary().then(setVocabulary).catch((e) => setStatus(String(e)))} />
        )}
        {(panel.kind === "new-card" || panel.kind === "link-card") && version && (
          <CardForm kind={panel.kind} sel={panel.sel} cards={cards} onCancel={() => setPanel({ kind: "none" })}
                    onSubmit={async (title, cardId, note) => {
                      const c = panel.kind === "new-card"
                        ? await api.createCard(title, selectedAnchor(version, panel.sel), note)
                        : await api.addSource(cardId, selectedAnchor(version, panel.sel), note);
                      window.getSelection()?.removeAllRanges();
                      setSel(null);
                      await reloadLists();
                      await reloadAnchors(version.id);
                      setRefreshKey((k) => k + 1);
                      openScopedCard(paperId, c.id);
                    }} />
        )}
        {panel.kind === "none" && <div className="panel muted panel-empty">選取 PDF 文字後可查詞、翻譯、建立卡片；點頁邊標記開啟卡片。</div>}
      </aside>
      <dialog className="delete-card-dialog" ref={paperDialog} aria-labelledby="delete-paper-title"
        onCancel={(event) => { if (deletingPaper) event.preventDefault(); }}>
        <h2 id="delete-paper-title">刪除「{paperToDelete?.title}」？</h2>
        <p>會刪除此 PDF、只屬於這篇論文的卡片，以及這些卡片的討論與摘要。其他論文也有關聯的卡片會保留。</p>
        {deleteError && <p role="alert" className="error">{deleteError}</p>}
        <div className="row">
          <button autoFocus disabled={deletingPaper} onClick={() => paperDialog.current?.close()}>取消</button>
          <button className="danger" disabled={deletingPaper} onClick={() => void deletePaper()}>
            {deletingPaper ? "正在刪除…" : "確認刪除"}
          </button>
        </div>
      </dialog>
    </div>
  );
}

function CardForm({ kind, sel, cards, onSubmit, onCancel }: {
  kind: "new-card" | "link-card"; sel: Selection; cards: CardSummary[];
  onSubmit: (title: string, cardId: string, note: string) => Promise<void>; onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [cardId, setCardId] = useState(cards[0]?.id ?? "");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const canSubmit = kind === "new-card" ? !!title.trim() : !!cardId;
  return (
    <form className="panel" data-testid="card-form" onSubmit={async (e) => {
      e.preventDefault();
      if (!canSubmit || submitting) return;
      setSubmitting(true);
      setErr(null);
      try { await onSubmit(title.trim(), cardId, note); }
      catch (x) { setErr(String(x)); }
      finally { setSubmitting(false); }
    }}>
      <h2>{kind === "new-card" ? "建立卡片" : "連入既有卡片"}</h2>
      <blockquote>{sel.quote}</blockquote>
      {kind === "new-card"
        ? <label>卡片名稱<input required autoFocus maxLength={240} value={title}
            onChange={(e) => setTitle(e.target.value)} data-testid="card-title" /></label>
        : <label>卡片<select value={cardId} onChange={(e) => setCardId(e.target.value)} data-testid="card-select">
            {cards.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select></label>}
      <label>此來源的註記<textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} data-testid="card-note" /></label>
      {err && <div className="error">{err}</div>}
      <div className="row"><button type="submit" className="primary" data-testid="card-submit"
        disabled={!canSubmit || submitting}>確定</button><button type="button" disabled={submitting} onClick={onCancel}>取消</button></div>
    </form>
  );
}

const TOOL_ICON_PATHS = {
  rotate: "M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3",
  reparse: "M2.5 8a5.5 5.5 0 0 1 9.4-3.9l1.6 1.4M13.5 8a5.5 5.5 0 0 1-9.4 3.9l-1.6-1.4M13.5 2.5v3h-3M2.5 13.5v-3h3",
  workspace: "M2.5 3.5h11v9h-11zM9.5 3.5v9",
  export: "M8 2.5v8M4.5 7 8 10.5 11.5 7M2.5 13.5h11",
} as const;

/** 只在窄視窗顯示的頂欄圖示；按鈕的無障礙名稱仍來自 .btn-label 文字。 */
function ToolIcon({ name }: { name: keyof typeof TOOL_ICON_PATHS }) {
  return (
    <svg className="tool-icon" aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"
      fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={TOOL_ICON_PATHS[name]} />
    </svg>
  );
}
