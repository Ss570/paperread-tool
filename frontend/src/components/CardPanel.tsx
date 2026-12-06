import { useCallback, useEffect, useRef, useState } from "react";
import { api, RELATIONS, relationLabel, streamChat, type Card, type CardSummary, type DiscussionArchive, type Edge, type Message, type Relation, type Revision, type Source } from "../api";
import { useStored } from "../workspaceState";
import { hasMarkup, RichText, sourceOffsets } from "./RichText";

export interface MessageFocus { messageId?: string; revisionId?: string; start: number; end: number }

interface Props {
  cardId: string;
  paperId: string;
  focusMessage?: MessageFocus | null;
  refreshKey: number;
  summaryRequest?: number;
  initialScroll: number;
  cards: CardSummary[];
  onOpenCard: (cardId: string, focus?: MessageFocus) => void;
  onOpenSource: (s: Source) => void;
  onChanged: () => void;
  onDeleted: (cardId: string) => void;
}

/** 計算 (node, offset) 在 root 文字內容中的字元偏移。 */
function offsetWithin(root: Node, node: Node, offset: number): number {
  const prefix = document.createRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(node, offset);
  return prefix.toString().length;
}

interface BranchSelection {
  origin: { message_id?: string; revision_id?: string };
  raw: string;
  start: number;
  end: number;
}

function selectedOffsets(root: HTMLElement, raw: string) {
  const selected = window.getSelection();
  if (!selected || selected.isCollapsed || !selected.rangeCount) return null;
  const range = selected.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const rendered = root.textContent ?? "";
  let start = offsetWithin(root, range.startContainer, range.startOffset);
  let end = offsetWithin(root, range.endContainer, range.endOffset);
  while (start < end && /\s/.test(rendered[start])) start++;
  while (end > start && /\s/.test(rendered[end - 1])) end--;
  return sourceOffsets(raw, rendered, start, end);
}

function highlightedExcerpt(raw: string, focus: MessageFocus) {
  const chars = Array.from(raw);
  return <>{chars.slice(0, focus.start).join("")}
    <mark className="origin-quote">{chars.slice(focus.start, focus.end).join("")}</mark>
    {chars.slice(focus.end).join("")}</>;
}

function BranchLinks({ edges, onCard }: { edges: Edge[]; onCard: (id: string) => void }) {
  if (!edges.length) return null;
  const targets = new Map(edges.map((edge) => [edge.child_card_id, edge.child_title]));
  return <div className="branch-links" role="group" aria-label="子卡片連結">
    <span className="muted">子卡片</span>
    {[...targets].map(([id, title]) =>
      <button type="button" key={id} className="link small" onClick={() => onCard(id)}>{title}</button>)}
  </div>;
}

function MessageView({ m, highlight, branches, onBranchSelect, onOpenCard, onSource }: {
  m: Message; highlight?: MessageFocus | null;
  branches: Edge[];
  onOpenCard: (id: string) => void;
  onSource: (id: string) => void;
  onBranchSelect?: (value: BranchSelection) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [raw, setRaw] = useState(false);
  const hl = highlight && highlight.messageId === m.id ? highlight : null;
  useEffect(() => { if (hl) ref.current?.scrollIntoView({ block: "center" }); }, [hl]);
  const onMouseUp = () => {
    const offsets = ref.current && selectedOffsets(ref.current, m.content);
    if (offsets) onBranchSelect?.({ origin: { message_id: m.id }, raw: m.content, start: offsets[0], end: offsets[1] });
  };
  return (
    <div className={`msg msg-${m.role}`} data-msg-id={m.id}>
      <div className="msg-role">{m.role === "user" ? "我" : `AI${m.provider === "fake" ? "（替身）" : ""}`}</div>
      <div className="msg-content" ref={ref} onMouseUp={m.role === "assistant" && onBranchSelect ? onMouseUp : undefined}>
        {hl && hl.end > hl.start ? highlightedExcerpt(m.content, hl) : raw ? m.content
          : <RichText text={m.content} onCard={onOpenCard} onSource={onSource} />}
      </div>
      {m.role === "assistant" && hasMarkup(m.content) &&
        <button className="link small" onClick={() => setRaw(!raw)}>{raw ? "檢視排版" : "檢視回答原文"}</button>}
      <BranchLinks edges={branches} onCard={onOpenCard} />
    </div>
  );
}

export function CardPanel({ cardId, paperId, focusMessage, summaryRequest, initialScroll, cards, refreshKey, onOpenCard, onOpenSource, onChanged, onDeleted }: Props) {
  const [card, setCard] = useState<Card | null>(null);
  const [discId, setDiscId] = useState<string | null>(null);
  const [storedDiscussion, setStoredDiscussion] = useStored<string | null>(`paperread-discussion-thread:${cardId}`, null);
  const selectedDiscussion = useRef(storedDiscussion);
  const [archiveFocus, setArchiveFocus] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useStored(`paperread-composer:${cardId}`, "");
  const [stream, setStream] = useState<{ question: string; answer: string } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const messageList = useRef<HTMLDivElement>(null);
  const [messageScroll, setMessageScroll] = useStored(`paperread-message-scroll:${cardId}`, 0);
  const [working, setBusy] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const busy = working || summarizing;
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const [branchSel, setBranchSel] = useState<BranchSelection | null>(null);
  const [branchMode, setBranchMode] = useState<"name" | "link" | null>(null);
  const [rawSummary, setRawSummary] = useState(false);
  const [viewRev, setViewRev] = useState<string | null>(null);
  const [draftText, setDraftText] = useStored<Record<string, string>>(`paperread-drafts:${cardId}`, {});
  const [tab, setTab] = useStored<"summary" | "discussion" | "recap" | "sources" | "history">(
    `paperread-card-section:${cardId}`, focusMessage ? "discussion" : "summary");

  const load = useCallback(async (followFocus = false) => {
    const c = await api.card(cardId);
    setCard(c);
    let d = c.discussions.find((entry) => entry.id === selectedDiscussion.current)?.id ?? c.discussions[0]?.id ?? null;
    if (followFocus && focusMessage?.messageId) {
      const m = await api.message(focusMessage.messageId);
      if (m.card_id === cardId && c.discussion_archives.some((archive) => archive.id === m.discussion_id)) {
        setArchiveFocus(m.discussion_id);
        setTab("recap");
      } else if (m.card_id === cardId) {
        d = m.discussion_id;
        setTab("discussion");
      }
    }
    selectedDiscussion.current = d;
    setStoredDiscussion(d);
    setDiscId(d);
    const result = d ? await api.messages(d) : [];
    if (selectedDiscussion.current === d) setMessages(result);
  }, [cardId, focusMessage, setStoredDiscussion, setTab]);

  useEffect(() => {
    if (focusMessage?.revisionId) { setViewRev(focusMessage.revisionId); setTab("summary"); }
    setArchiveFocus(null);
    load(true).catch((e) => setErr(String(e)));
  }, [load, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (summaryRequest !== undefined) { setViewRev(null); setTab("summary"); }
  }, [summaryRequest, setTab]);
  useEffect(() => {
    if (focusMessage) return;
    const outer = root.current?.closest(".side");
    if (outer) outer.scrollTop = initialScroll;
    if (messageList.current) messageList.current.scrollTop = messageScroll;
  }, [card?.id, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (stream && messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight;
  }, [stream]);

  async function sendMessage() {
    if (busy || !discId || !input.trim() || controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setErr(null);
    setStream({ question: input, answer: "" });
    try {
      const reply = await streamChat(discId, input, abort.signal, (delta) => {
        setStream((s) => s && { ...s, answer: s.answer + delta });
      });
      setMessages((items) => [...items, ...reply]);
      setInput("");
    } catch (error) {
      if (abort.signal.aborted) setErr("已停止。可修改問題後重新送出。");
      else setErr(String(error));
      api.messages(discId).then(setMessages).catch(() => undefined);
    } finally {
      controller.current = null;
      setStream(null);
    }
  }

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); await load(); await onChanged(); } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  };

  async function summarizeDiscussion(threadId: string) {
    setSummarizing(true);
    setErr(null);
    try {
      const { discussion } = await api.archiveDiscussion(threadId);
      selectedDiscussion.current = discussion.id;
      setStoredDiscussion(discussion.id);
      setDiscId(discussion.id);
      setMessages([]);
      setBranchSel(null);
      await load();
      onChanged();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSummarizing(false);
    }
  }

  async function deleteCard() {
    setBusy(true);
    setDeleteError(null);
    try {
      await api.deleteCard(cardId);
      deleteDialog.current?.close();
      onDeleted(cardId);
    } catch (error) {
      setDeleteError(String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!card) return <div className="panel">{err ?? "載入卡片…"}</div>;
  function chooseBranch(selection: BranchSelection) {
    setBranchSel(selection);
    setBranchMode(null);
  }

  async function addBranch(options: { title: string } | { target: string; kind: Relation }) {
    if (!branchSel) return;
    const { origin, raw, start, end } = branchSel;
    await run(async () => {
      const child = await api.branch(cardId, origin, raw.slice(start, end),
        Array.from(raw.slice(0, start)).length, Array.from(raw.slice(0, end)).length,
        "title" in options ? { ...options, paperId: paperId || undefined } : options);
      setBranchSel(null);
      onOpenCard(child.id);
    });
  }

  function goOrigin(edge: Edge) {
    if (!edge.origin_message_id && !edge.origin_revision_id) return;
    onOpenCard(edge.parent_card_id, { messageId: edge.origin_message_id ?? undefined,
      revisionId: edge.origin_revision_id ?? undefined, start: edge.origin_start ?? 0, end: edge.origin_end ?? 0 });
  }

  const branchBar = branchSel && <div className="branch-bar">
    <span>選句「{branchSel.raw.slice(branchSel.start, branchSel.end)}」</span>
    <button data-testid="branch" disabled={busy} onClick={() => setBranchMode("name")}>建立子卡</button>
    <button disabled={busy} onClick={() => setBranchMode("link")}>連結既有卡片</button>
    <button className="small" disabled={busy} onClick={() => setBranchSel(null)}>取消</button>
    {branchMode === "name" && <BranchTitleForm busy={busy} onSave={(title) => void addBranch({ title })} />}
    {branchMode === "link" && <RelationForm cards={cards} cardId={cardId} busy={busy}
      onSave={(target, kind) => void addBranch({ target, kind })} />}
  </div>;
  const published = card.revisions.filter((r) => r.status === "published");
  const drafts = card.revisions.filter((r) => r.status === "draft");
  const goSource = (id: string) => {
    const source = card.sources.find((s) => s.id === id || s.anchor_id === id);
    if (source) onOpenSource(source);
    else setErr("找不到這張卡的原文來源。");
  };
  const goCardLink = (id: string) => {
    if (cards.some((entry) => entry.id === id)) onOpenCard(id);
    else setErr("找不到連結的知識卡片。");
  };
  const shown: Revision | null = viewRev ? card.revisions.find((r) => r.id === viewRev) ?? null : card.latest_published;
  function revisionBranches(revision: Revision | undefined | null) {
    if (!revision || !card) return [];
    const messages = new Set(revision.supporting_message_ids);
    return card.children.filter((edge) => edge.origin_revision_id === revision.id
      || (edge.origin_message_id && messages.has(edge.origin_message_id)));
  }
  const threadPicker = <>
    {card.discussions.length > 1 && (
      <label>討論串<select disabled={busy || !!stream} value={discId ?? ""} onChange={async (event) => {
        const id = event.target.value;
        selectedDiscussion.current = id;
        setStoredDiscussion(id);
        setDiscId(id);
        setMessages([]);
        setBranchSel(null);
        setBusy(true);
        setErr(null);
        try {
          const result = await api.messages(id);
          if (selectedDiscussion.current === id) setMessages(result);
        } catch (error) {
          setErr(String(error));
        } finally {
          setBusy(false);
        }
      }}>
        {card.discussions.map((discussion) => <option key={discussion.id} value={discussion.id}>{discussion.title}</option>)}
      </select></label>
    )}
    {discId && <div className="muted thread-id">Thread ID <code data-testid="discussion-thread-id">{discId}</code></div>}
  </>;

  return (
    <div className="panel card-panel" ref={root} data-card-id={card.id}>
      <div className="row between">
        <h2 className="card-title">{card.title}</h2>
        <div className="row">
          <button className="small" disabled={busy || !!stream || rename !== null} onClick={() => setRename(card.title)}>
            重新命名
          </button>
          <button className="small danger" disabled={busy || !!stream} onClick={() => {
            setDeleteError(null);
            deleteDialog.current?.showModal();
          }}>刪除卡片</button>
        </div>
      </div>
      {rename !== null && <form className="relation-form" onSubmit={(event) => {
        event.preventDefault();
        const title = rename.trim();
        if (busy || !title || title === card.title) return;
        void run(async () => {
          await api.renameCard(cardId, title);
          setRename(null);
        });
      }}>
        <label>卡片新名稱<input autoFocus required maxLength={240} value={rename}
          onChange={(event) => setRename(event.target.value)} /></label>
        <div className="row">
          <button className="primary" disabled={busy || !rename.trim() || rename.trim() === card.title}>儲存名稱</button>
          <button type="button" disabled={busy} onClick={() => setRename(null)}>取消</button>
        </div>
      </form>}
      <dialog className="delete-card-dialog" ref={deleteDialog} aria-labelledby="delete-card-title"
        onCancel={(event) => { if (busy) event.preventDefault(); }}>
        <h2 id="delete-card-title">刪除「{card.title}」？</h2>
        <p>這張卡的討論、摘要版本和關聯會一併刪除。原始 PDF 和其他卡片會保留。</p>
        {deleteError && <div className="error" role="alert">{deleteError}</div>}
        <div className="row">
          <button type="button" autoFocus disabled={busy} onClick={() => deleteDialog.current?.close()}>取消</button>
          <button type="button" className="danger" disabled={busy} onClick={() => void deleteCard()}>確認刪除</button>
        </div>
      </dialog>
      {card.parents.filter((e) => e.origin_quote).map((edge) => (
        <div className="lineage" key={edge.id}>父卡：<button className="link" onClick={() => onOpenCard(edge.parent_card_id)}>{edge.parent_title}</button>
          <button className="small" data-testid="goto-origin" onClick={() => goOrigin(edge)}>回到分支來源</button>
        </div>
      ))}
      {card.children.some((e) => e.origin_quote) && <div className="lineage">子卡：
        {card.children.filter((e) => e.origin_quote).map((edge) =>
          <button key={edge.id} className="link" onClick={() => onOpenCard(edge.child_card_id)}>{edge.child_title}</button>)}
      </div>}
      <div className="tabs">
        {([["summary", "摘要"], ["discussion", "討論"], ["recap", "總結"], ["sources", `關聯知識（${card.sources.length} 來源）`], ["history", "版本"]] as const).map(([k, label]) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => { setTab(k); setBranchSel(null); }} data-tab={k}>{label}</button>
        ))}
      </div>
      {err && <div className="error" role="alert">{err}</div>}

      {tab === "summary" && (
        <section>
          {shown ? (
            <div className="summary" data-testid="summary">
              <div className="badge">{shown.status === "published" ? `已發布 v${shown.version_no}` : "草稿"}
                {shown.id === card.latest_revision_id && "（最新）"}</div>
              <div className="summary-body" onMouseUp={(event) => {
                const offsets = selectedOffsets(event.currentTarget, shown.body);
                if (offsets) chooseBranch({ origin: { revision_id: shown.id }, raw: shown.body, start: offsets[0], end: offsets[1] });
              }}>
                {focusMessage?.revisionId === shown.id ? highlightedExcerpt(shown.body, focusMessage)
                   : rawSummary ? shown.body : <RichText text={shown.body} onCard={goCardLink} onSource={goSource} />}
              </div>
              <BranchLinks edges={revisionBranches(shown)} onCard={goCardLink} />
              <button className="small" onClick={() => setRawSummary(!rawSummary)}>{rawSummary ? "檢視排版" : "檢視 Markdown 原文"}</button>
              {branchSel?.origin.revision_id && branchBar}
              {viewRev && <button className="small" onClick={() => setViewRev(null)}>回到最新發布版</button>}
            </div>
          ) : <p className="muted">尚未發布摘要。可在「討論」後按「整理成草稿」。</p>}
          <div className="row">
            <button disabled={busy || !discId} onClick={() => run(() => api.draft(card.id, discId ?? undefined))} data-testid="make-draft">整理成草稿</button>
          </div>
          {drafts.map((d) => (
            <div key={d.id} className="draft" data-draft-id={d.id}>
              <div className="badge draft-badge">草稿（未發布，不影響已發布版本）</div>
              <textarea value={draftText[d.id] ?? d.body} rows={6}
                        onChange={(e) => setDraftText({ ...draftText, [d.id]: e.target.value })} />
              <div className="row">
                <button disabled={busy || draftText[d.id] === undefined}
                        onClick={() => run(async () => { await api.editRevision(d.id, draftText[d.id]); setDraftText((t) => { const n = { ...t }; delete n[d.id]; return n; }); })}>
                  儲存草稿
                </button>
                <button className="primary" disabled={busy} data-testid="publish"
                        onClick={() => run(async () => {
                          if (draftText[d.id] !== undefined) await api.editRevision(d.id, draftText[d.id]);
                          await api.publish(d.id);
                          setDraftText((t) => { const n = { ...t }; delete n[d.id]; return n; });
                        })}>
                  發布
                </button>
                <button disabled={busy} onClick={() => run(async () => {
                  await api.discardDraft(d.id);
                  setDraftText((texts) => { const next = { ...texts }; delete next[d.id]; return next; });
                })}>取消草稿</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {tab === "discussion" && (
        <section className="discussion">
          {card.latest_published && <details className="summary-preview"><summary>已發布摘要</summary>
            <RichText text={card.latest_published.body} onCard={goCardLink} onSource={goSource} /></details>}
          {threadPicker}
          <div className="messages" ref={messageList} onScroll={(e) => setMessageScroll(e.currentTarget.scrollTop)}>
            {messages.map((m) => (
              <MessageView key={m.id} m={m} highlight={focusMessage} onOpenCard={goCardLink} onSource={goSource}
                           branches={card.children.filter((edge) => edge.origin_message_id === m.id)}
                           onBranchSelect={chooseBranch} />
            ))}
            {stream && <>
              <div className="msg msg-user">{stream.question}</div>
              <div className="msg msg-assistant msg-content" data-testid="chat-preview">
                {stream.answer ? <RichText text={stream.answer} /> : "等待回覆…"}
              </div>
            </>}
            {messages.length === 0 && !stream && <p className="muted">尚無對話。</p>}
          </div>
          {branchSel?.origin.message_id && branchBar}
          <div className="row"><button disabled={busy || !!stream || !discId} onClick={() => run(async () => {
            await api.draft(card.id, discId ?? undefined);
            setTab("summary");
          })}>整理成草稿</button></div>
          <form className="composer" onSubmit={(e) => { e.preventDefault(); void sendMessage(); }}>
            <textarea value={input} disabled={!!stream} onChange={(e) => setInput(e.target.value)} rows={2}
              aria-label="討論問題" placeholder="針對這張卡提問…" data-testid="chat-input" />
            {stream ? <button key="stop" type="button" className="composer-stop" onClick={(event) => {
              event.preventDefault();
              controller.current?.abort();
            }}>停止</button>
              : <button key="send" type="submit" className="primary" disabled={busy || !input.trim()} data-testid="chat-send" title="送出">
                <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>
                <span className="sr-only">送出</span>
              </button>}
          </form>
        </section>
      )}

      {tab === "recap" && (
        <section className="recap-tab">
          {threadPicker}
          <p className="muted">總結會保留完整問答，發布新版摘要，並開始新的討論串。</p>
          <button disabled={busy || !!stream || !discId || !messages.length}
            onClick={() => { if (discId) void summarizeDiscussion(discId); }}>
            {summarizing ? "正在總結…" : "總結並開始新討論"}
          </button>
          {card.discussion_archives.length === 0 && <p className="muted">尚無討論總結。</p>}
          {card.discussion_archives.map((archive) => (
            <ArchiveEntry key={archive.id} archive={archive} focus={archiveFocus === archive.id ? focusMessage : null}
              branches={revisionBranches(card.revisions.find((revision) => revision.id === archive.revision_id))}
              onCard={goCardLink} onSource={goSource}
              onSummary={() => { setViewRev(archive.revision_id); setTab("summary"); }} />
          ))}
        </section>
      )}

      {tab === "sources" && (
        <section>
          <h3>卡片關聯</h3>
          {[...card.parents, ...card.children].map((edge) => {
            const incoming = edge.child_card_id === cardId;
            return <div className="row relation" key={edge.id}>
              <span>{incoming ? "←" : "→"} {relationLabel(edge.kind)}</span>
              <button className="link" onClick={() => onOpenCard(incoming ? edge.parent_card_id : edge.child_card_id)}>
                {incoming ? edge.parent_title : edge.child_title}
              </button>
              {edge.origin_quote && <button className="small" onClick={() => goOrigin(edge)}>來源選句</button>}
            </div>;
          })}
          <RelationForm cards={cards} cardId={card.id} busy={busy}
            onSave={(target, kind) => run(() => api.addEdge(card.id, target, kind))} />
          <h3>PDF 來源</h3>
          {card.sources.map((s) => (
            <div key={s.id} className="source" data-source-id={s.id}>
              <div className="source-head">{s.paper_title} · 第 {s.page_index + 1} 頁
              </div>
              <blockquote>{s.quote}</blockquote>
              <NoteEditor source={s} onSaved={() => run(async () => undefined)} />
              <button className="small" data-testid="goto-source" onClick={() => onOpenSource(s)}>回到原文</button>
            </div>
          ))}
        </section>
      )}

      {tab === "history" && (
        <section>
          {published.length === 0 && <p className="muted">尚無已發布版本。</p>}
          {[...published].reverse().map((r) => (
            <div key={r.id} className="rev" data-rev={r.version_no ?? undefined}>
              <button className="link" onClick={() => { setViewRev(r.id); setTab("summary"); }}>
                v{r.version_no} · {r.published_at?.slice(0, 19).replace("T", " ")}{r.id === card.latest_revision_id ? "（最新）" : ""}
              </button>
              <span className="muted"> 依據 {r.supporting_message_ids.length} 則訊息</span>
              {r.id !== card.latest_revision_id && <button className="small" disabled={busy}
                onClick={() => run(async () => { await api.restoreRevision(r.id); setViewRev(null); setTab("summary"); })}>
                回復為新版
              </button>}
              {r.source_discussion_id && r.supporting_message_ids[0] && (
                <button className="small" onClick={() => onOpenCard(card.id, { messageId: r.supporting_message_ids[0], start: 0, end: 0 })}>看原訊息</button>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function ArchiveEntry({ archive, focus, branches, onCard, onSource, onSummary }: {
  archive: DiscussionArchive;
  focus?: MessageFocus | null;
  branches: Edge[];
  onCard: (id: string) => void;
  onSource: (id: string) => void;
  onSummary: () => void;
}) {
  const [open, setOpen] = useState(Boolean(focus));
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (focus) setOpen(true); }, [focus]);
  useEffect(() => {
    if (!open || messages) return;
    let current = true;
    api.messages(archive.id).then((items) => { if (current) setMessages(items); })
      .catch((err) => { if (current) setError(String(err)); });
    return () => { current = false; };
  }, [archive.id, messages, open]);
  return (
    <article className="discussion-archive" data-testid="discussion-archive">
      <div className="row between">
        <h3>{archive.title}</h3>
        <button className="small" onClick={onSummary}>查看該版摘要</button>
      </div>
      <div className="muted thread-id">
        <time dateTime={archive.created_at}>{new Date(archive.created_at).toLocaleString("zh-TW")}</time>
        {" · "}<code>{archive.id}</code>
      </div>
      <div className="summary-body"><RichText text={archive.recap} onCard={onCard} onSource={onSource} /></div>
      <BranchLinks edges={branches} onCard={onCard} />
      <details open={open} onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) setError(null);
      }}>
        <summary>完整原始問答</summary>
        {open && (messages
          ? <div className="messages">{messages.map((message) =>
            <MessageView key={message.id} m={message} highlight={focus} onOpenCard={onCard} onSource={onSource}
              branches={branches.filter((edge) => edge.origin_message_id === message.id)} />)}
          </div>
          : error ? <p role="alert" className="error">{error}</p> : <p className="muted">載入問答…</p>)}
      </details>
    </article>
  );
}

function NoteEditor({ source, onSaved }: { source: Source; onSaved: () => void }) {
  const [v, setV] = useState(source.note);
  useEffect(() => setV(source.note), [source.note]);
  return (
    <div className="note">
      <textarea rows={2} value={v} onChange={(e) => setV(e.target.value)} placeholder="此來源的專屬註記" />
      {v !== source.note && <button className="small" onClick={async () => { await api.putNote(source.id, v); onSaved(); }}>儲存註記</button>}
    </div>
  );
}

function BranchTitleForm({ busy, onSave }: { busy: boolean; onSave: (title: string) => void }) {
  const [title, setTitle] = useState("");
  return <form className="relation-form" onSubmit={(event) => {
    event.preventDefault();
    if (!busy && title.trim()) onSave(title.trim());
  }}>
    <label>子卡片名稱<input required autoFocus maxLength={240} value={title}
      onChange={(event) => setTitle(event.target.value)} /></label>
    <button className="primary" disabled={busy || !title.trim()}>確認建立子卡</button>
  </form>;
}

function RelationForm({ cards, cardId, busy, onSave }: {
  cards: CardSummary[]; cardId: string; busy: boolean; onSave: (target: string, kind: Relation) => void;
}) {
  const [search, setSearch] = useState("");
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState<Relation>("RELATED_TO");
  const options = cards.filter((card) => card.id !== cardId && card.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const selected = options.some((card) => card.id === target) ? target : options[0]?.id ?? "";
  return <form className="relation-form" onSubmit={(event) => { event.preventDefault(); if (selected) onSave(selected, kind); }}>
    <label>搜尋既有卡片<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
    <label>目標卡片<select value={selected} onChange={(e) => setTarget(e.target.value)}>
      {options.map((card) => <option key={card.id} value={card.id}>{card.title}</option>)}
    </select></label>
    <label>關係類型<select value={kind} onChange={(e) => setKind(e.target.value as Relation)}>
      {Object.entries(RELATIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <button disabled={busy || !selected}>儲存關聯</button>
  </form>;
}
