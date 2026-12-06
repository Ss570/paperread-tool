import type { Rect } from "./pdf/geometry";

export interface Version {
  id: string; paper_id: string; sha256: string; filename: string; label: string;
  page_count: number | null; parse_count: number; extractor: string | null; created_at: string;
}
export interface Paper { id: string; title: string; versions: Version[] }
export interface PdfCopyStatus { state: "missing" | "queued" | "ready" | "failed"; pages_needing_ocr: number[] }
export interface PdfCopyMatch { page_index: number; section: string; snippet: string }
export interface CardRef {
  card_id: string; title: string; source_id: string; note: string;
  link_kind: "created" | "linked";
  published_version: number | null; published_body: string | null; published_revision_id: string | null;
}
export interface Anchor {
  id: string; version_id: string; page_index: number; rects: Rect[]; quote: string; prefix: string;
  suffix: string; start_offset: number; end_offset: number; derived_from_anchor_id: string | null;
  cards: CardRef[]; in_vocabulary?: boolean;
}
export interface Candidate {
  page_index: number; start: number; end: number; score: number; snippet: string;
}
export interface PendingRelocation {
  id: string; status: string; quote: string; card_title: string; card_id: string; candidates: Candidate[];
}
export interface Source {
  id: string; card_id: string; anchor_id: string; note: string; version_id: string; version_label: string;
  paper_id: string; paper_title: string; page_index: number; quote: string; start_offset: number;
  end_offset: number; rects: Rect[]; derived_from_source_id: string | null;
}
export interface Revision {
  id: string; card_id: string; status: "draft" | "published"; version_no: number | null; body: string;
  source_discussion_id: string | null; supporting_message_ids: string[]; created_at: string;
  updated_at: string; published_at: string | null;
}
export const RELATIONS = {
  PREREQUISITE: "前置知識", DERIVED_FROM: "延伸", APPLIED_IN: "應用於",
  RELATED_TO: "相關", CONTRASTS_WITH: "比較",
};
export type Relation = keyof typeof RELATIONS;
export function relationLabel(kind: string) {
  return kind === "extends" ? RELATIONS.DERIVED_FROM : RELATIONS[kind as Relation] ?? kind;
}
export interface GraphData {
  nodes: { id: string; title: string }[];
  edges: { id: string; parent_card_id: string; child_card_id: string; kind: string }[];
}
export interface Edge {
  id: string; parent_card_id: string; child_card_id: string; kind: string;
  origin_message_id: string | null; origin_revision_id: string | null;
  origin_quote: string | null; origin_start: number | null; origin_end: number | null; parent_title?: string;
  child_title?: string; origin_discussion_id?: string;
}
export interface Discussion { id: string; card_id: string; title: string }
export interface DiscussionArchive {
  id: string; title: string; replacement_id: string; revision_id: string; recap: string; created_at: string;
}
export interface Card {
  id: string; title: string; latest_revision_id: string | null; sources: Source[];
  discussions: Discussion[]; discussion_archives: DiscussionArchive[]; revisions: Revision[]; latest_published: Revision | null;
  parents: Edge[]; children: Edge[];
}
export interface CardSummary { id: string; title: string; source_count: number; published_version: number | null; paper_ids: string[] }
export interface Message {
  id: string; discussion_id: string; seq: number; role: "user" | "assistant"; content: string;
  provider: string | null;
}
export interface ReadingPosition { page_index: number; scroll_offset: number }
export interface ReadingState extends ReadingPosition { version_id: string; zoom: number; rotation: number }
export type TranslationMode = "literal" | "idiomatic" | "deep";
export interface Vocabulary { id: string; term: string; definition: string; provider: string; model: string | null; source_anchor_id: string | null }
export interface LlmResult { explanation?: string | null; cached?: boolean; definitionSource?: "fake" | "ai"; result: string; provider: string; model: string | null; term?: string; source?: string }
export interface CodexAccountStatus {
  state: "signed_out" | "signing_in" | "signed_in";
  catalogListed: boolean | null;
  message?: string | null;
}
export interface Health { provider: string; model: string | null; data_dir: string }

export interface AnchorIn {
  version_id: string; page_index: number; start: number; end: number; quote: string; rects: Rect[];
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const r = await fetch(url, init);
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).detail ?? msg; } catch { /* ignore */ }
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return r.json() as Promise<T>;
}

export async function streamChat(id: string, content: string, signal: AbortSignal, onDelta: (delta: string) => void) {
  const response = await fetch(`/api/discussions/${id}/stream`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content }), signal,
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(typeof error.detail === "string" ? error.detail : "無法開始討論。");
  }
  if (!response.body) throw new Error("瀏覽器無法串流回覆。");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const event = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (event.type === "delta") onDelta(event.text);
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "complete") return event.messages as Message[];
      }
    }
    throw new Error("串流中斷，請重試。");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export const api = {
  codexStatus: () => req<CodexAccountStatus>("GET", "/api/codex/status"),
  codexLogin: () => req<{ authUrl: string }>("POST", "/api/codex/login", {}),
  health: () => req<Health>("GET", "/api/health"),
  papers: () => req<Paper[]>("GET", "/api/papers"),
  importPdf: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<{ paper: Paper; version: Version; deduplicated: boolean }>("POST", "/api/papers/import", fd);
  },
  deletePaper: (id: string) =>
    req<{ deleted_card_ids: string[]; file_removed: boolean }>("DELETE", `/api/papers/${id}`),
  readingStates: () => req<ReadingState[]>("GET", "/api/reading-states"),
  saveReading: (reading: ReadingState) => fetch(`/api/versions/${reading.version_id}/reading-state`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(reading), keepalive: true,
  }).then((response) => { if (!response.ok) throw new Error("閱讀位置尚未同步"); }),
  vocabulary: () => req<Vocabulary[]>("GET", "/api/vocabulary"),
  saveVocabulary: (term: string, result: LlmResult, source: AnchorIn) =>
    req<Vocabulary>("POST", "/api/vocabulary", {
      term, definition: result.result, provider: result.provider, model: result.model, source,
    }),
  version: (id: string) => req<Version>("GET", `/api/versions/${id}`),
  fileUrl: (id: string) => `/api/versions/${id}/file`,
  pdfCopyStatus: (id: string) => req<PdfCopyStatus>("GET", `/api/versions/${id}/copy/status`),
  preparePdfCopy: (id: string) => req<{ ok: boolean }>("POST", `/api/versions/${id}/copy`),
  pdfCopyUrl: (id: string) => `/api/versions/${id}/copy`,
  searchPdfCopy: (id: string, query: string) => req<PdfCopyMatch[]>("GET",
    `/api/versions/${id}/copy/search?q=${encodeURIComponent(query)}`),
  parse: (id: string, pageCount: number, pages: { page_index: number; text: string }[], extractor: string) =>
    req<{ version: Version; changed_pages: number[]; anchors: { verified: number; repaired: string[]; unresolved: string[] } }>(
      "POST", `/api/versions/${id}/parse`, { extractor, page_count: pageCount, pages }),
  anchors: (id: string) => req<{ anchors: Anchor[]; pending_relocations: PendingRelocation[] }>("GET", `/api/versions/${id}/anchors`),
  anchor: (id: string) => req<Anchor>("GET", `/api/anchors/${id}`),
  putGeometry: (anchorId: string, rects: Rect[]) => req("PUT", `/api/anchors/${anchorId}/geometry`, { rects }),
  cards: () => req<CardSummary[]>("GET", "/api/cards"),
  card: (id: string) => req<Card>("GET", `/api/cards/${id}`),
  renameCard: (id: string, title: string) => req<Card>("PATCH", `/api/cards/${id}`, { title }),
  deleteCard: (id: string) => req<{ ok: boolean }>("DELETE", `/api/cards/${id}`),
  createCard: (title: string, anchor?: AnchorIn, note = "", paperId?: string) =>
    req<Card>("POST", "/api/cards", { title, anchor, note, paper_id: paperId }),
  addSource: (cardId: string, anchor: AnchorIn, note: string) => req<Card>("POST", `/api/cards/${cardId}/sources`, { anchor, note }),
  putNote: (sourceId: string, note: string) => req("PUT", `/api/sources/${sourceId}/note`, { note }),
  messages: (discId: string) => req<Message[]>("GET", `/api/discussions/${discId}/messages`),
  message: (id: string) => req<Message & { card_id: string }>("GET", `/api/messages/${id}`),
  send: (discId: string, content: string) => req<Message[]>("POST", `/api/discussions/${discId}/messages`, { content }),
  archiveDiscussion: (threadId: string) =>
    req<{ discussion: Discussion; revision: Revision }>("POST", `/api/discussions/${threadId}/archive`),
  graph: (paperId: string) => req<GraphData>("GET", `/api/graph?paper_id=${encodeURIComponent(paperId)}`),
  addEdge: (id: string, target: string, kind: Relation) =>
    req<Edge>("POST", `/api/cards/${id}/edges`, { target_id: target, kind }),
  branch: (id: string, origin: { message_id?: string; revision_id?: string }, quote: string, start: number, end: number,
    options: { title: string; paperId?: string } | { target: string; kind: Relation }) =>
    req<Card>("POST", `/api/cards/${id}/branch`, {
      ...origin, quote, start, end,
      ...("title" in options ? { title: options.title, paper_id: options.paperId } : { target_id: options.target, kind: options.kind }),
    }),
  draft: (cardId: string, discussionId?: string) => req<Revision>("POST", `/api/cards/${cardId}/drafts`, { discussion_id: discussionId }),
  editRevision: (id: string, body: string) => req<Revision>("PUT", `/api/revisions/${id}`, { body }),
  discardDraft: (id: string) => req<{ ok: boolean }>("DELETE", `/api/revisions/${id}`),
  restoreRevision: (id: string) => req<Revision>("POST", `/api/revisions/${id}/restore`, {}),
  publish: (id: string) => req<Revision>("POST", `/api/revisions/${id}/publish`),
  lookup: (term: string) => req<LlmResult>("POST", "/api/lookup", { term }),
  translate: (text: string, mode: TranslationMode = "literal") =>
    req<LlmResult>("POST", "/api/translate", mode === "literal" ? { text } : { text, mode }),
};
