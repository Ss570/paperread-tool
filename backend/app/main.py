"""FastAPI 入口：論文匯入、錨點、卡片、討論、摘要版本、查詞翻譯與備份。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import mimetypes
import os
import sqlite3
import tempfile
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from threading import Event, Lock
from typing import Annotated, Iterator, Literal

from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints, field_validator
from starlette.background import BackgroundTask
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import backup, db, textmatch
from .codex_oauth import CodexOAuthProvider
from .db import loads, new_id, now, row, rows
from .llm import DEEP_SEPARATOR, LLMError, make_provider
from .pdf_copies import PdfCopies, search_pages


# ---------------------------------------------------------------- 請求模型
class PageText(BaseModel):
    page_index: int
    text: str


class ParseIn(BaseModel):
    extractor: str = "pdfjs"
    page_count: int
    pages: list[PageText]


class GeometryIn(BaseModel):
    rects: list[tuple[float, float, float, float]] = Field(default_factory=list, max_length=400)

    @field_validator("rects")
    @classmethod
    def page_rectangles(cls, values):
        for x0, y0, x1, y1 in values:
            if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
                raise ValueError("標記必須是頁面內的正規化矩形")
        return values


class AnchorIn(GeometryIn):
    version_id: str
    page_index: int = Field(ge=0)
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    quote: str = Field(min_length=1, max_length=20000)


CardTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]


class CardIn(BaseModel):
    title: CardTitle
    anchor: AnchorIn | None = None
    note: str = ""
    paper_id: str | None = None


class SourceIn(BaseModel):
    anchor: AnchorIn
    note: str = ""


class CardRenameIn(BaseModel):
    title: CardTitle


class NoteIn(BaseModel):
    note: str


class DiscussionIn(BaseModel):
    title: str = "討論"


class MessageIn(BaseModel):
    content: str = Field(min_length=1, max_length=6000)


Relation = Literal["PREREQUISITE", "DERIVED_FROM", "APPLIED_IN", "RELATED_TO", "CONTRASTS_WITH"]


class BranchIn(BaseModel):
    message_id: str | None = None
    revision_id: str | None = None
    quote: str = Field(min_length=1, max_length=8000)
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    title: CardTitle | None = None
    target_id: str | None = None
    paper_id: str | None = None
    kind: Relation = "DERIVED_FROM"


class EdgeIn(BaseModel):
    target_id: str
    kind: Relation = "RELATED_TO"


class DraftIn(BaseModel):
    discussion_id: str | None = None


class RevisionEditIn(BaseModel):
    body: str = Field(min_length=1, max_length=24000)


class LookupIn(BaseModel):
    term: str


class TranslateIn(BaseModel):
    text: str = Field(max_length=20000)
    mode: Literal["literal", "idiomatic", "deep"] = "literal"
    context: str = Field(default="", max_length=2000)


class ReadingStateIn(BaseModel):
    page_index: int = Field(ge=0)
    scroll_offset: float = Field(ge=0, le=1)
    zoom: float = Field(ge=0.5, le=3)
    rotation: Literal[0, 90, 180, 270] = 0


class VocabularyIn(BaseModel):
    term: str = Field(min_length=1, max_length=240)
    definition: str = Field(min_length=1, max_length=10000)
    source: AnchorIn | None = None
    provider: str = Field(max_length=64)
    model: str | None = Field(default=None, max_length=120)


class RelocateIn(BaseModel):
    from_version_id: str
    to_version_id: str


class ConfirmIn(BaseModel):
    candidate_index: int


# ---------------------------------------------------------------- 工具
def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def text_hash(t: str) -> str:
    return hashlib.sha256(t.encode("utf-8")).hexdigest()


def get_or_404(conn, table: str, id_: str) -> dict:
    r = row(conn.execute(f"SELECT * FROM {table} WHERE id = ?", (id_,)).fetchone())
    if r is None:
        raise HTTPException(404, f"{table} {id_} 不存在")
    return r


def anchor_out(a: dict) -> dict:
    a = dict(a)
    a["rects"] = loads(a.pop("rects_json"))
    return a


def page_texts(conn, version_id: str) -> dict[int, str]:
    return {
        r["page_index"]: r["text"]
        for r in conn.execute("SELECT page_index, text FROM page_texts WHERE version_id = ?", (version_id,))
    }


def log_llm(conn, kind: str, res) -> None:
    conn.execute(
        "INSERT INTO llm_log(id, kind, provider, model, request_json, created_at) VALUES (?,?,?,?,?,?)",
        (new_id(), kind, res.provider, res.model, json.dumps(res.request, ensure_ascii=False), now()),
    )


def create_anchor(conn, a: AnchorIn, derived_from: str | None = None) -> dict:
    if not a.quote.strip() or a.end <= a.start:
        raise HTTPException(422, "請選擇一段文字。")
    v = get_or_404(conn, "paper_versions", a.version_id)
    texts = page_texts(conn, v["id"])
    if a.page_index not in texts:
        raise HTTPException(409, "此頁尚未解析文字，請先解析 PDF")
    text = texts[a.page_index]
    if not textmatch.verify_offsets(text, a.start, a.end, a.quote):
        raise HTTPException(422, "引文與頁面文字的偏移不一致")
    quote, prefix, suffix = textmatch.context_for(text, a.start, a.end)
    aid = new_id()
    conn.execute(
        "INSERT INTO anchors(id, version_id, page_index, rects_json, quote, prefix, suffix, start_offset,"
        " end_offset, derived_from_anchor_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (aid, v["id"], a.page_index, json.dumps(a.rects), quote, prefix, suffix, a.start, a.end,
         derived_from, now()),
    )
    return anchor_out(get_or_404(conn, "anchors", aid))


def create_source(conn, card_id: str, anchor_id: str, note: str, derived_from: str | None = None,
                  link_kind: str = "created") -> dict:
    existing = row(conn.execute(
        "SELECT * FROM card_sources WHERE card_id = ? AND anchor_id = ?", (card_id, anchor_id)).fetchone())
    if existing:
        return existing
    sid = new_id()
    conn.execute(
        "INSERT INTO card_sources(id, card_id, anchor_id, note, derived_from_source_id, created_at, link_kind)"
        " VALUES (?,?,?,?,?,?,?)",
        (sid, card_id, anchor_id, note, derived_from, now(), link_kind),
    )
    conn.execute("UPDATE cards SET updated_at=? WHERE id=?", (now(), card_id))
    return get_or_404(conn, "card_sources", sid)


def create_card(conn, title: str, paper_id: str | None = None) -> tuple[dict, dict]:
    cid = new_id()
    stamp = now()
    conn.execute("INSERT INTO cards(id,title,created_at,updated_at,paper_id) VALUES (?,?,?,?,?)",
                 (cid, title, stamp, stamp, paper_id))
    return get_or_404(conn, "cards", cid), create_discussion(conn, cid, "討論 1")


def create_discussion(conn, card_id: str, title: str) -> dict:
    did = new_id()
    conn.execute("INSERT INTO discussions(id, card_id, title, created_at) VALUES (?,?,?,?)",
                 (did, card_id, title, now()))
    return get_or_404(conn, "discussions", did)


# Older source-free branches derive membership from their parent. Ordinary edges
# don't move cards between papers, and UNION terminates even for cyclic branches.
PAPER_CARDS = """
WITH RECURSIVE paper_cards(card_id,paper_id) AS (
    SELECT id,paper_id FROM cards WHERE paper_id IS NOT NULL
    UNION
    SELECT s.card_id,v.paper_id FROM card_sources s JOIN anchors a ON a.id=s.anchor_id
    JOIN paper_versions v ON v.id=a.version_id
    UNION
    SELECT e.child_card_id,p.paper_id FROM paper_cards p JOIN card_edges e ON e.parent_card_id=p.card_id
    JOIN cards c ON c.id=e.child_card_id
    WHERE e.origin_quote IS NOT NULL AND c.paper_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM card_sources s WHERE s.card_id=c.id)
)
"""


def revision_out(revision: dict):
    return {**revision, "supporting_message_ids": loads(revision["supporting_message_ids"])}


def card_detail(conn, card_id: str) -> dict:
    card = get_or_404(conn, "cards", card_id)
    sources = rows(conn.execute(
        """SELECT s.*, a.version_id, a.page_index, a.quote, a.prefix, a.suffix, a.start_offset,
                  a.end_offset, a.rects_json, v.label AS version_label, v.paper_id, p.title AS paper_title
           FROM card_sources s JOIN anchors a ON a.id = s.anchor_id
           JOIN paper_versions v ON v.id = a.version_id JOIN papers p ON p.id = v.paper_id
           WHERE s.card_id = ? ORDER BY s.created_at""", (card_id,)))
    for s in sources:
        s["rects"] = loads(s.pop("rects_json"))
    discussions = rows(conn.execute(
        """SELECT d.* FROM discussions d LEFT JOIN discussion_archives a ON a.id=d.id
           WHERE d.card_id=? AND a.id IS NULL ORDER BY d.created_at""", (card_id,)))
    archives = rows(conn.execute(
        """SELECT a.*, d.title FROM discussion_archives a JOIN discussions d ON d.id=a.id
           WHERE d.card_id=? ORDER BY a.created_at DESC, a.id""", (card_id,)))
    revisions = rows(conn.execute(
        "SELECT * FROM card_revisions WHERE card_id = ? ORDER BY COALESCE(version_no, 1e9), created_at",
        (card_id,)))
    revisions = [revision_out(r) for r in revisions]
    parents = rows(conn.execute(
        """SELECT e.*, c.title AS parent_title, m.discussion_id AS origin_discussion_id
           FROM card_edges e JOIN cards c ON c.id = e.parent_card_id
           LEFT JOIN messages m ON m.id = e.origin_message_id
           WHERE e.child_card_id = ?""", (card_id,)))
    children = rows(conn.execute(
        """SELECT e.*, c.title AS child_title FROM card_edges e JOIN cards c ON c.id = e.child_card_id
           WHERE e.parent_card_id = ? ORDER BY e.created_at""", (card_id,)))
    latest = None
    if card["latest_revision_id"]:
        latest = next((r for r in revisions if r["id"] == card["latest_revision_id"]), None)
    return {**card, "sources": sources, "discussions": discussions, "discussion_archives": archives, "revisions": revisions,
            "latest_published": latest, "parents": parents, "children": children}


# Bound UTF-8 bytes as a conservative prompt budget across multilingual providers.
CONTEXT_LIMIT = 9000
HISTORY_LIMIT = 18000


def recent_messages(messages: list[dict], limit: int = HISTORY_LIMIT) -> list[dict]:
    remaining = limit
    selected = []
    for message in reversed(messages):
        content = message["content"]
        if remaining <= 0:
            break
        encoded = content.encode()
        selected.append({"role": message["role"], "content": encoded[-remaining:].decode(errors="ignore")})
        remaining -= len(encoded)
    return list(reversed(selected))


def discussion_history(messages: list[dict]) -> list[dict]:
    latest_turn = messages[-2:]
    if [message["role"] for message in latest_turn] == ["user", "assistant"]:
        question_bytes, answer_bytes = (len(message["content"].encode()) for message in latest_turn)
        if question_bytes + answer_bytes > HISTORY_LIMIT:
            # Keep both sides of the latest exchange even if the answer alone could fill the budget.
            question = recent_messages(latest_turn[:1], max(HISTORY_LIMIT // 2, HISTORY_LIMIT - answer_bytes))
            answer = recent_messages(latest_turn[1:], HISTORY_LIMIT - len(question[0]["content"].encode()))
            return question + answer
    history = recent_messages(messages)
    if history and history[0]["role"] == "assistant":
        history.pop(0)
    return history


def transcript_chunks(messages: list[dict], limit: int = HISTORY_LIMIT) -> Iterator[list[dict]]:
    """Send each part of the transcript in order, including oversized messages."""
    chunk = []
    remaining = limit
    for message in messages:
        encoded = message["content"].encode()
        while encoded:
            if len(encoded) > remaining and chunk:
                yield chunk
                chunk, remaining = [], limit
            part = encoded[:remaining].decode(errors="ignore")
            size = len(part.encode())
            chunk.append({"role": message["role"], "content": part})
            encoded = encoded[size:]
            remaining -= size
    if chunk:
        yield chunk


def build_chat_context(conn, card_id: str) -> str:
    card = get_or_404(conn, "cards", card_id)
    parts = [f"卡片主題：{card['title'][:240]}"]
    if card["latest_revision_id"]:
        rev = get_or_404(conn, "card_revisions", card["latest_revision_id"])
        parts.append(f"本卡最新已發布摘要（v{rev['version_no']}）：{rev['body'][:1800]}")
    for edge in conn.execute(
        """SELECT e.origin_quote, c.title, r.body FROM card_edges e JOIN cards c ON c.id=e.parent_card_id
           LEFT JOIN card_revisions r ON r.id=c.latest_revision_id
           WHERE e.child_card_id=? AND e.origin_quote IS NOT NULL ORDER BY e.created_at LIMIT 3""", (card_id,)
    ):
        parts.append(f"父卡：{edge['title'][:140]}；選句：「{edge['origin_quote'][:600]}」")
        if edge["body"]:
            parts.append(f"父卡已發布摘要：{edge['body'][:800]}")
    # One hop of sources supplies citation context without copying ancestor conversations.
    for source in conn.execute(
        """SELECT a.quote, a.prefix, a.suffix, a.page_index, s.note, p.title, v.label
           FROM card_sources s JOIN anchors a ON a.id=s.anchor_id
           JOIN paper_versions v ON v.id=a.version_id JOIN papers p ON p.id=v.paper_id
           WHERE s.card_id=? OR s.card_id IN
             (SELECT e.parent_card_id FROM card_edges e WHERE e.child_card_id=? AND e.origin_quote IS NOT NULL)
           ORDER BY (s.card_id=?) DESC, s.created_at LIMIT 4""", (card_id, card_id, card_id)
    ):
        parts.append(f"來源《{source['title'][:140]}》第 {source['page_index'] + 1} 頁："
                     f"{source['prefix'][-160:]}【{source['quote'][:1000]}】{source['suffix'][:160]}"
                     + (f"\n註記：{source['note'][:400]}" if source["note"] else ""))
    return "\n\n".join(parts).encode()[:CONTEXT_LIMIT].decode(errors="ignore")


# ---------------------------------------------------------------- App
# Windows 的 mimetypes 會讀登錄檔，常把 .mjs 對應成 text/plain。瀏覽器對 module script
# 做嚴格 MIME 檢查，會拒絕執行 PDF.js worker，於是 PDF 永遠載不進來。明確覆寫這些型別。
WEB_MIME_TYPES = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
}


def _register_web_mime_types() -> None:
    for suffix, mime in WEB_MIME_TYPES.items():
        mimetypes.add_type(mime, suffix)


def create_app(data_dir: str | Path | None = None, provider=None, static_dir: str | Path | None = None) -> FastAPI:
    data_dir = Path(data_dir or os.environ.get("PAPERREAD_DATA", "data")).resolve()
    db.init_db(data_dir)
    llm = provider or make_provider(data_dir=data_dir)
    codex = llm if isinstance(llm, CodexOAuthProvider) else None
    pdf_copies = PdfCopies(data_dir)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        resume = asyncio.create_task(asyncio.to_thread(pdf_copies.resume_queued))
        try:
            yield
        finally:
            await resume
            if codex:
                codex.close()

    app = FastAPI(title="Paper Reader MVP", lifespan=lifespan)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.middleware("http")
    async def local_origin(request: Request, call_next):
        origin = request.headers.get("origin")
        if origin and origin != f"{request.url.scheme}://{request.url.netloc}":
            return JSONResponse({"detail": "請從同源的本機閱讀器操作。"}, status_code=403)
        return await call_next(request)
    app.state.data_dir = data_dir
    app.state.llm = llm
    pdf_storage = Lock()

    @contextmanager
    def _conn() -> Iterator[sqlite3.Connection]:
        conn = db.connect(data_dir)
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def get_conn():
        with _conn() as c:
            yield c

    @app.exception_handler(LLMError)
    async def _llm_err(_req: Request, exc: LLMError):
        return JSONResponse({"detail": str(exc)}, status_code=502)

    # ---- 基本資訊
    @app.get("/api/health")
    def health():
        return {"ok": True, "provider": llm.name, "model": getattr(llm, "model", None),
                "data_dir": str(data_dir)}

    if codex:
        @app.get("/api/codex/status")
        def codex_status():
            return JSONResponse(codex.status(), headers={"Cache-Control": "no-store"})

        @app.post("/api/codex/login")
        def codex_login(request: Request):
            origin = request.headers.get("origin")
            same_origin = f"{request.url.scheme}://{request.url.netloc}"
            if (request.headers.get("content-type", "").split(";")[0] != "application/json"
                    or (origin and origin != same_origin)):
                raise HTTPException(403, "請從本機閱讀器頁面發起登入。")
            return JSONResponse({"authUrl": codex.start_login()}, headers={"Cache-Control": "no-store"})

    # ---- 論文
    @app.post("/api/papers/import")
    def import_pdf(background_tasks: BackgroundTasks, file: UploadFile = File(...),
                   title: str | None = Form(None), conn=Depends(get_conn)):
        data = file.file.read(100 * 1024 * 1024 + 1)
        if len(data) > 100 * 1024 * 1024:
            raise HTTPException(413, "PDF 超過 100 MiB")
        if not data.startswith(b"%PDF"):
            raise HTTPException(400, "不是 PDF 檔")
        digest = sha256_bytes(data)
        with pdf_storage:
            conn.execute("BEGIN IMMEDIATE")
            existing = row(conn.execute("SELECT * FROM paper_versions WHERE sha256 = ?", (digest,)).fetchone())
            if existing:
                paper = get_or_404(conn, "papers", existing["paper_id"])
                enqueue_pdf_copy(conn, existing["id"], background_tasks)
                conn.commit()
                return {"paper": paper, "version": existing, "deduplicated": True}
            paper = {"id": new_id(), "title": title or Path(file.filename or "paper.pdf").stem, "created_at": now()}
            conn.execute("INSERT INTO papers(id, title, created_at) VALUES (?,?,?)",
                         (paper["id"], paper["title"], paper["created_at"]))
            rel = f"pdfs/{digest}.pdf"
            vid = new_id()
            conn.execute(
                "INSERT INTO paper_versions(id,paper_id,sha256,filename,file_path,label,created_at) VALUES (?,?,?,?,?,?,?)",
                (vid, paper["id"], digest, file.filename or "paper.pdf", rel, "", now()),
            )
            with tempfile.NamedTemporaryFile(dir=data_dir / "pdfs", delete=False) as uploaded:
                temporary_path = Path(uploaded.name)
                uploaded.write(data)
            try:
                temporary_path.replace(data_dir / rel)
            finally:
                temporary_path.unlink(missing_ok=True)
            enqueue_pdf_copy(conn, vid, background_tasks)
            conn.commit()
            return {"paper": paper, "version": get_or_404(conn, "paper_versions", vid), "deduplicated": False}

    @app.get("/api/papers")
    def list_papers(conn=Depends(get_conn)):
        papers = rows(conn.execute("SELECT * FROM papers ORDER BY created_at"))
        for p in papers:
            p["versions"] = rows(conn.execute(
                "SELECT * FROM paper_versions WHERE paper_id = ? ORDER BY created_at", (p["id"],)))
        return papers

    def enqueue_pdf_copy(conn, vid: str, background_tasks: BackgroundTasks, *, retry=False):
        sql = "INSERT INTO pdf_copies(id,state) VALUES (?,'queued') ON CONFLICT(id) "
        sql += "DO UPDATE SET state='queued' WHERE state='failed'" if retry else "DO NOTHING"
        if conn.execute(sql, (vid,)).rowcount:
            background_tasks.add_task(pdf_copies.build, vid)

    def get_pdf_copy(conn, vid: str):
        get_or_404(conn, "paper_versions", vid)
        return conn.execute("SELECT state,pages_json FROM pdf_copies WHERE id=?", (vid,)).fetchone()

    @app.post("/api/versions/{vid}/copy", status_code=202)
    def prepare_pdf_copy(vid: str, background_tasks: BackgroundTasks, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        get_or_404(conn, "paper_versions", vid)
        enqueue_pdf_copy(conn, vid, background_tasks, retry=True)
        conn.commit()
        return {"ok": True}

    @app.get("/api/versions/{vid}/copy/status")
    def pdf_copy_status(vid: str, conn=Depends(get_conn)):
        copy = get_pdf_copy(conn, vid)
        state = copy["state"] if copy else "missing"
        pages = loads(copy["pages_json"]) if state == "ready" else []
        return {"state": state, "pages_needing_ocr": [p["page_index"] for p in pages if p["needs_ocr"]]}

    def ready_pdf_copy(conn, vid: str):
        copy = get_pdf_copy(conn, vid)
        if not copy or copy["state"] != "ready":
            raise HTTPException(409, "文字副本尚未就緒。")
        return loads(copy["pages_json"])

    @app.get("/api/versions/{vid}/copy")
    def download_pdf_copy(vid: str, conn=Depends(get_conn)):
        return JSONResponse({"pages": ready_pdf_copy(conn, vid)}, headers={
            "Content-Disposition": 'attachment; filename="paper-text.json"',
        })

    @app.get("/api/versions/{vid}/copy/search")
    def search_pdf_copy(vid: str, q: str = Query(min_length=1, max_length=200), conn=Depends(get_conn)):
        if not q.strip():
            raise HTTPException(422, "請輸入搜尋文字。")
        return search_pages(ready_pdf_copy(conn, vid), q)

    @app.delete("/api/papers/{pid}")
    def delete_paper(pid: str, background_tasks: BackgroundTasks, conn=Depends(get_conn)):
        with pdf_storage:
            conn.execute("BEGIN IMMEDIATE")
            get_or_404(conn, "papers", pid)
            deleted_cards = [item["card_id"] for item in conn.execute(PAPER_CARDS + """
                SELECT card_id FROM paper_cards GROUP BY card_id
                HAVING COUNT(*)=1 AND MIN(paper_id)=?""", (pid,))]
            pdfs = rows(conn.execute("SELECT id,sha256 FROM paper_versions WHERE paper_id=?", (pid,)))
            for cid in deleted_cards:
                remove_card(conn, cid, background_tasks)
            conn.execute("UPDATE cards SET paper_id=NULL WHERE paper_id=?", (pid,))
            for pdf in pdfs:
                vid = pdf["id"]
                anchor_ids = "SELECT id FROM anchors WHERE version_id=?"
                remove_sources(conn, [item["id"] for item in conn.execute(
                    f"SELECT id FROM card_sources WHERE anchor_id IN ({anchor_ids})", (vid,))])
                conn.execute(
                    f"DELETE FROM relocations WHERE target_version_id=? OR old_anchor_id IN ({anchor_ids}) "
                    f"OR new_anchor_id IN ({anchor_ids})", (vid, vid, vid))
                conn.execute(f"UPDATE vocabulary SET source_anchor_id=NULL WHERE source_anchor_id IN ({anchor_ids})", (vid,))
                conn.execute(f"UPDATE anchors SET derived_from_anchor_id=NULL WHERE derived_from_anchor_id IN ({anchor_ids})", (vid,))
                conn.execute("DELETE FROM anchors WHERE version_id=?", (vid,))
                conn.execute("DELETE FROM reading_states WHERE version_id=?", (vid,))
                conn.execute("DELETE FROM page_texts WHERE version_id=?", (vid,))
                conn.execute("DELETE FROM paper_versions WHERE id=?", (vid,))
            conn.execute("DELETE FROM papers WHERE id=?", (pid,))
            conn.commit()
            file_removed = True
            for pdf in pdfs:
                path = data_dir / "pdfs" / f"{pdf['sha256']}.pdf"
                try:
                    if path.parent != path.resolve().parent:
                        raise OSError("PDF path escapes storage")
                    path.unlink(missing_ok=True)
                except OSError:
                    logging.getLogger(__name__).warning("Unable to remove the stored copy of a deleted PDF")
                    file_removed = False
        return {"deleted_card_ids": deleted_cards, "file_removed": file_removed}

    @app.get("/api/versions/{vid}")
    def get_version(vid: str, conn=Depends(get_conn)):
        return get_or_404(conn, "paper_versions", vid)

    @app.get("/api/versions/{vid}/file")
    def get_file(vid: str, conn=Depends(get_conn)):
        v = get_or_404(conn, "paper_versions", vid)
        expected = f"pdfs/{v['sha256']}.pdf"
        path = (data_dir / expected).resolve()
        if v["file_path"] != expected or path.parent != data_dir / "pdfs" or not path.is_file():
            raise HTTPException(404, "找不到 PDF 原檔")
        return FileResponse(path, media_type="application/pdf")

    @app.get("/api/reading-states")
    def reading_states(conn=Depends(get_conn)):
        return rows(conn.execute("SELECT * FROM reading_states ORDER BY updated_at DESC"))

    @app.put("/api/versions/{vid}/reading-state")
    def save_reading_state(vid: str, body: ReadingStateIn, conn=Depends(get_conn)):
        version = get_or_404(conn, "paper_versions", vid)
        if version["page_count"] is not None and body.page_index >= version["page_count"]:
            raise HTTPException(422, "頁碼超出範圍")
        conn.execute(
            """INSERT INTO reading_states VALUES (?,?,?,?,?,?) ON CONFLICT(version_id)
            DO UPDATE SET page_index=excluded.page_index, scroll_offset=excluded.scroll_offset,
            zoom=excluded.zoom, rotation=excluded.rotation, updated_at=excluded.updated_at""",
            (vid, body.page_index, body.scroll_offset, body.zoom, body.rotation, now()),
        )
        return {"ok": True}

    @app.post("/api/versions/{vid}/parse")
    def parse_version(vid: str, body: ParseIn, conn=Depends(get_conn)):
        """接收前端 PDF.js 的逐頁文字。重新解析時檢查既有錨點，錨點 ID 不變。"""
        v = get_or_404(conn, "paper_versions", vid)
        old = page_texts(conn, vid)
        changed_pages = []
        for p in body.pages:
            h = text_hash(p.text)
            if p.page_index in old and text_hash(old[p.page_index]) != h:
                changed_pages.append(p.page_index)
            conn.execute(
                "INSERT INTO page_texts(version_id, page_index, text, text_hash) VALUES (?,?,?,?)"
                " ON CONFLICT(version_id, page_index) DO UPDATE SET text=excluded.text, text_hash=excluded.text_hash",
                (vid, p.page_index, p.text, h),
            )
        conn.execute(
            "UPDATE paper_versions SET page_count=?, extractor=?, parse_count=parse_count+1, parsed_at=? WHERE id=?",
            (body.page_count, body.extractor, now(), vid),
        )
        # 驗證錨點：偏移仍對得上引文就不動；對不上（解析器改變）才用引文＋前後文在同版本中修正偏移。
        texts = page_texts(conn, vid)
        report = {"verified": 0, "repaired": [], "unresolved": []}
        for a in rows(conn.execute("SELECT * FROM anchors WHERE version_id = ?", (vid,))):
            t = texts.get(a["page_index"], "")
            if textmatch.verify_offsets(t, a["start_offset"], a["end_offset"], a["quote"]):
                report["verified"] += 1
                continue
            res = textmatch.locate(texts, a["quote"], a["prefix"], a["suffix"])
            if res.status == "unique":
                b = res.best
                conn.execute("UPDATE anchors SET page_index=?, start_offset=?, end_offset=? WHERE id=?",
                             (b.page_index, b.start, b.end, a["id"]))
                report["repaired"].append(a["id"])
            else:
                report["unresolved"].append(a["id"])
        return {"version": get_or_404(conn, "paper_versions", v["id"]), "changed_pages": changed_pages,
                "anchors": report}

    @app.get("/api/versions/{vid}/text")
    def get_text(vid: str, conn=Depends(get_conn)):
        get_or_404(conn, "paper_versions", vid)
        return [{"page_index": k, "text": t} for k, t in sorted(page_texts(conn, vid).items())]

    @app.get("/api/versions/{vid}/anchors")
    def version_anchors(vid: str, conn=Depends(get_conn)):
        """閱讀器標記：本版本的錨點、連到的卡片（含最新已發布摘要），以及待確認的換版候選。"""
        get_or_404(conn, "paper_versions", vid)
        anchors = [anchor_out(a) for a in rows(conn.execute(
            """SELECT a.*, EXISTS(SELECT 1 FROM vocabulary v WHERE v.source_anchor_id=a.id) AS in_vocabulary
               FROM anchors a WHERE a.version_id=? ORDER BY a.page_index, a.start_offset""", (vid,)))]
        for a in anchors:
            a["in_vocabulary"] = bool(a["in_vocabulary"])
            a["cards"] = rows(conn.execute(
                """SELECT c.id AS card_id, c.title, s.id AS source_id, s.note, s.link_kind, r.version_no AS published_version,
                          r.body AS published_body, r.id AS published_revision_id
                   FROM card_sources s JOIN cards c ON c.id = s.card_id
                   LEFT JOIN card_revisions r ON r.id = c.latest_revision_id
                   WHERE s.anchor_id = ?""", (a["id"],)))
        pending = rows(conn.execute(
            """SELECT r.*, a.quote, c.title AS card_title, s.card_id FROM relocations r
               JOIN anchors a ON a.id = r.old_anchor_id JOIN card_sources s ON s.id = r.source_id
               JOIN cards c ON c.id = s.card_id
               WHERE r.target_version_id = ? AND r.status IN ('ambiguous','not_found')""", (vid,)))
        for p in pending:
            p["candidates"] = loads(p.pop("candidates_json"))
        return {"anchors": anchors, "pending_relocations": pending}

    # ---- 錨點
    @app.post("/api/anchors")
    def post_anchor(a: AnchorIn, conn=Depends(get_conn)):
        return create_anchor(conn, a)

    @app.get("/api/anchors/{aid}")
    def get_anchor(aid: str, conn=Depends(get_conn)):
        return anchor_out(get_or_404(conn, "anchors", aid))

    @app.put("/api/anchors/{aid}/geometry")
    def put_geometry(aid: str, g: GeometryIn, conn=Depends(get_conn)):
        get_or_404(conn, "anchors", aid)
        conn.execute("UPDATE anchors SET rects_json=? WHERE id=?", (json.dumps(g.rects), aid))
        return anchor_out(get_or_404(conn, "anchors", aid))

    # ---- 換版重新定位
    @app.post("/api/papers/{pid}/relocate")
    def relocate(pid: str, body: RelocateIn, conn=Depends(get_conn)):
        src_v = get_or_404(conn, "paper_versions", body.from_version_id)
        dst_v = get_or_404(conn, "paper_versions", body.to_version_id)
        if src_v["paper_id"] != pid or src_v["id"] == dst_v["id"]:
            raise HTTPException(400, "請提供此論文的來源 PDF 和另一份目標 PDF。")
        texts = page_texts(conn, dst_v["id"])
        if not texts:
            raise HTTPException(409, "目標版本尚未解析")
        results = []
        for s in rows(conn.execute(
            """SELECT s.*, a.quote, a.prefix, a.suffix FROM card_sources s JOIN anchors a ON a.id = s.anchor_id
               WHERE a.version_id = ?""", (src_v["id"],))):
            prior = row(conn.execute(
                "SELECT * FROM relocations WHERE source_id = ? AND target_version_id = ?",
                (s["id"], dst_v["id"])).fetchone())
            if prior and prior["status"] in ("auto", "confirmed"):
                results.append({"source_id": s["id"], "status": prior["status"], "relocation_id": prior["id"],
                                "new_anchor_id": prior["new_anchor_id"]})
                continue
            res = textmatch.locate(texts, s["quote"], s["prefix"], s["suffix"])
            cands = [c.to_dict() for c in res.candidates]
            rid = prior["id"] if prior else new_id()
            new_anchor_id = None
            status = {"unique": "auto"}.get(res.status, res.status)
            if res.status == "unique":
                b = res.best
                na = create_anchor(conn, AnchorIn(version_id=dst_v["id"], page_index=b.page_index, start=b.start,
                                                  end=b.end, quote=texts[b.page_index][b.start:b.end]),
                                   derived_from=s["anchor_id"])
                create_source(conn, s["card_id"], na["id"], s["note"], derived_from=s["id"], link_kind=s["link_kind"])
                new_anchor_id = na["id"]
            if prior:
                conn.execute("UPDATE relocations SET status=?, candidates_json=?, new_anchor_id=? WHERE id=?",
                             (status, json.dumps(cands, ensure_ascii=False), new_anchor_id, rid))
            else:
                conn.execute(
                    "INSERT INTO relocations(id, source_id, old_anchor_id, target_version_id, status,"
                    " candidates_json, new_anchor_id, created_at, resolved_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    (rid, s["id"], s["anchor_id"], dst_v["id"], status, json.dumps(cands, ensure_ascii=False),
                     new_anchor_id, now(), now() if new_anchor_id else None))
            results.append({"source_id": s["id"], "status": status, "relocation_id": rid,
                            "new_anchor_id": new_anchor_id, "candidates": cands})
        return {"results": results}

    @app.post("/api/relocations/{rid}/confirm")
    def confirm_relocation(rid: str, body: ConfirmIn, conn=Depends(get_conn)):
        r = get_or_404(conn, "relocations", rid)
        if r["status"] not in ("ambiguous",):
            raise HTTPException(409, f"狀態為 {r['status']}，不需確認")
        cands = loads(r["candidates_json"])
        if not 0 <= body.candidate_index < len(cands):
            raise HTTPException(422, "候選索引超出範圍")
        c = cands[body.candidate_index]
        texts = page_texts(conn, r["target_version_id"])
        src = get_or_404(conn, "card_sources", r["source_id"])
        na = create_anchor(conn, AnchorIn(version_id=r["target_version_id"], page_index=c["page_index"],
                                          start=c["start"], end=c["end"],
                                          quote=texts[c["page_index"]][c["start"]:c["end"]]),
                           derived_from=r["old_anchor_id"])
        ns = create_source(conn, src["card_id"], na["id"], src["note"], derived_from=src["id"], link_kind=src["link_kind"])
        conn.execute("UPDATE relocations SET status='confirmed', new_anchor_id=?, resolved_at=? WHERE id=?",
                     (na["id"], now(), rid))
        return {"relocation": get_or_404(conn, "relocations", rid), "anchor": na, "source": ns}

    @app.post("/api/relocations/{rid}/resolve")
    def resolve_with_selection(rid: str, body: AnchorIn, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        relocation = get_or_404(conn, "relocations", rid)
        if relocation["status"] not in {"not_found", "ambiguous"}:
            raise HTTPException(409, "此來源已定位。")
        if body.version_id != relocation["target_version_id"]:
            raise HTTPException(422, "請在目標 PDF 版本選取原文。")
        source = get_or_404(conn, "card_sources", relocation["source_id"])
        anchor = create_anchor(conn, body, derived_from=relocation["old_anchor_id"])
        new_source = create_source(conn, source["card_id"], anchor["id"], source["note"],
                                   derived_from=source["id"], link_kind=source["link_kind"])
        conn.execute("UPDATE relocations SET status='confirmed',new_anchor_id=?,resolved_at=? WHERE id=?",
                     (anchor["id"], now(), rid))
        return {"anchor": anchor, "source": new_source}

    # ---- 卡片
    @app.post("/api/cards")
    def post_card(body: CardIn, conn=Depends(get_conn)):
        if body.paper_id is not None:
            get_or_404(conn, "papers", body.paper_id)
            if body.anchor and get_or_404(conn, "paper_versions", body.anchor.version_id)["paper_id"] != body.paper_id:
                raise HTTPException(422, "來源必須屬於所選論文。")
        card, _ = create_card(conn, body.title, body.paper_id)
        if body.anchor:
            a = create_anchor(conn, body.anchor)
            create_source(conn, card["id"], a["id"], body.note)
        return card_detail(conn, card["id"])

    @app.get("/api/cards")
    def list_cards(conn=Depends(get_conn)):
        result = rows(conn.execute(PAPER_CARDS + """
            SELECT c.*, (SELECT COUNT(*) FROM card_sources s WHERE s.card_id=c.id) AS source_count,
                   r.version_no AS published_version,
                   (SELECT json_group_array(paper_id) FROM
                     (SELECT paper_id FROM paper_cards WHERE card_id=c.id ORDER BY paper_id)) AS paper_ids
            FROM cards c LEFT JOIN card_revisions r ON r.id=c.latest_revision_id ORDER BY c.created_at"""))
        for card in result:
            card["paper_ids"] = loads(card["paper_ids"])
        return result

    @app.get("/api/cards/{cid}")
    def get_card(cid: str, conn=Depends(get_conn)):
        return card_detail(conn, cid)

    @app.patch("/api/cards/{cid}")
    def rename_card(cid: str, body: CardRenameIn, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        get_or_404(conn, "cards", cid)
        conn.execute("UPDATE cards SET title=?,updated_at=? WHERE id=?", (body.title, now(), cid))
        conn.commit()
        return card_detail(conn, cid)

    @app.delete("/api/cards/{cid}")
    def delete_card(cid: str, background_tasks: BackgroundTasks, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        get_or_404(conn, "cards", cid)
        remove_card(conn, cid, background_tasks)
        conn.commit()
        return {"ok": True}

    def remove_sources(conn, ids: list[str]):
        sources = json.dumps(ids)
        conn.execute("DELETE FROM relocations WHERE source_id IN (SELECT value FROM json_each(?))", (sources,))
        conn.execute(
            "UPDATE card_sources SET derived_from_source_id=NULL "
            "WHERE derived_from_source_id IN (SELECT value FROM json_each(?))", (sources,))
        conn.execute("DELETE FROM card_sources WHERE id IN (SELECT value FROM json_each(?))", (sources,))

    def remove_card(conn, cid: str, background_tasks: BackgroundTasks):
        if codex:
            for discussion in conn.execute("SELECT id FROM discussions WHERE card_id=?", (cid,)):
                background_tasks.add_task(codex.discard_discussion, discussion["id"])
        conn.execute("DELETE FROM discussion_archives WHERE id IN (SELECT id FROM discussions WHERE card_id=?)", (cid,))
        conn.execute("DELETE FROM card_edges WHERE parent_card_id=? OR child_card_id=?", (cid, cid))
        conn.execute("DELETE FROM card_revisions WHERE card_id=?", (cid,))
        conn.execute("DELETE FROM messages WHERE discussion_id IN (SELECT id FROM discussions WHERE card_id=?)", (cid,))
        conn.execute("DELETE FROM discussions WHERE card_id=?", (cid,))
        remove_sources(conn, [item["id"] for item in conn.execute("SELECT id FROM card_sources WHERE card_id=?", (cid,))])
        conn.execute("DELETE FROM cards WHERE id=?", (cid,))

    @app.post("/api/cards/{cid}/sources")
    def add_source(cid: str, body: SourceIn, conn=Depends(get_conn)):
        get_or_404(conn, "cards", cid)
        a = create_anchor(conn, body.anchor)
        create_source(conn, cid, a["id"], body.note, link_kind="linked")
        return card_detail(conn, cid)

    @app.put("/api/sources/{sid}/note")
    def put_note(sid: str, body: NoteIn, conn=Depends(get_conn)):
        get_or_404(conn, "card_sources", sid)
        conn.execute("UPDATE card_sources SET note=? WHERE id=?", (body.note, sid))
        return get_or_404(conn, "card_sources", sid)

    @app.post("/api/cards/{cid}/discussions")
    def add_discussion(cid: str, body: DiscussionIn, conn=Depends(get_conn)):
        get_or_404(conn, "cards", cid)
        return create_discussion(conn, cid, body.title)

    @app.get("/api/discussions/{did}/messages")
    def get_messages(did: str, conn=Depends(get_conn)):
        get_or_404(conn, "discussions", did)
        return rows(conn.execute("SELECT * FROM messages WHERE discussion_id = ? ORDER BY seq", (did,)))

    @app.get("/api/messages/{mid}")
    def get_message(mid: str, conn=Depends(get_conn)):
        m = get_or_404(conn, "messages", mid)
        d = get_or_404(conn, "discussions", m["discussion_id"])
        return {**m, "card_id": d["card_id"]}

    def active_discussion(conn, did: str):
        discussion = get_or_404(conn, "discussions", did)
        if conn.execute("SELECT 1 FROM discussion_archives WHERE id=?", (did,)).fetchone():
            raise HTTPException(409, "這個討論串已總結。請重新載入並切換到新討論串。")
        return discussion

    def discussion_input(conn, did: str):
        discussion = active_discussion(conn, did)
        messages = rows(conn.execute(
            "SELECT id, role, content FROM messages WHERE discussion_id=? ORDER BY seq", (did,)))
        return build_chat_context(conn, discussion["card_id"]), discussion_history(messages), len(messages), (
            messages[-1]["id"] if messages else None)

    def answer_turn(did, previous_id, answer_id, ctx, history, question, emit=None, cancelled=None):
        if codex:
            return codex.chat_in_discussion(did, previous_id, answer_id, ctx, history, question, emit, cancelled)
        if emit:
            return llm.chat_stream(ctx, history, question, emit, cancelled)
        return llm.chat(ctx, history, question)

    def save_turn(conn, did: str, user: str, res, expected: int, answer_id: str):
        if not res.text.strip():
            raise LLMError("模型未回傳文字，請重試。")
        conn.execute("BEGIN IMMEDIATE")
        active_discussion(conn, did)
        count = conn.execute("SELECT COUNT(*) FROM messages WHERE discussion_id=?", (did,)).fetchone()[0]
        if count != expected:
            raise HTTPException(409, "討論已更新，請重新載入後再送出。")
        log_llm(conn, "chat", res)
        out = []
        for seq, (role, content, prov) in enumerate(
                (("user", user, None), ("assistant", res.text, res.provider)), start=count):
            mid = answer_id if role == "assistant" else new_id()
            conn.execute(
                "INSERT INTO messages(id, discussion_id, seq, role, content, provider, created_at) VALUES (?,?,?,?,?,?,?)",
                (mid, did, seq, role, content, prov, now()))
            out.append(get_or_404(conn, "messages", mid))
        return out

    @app.post("/api/discussions/{did}/messages")
    def post_message(did: str, body: MessageIn, conn=Depends(get_conn)):
        if not body.content.strip():
            raise HTTPException(422, "請輸入問題。")
        ctx, history, count, previous_id = discussion_input(conn, did)
        answer_id = new_id()
        result = answer_turn(did, previous_id, answer_id, ctx, history, body.content)
        return save_turn(conn, did, body.content, result, count, answer_id)

    @app.post("/api/discussions/{did}/stream")
    async def stream_message(did: str, body: MessageIn):
        if not body.content.strip():
            raise HTTPException(422, "請輸入問題。")
        with _conn() as conn:
            ctx, history, count, previous_id = discussion_input(conn, did)
        answer_id = new_id()
        events: asyncio.Queue = asyncio.Queue()
        cancelled = Event()
        loop = asyncio.get_running_loop()

        def emit(event):
            if not cancelled.is_set() and not loop.is_closed():
                loop.call_soon_threadsafe(events.put_nowait, event)

        def worker():
            try:
                result = answer_turn(did, previous_id, answer_id, ctx, history, body.content,
                                     lambda delta: emit({"type": "delta", "text": delta}), cancelled.is_set)
                if cancelled.is_set():
                    return
                with _conn() as conn:
                    messages = save_turn(conn, did, body.content, result, count, answer_id)
                emit({"type": "complete", "messages": messages})
            except (LLMError, HTTPException) as exc:
                emit({"type": "error", "message": exc.detail if isinstance(exc, HTTPException) else str(exc)})
            except Exception:
                emit({"type": "error", "message": "無法完成模型回覆，請檢查模型狀態後重試。"})
            finally:
                emit(None)

        async def generate():
            task = asyncio.create_task(asyncio.to_thread(worker))
            try:
                while (event := await events.get()) is not None:
                    yield json.dumps(event, ensure_ascii=False) + "\n"
            finally:
                cancelled.set()
                task.cancel()

        return StreamingResponse(generate(), media_type="application/x-ndjson",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    @app.post("/api/cards/{cid}/branch")
    def branch(cid: str, body: BranchIn, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        get_or_404(conn, "cards", cid)
        if bool(body.message_id) == bool(body.revision_id):
            raise HTTPException(422, "請選擇一個回答或已發布摘要作為來源。")
        if body.message_id:
            message = get_or_404(conn, "messages", body.message_id)
            discussion = get_or_404(conn, "discussions", message["discussion_id"])
            if discussion["card_id"] != cid or message["role"] != "assistant":
                raise HTTPException(422, "來源必須是本卡的回答。")
            text = message["content"]
        else:
            revision = get_or_404(conn, "card_revisions", body.revision_id)
            if revision["card_id"] != cid or revision["status"] != "published":
                raise HTTPException(422, "來源必須是本卡已發布的摘要。")
            text = revision["body"]
        if body.end > len(text) or text[body.start:body.end] != body.quote or not body.quote.strip():
            raise HTTPException(422, "選句與來源偏移不一致")
        if body.target_id:
            target = get_or_404(conn, "cards", body.target_id)
        else:
            if body.title is None:
                raise HTTPException(422, "請輸入子卡片名稱。")
            if body.paper_id is not None and not conn.execute(
                PAPER_CARDS + "SELECT 1 FROM paper_cards WHERE card_id=? AND paper_id=?", (cid, body.paper_id)
            ).fetchone():
                raise HTTPException(422, "父卡不屬於所選論文。")
            target, _ = create_card(conn, body.title, body.paper_id)
        if target["id"] == cid:
            raise HTTPException(422, "請選擇另一張卡片。")
        conn.execute(
            """INSERT INTO card_edges(id, parent_card_id, child_card_id, kind, origin_message_id,
               origin_revision_id, origin_quote, origin_start, origin_end, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (new_id(), cid, target["id"], body.kind, body.message_id, body.revision_id, body.quote,
             body.start, body.end, now()),
        )
        return card_detail(conn, target["id"])

    @app.post("/api/cards/{cid}/edges")
    def add_edge(cid: str, body: EdgeIn, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        get_or_404(conn, "cards", cid)
        get_or_404(conn, "cards", body.target_id)
        if cid == body.target_id:
            raise HTTPException(422, "請選擇另一張卡片。")
        prior = row(conn.execute(
            """SELECT * FROM card_edges WHERE parent_card_id=? AND child_card_id=? AND kind=?
               AND origin_message_id IS NULL AND origin_revision_id IS NULL""",
            (cid, body.target_id, body.kind)).fetchone())
        if prior:
            return prior
        eid = new_id()
        conn.execute(
            "INSERT INTO card_edges(id,parent_card_id,child_card_id,kind,created_at) VALUES (?,?,?,?,?)",
            (eid, cid, body.target_id, body.kind, now()),
        )
        return get_or_404(conn, "card_edges", eid)

    @app.get("/api/graph")
    def graph(paper_id: str | None = None, conn=Depends(get_conn)):
        if paper_id:
            get_or_404(conn, "papers", paper_id)
        nodes = rows(conn.execute(PAPER_CARDS + """
            SELECT c.id,c.title FROM cards c
            WHERE :paper_id IS NULL
               OR (:paper_id='' AND NOT EXISTS (SELECT 1 FROM paper_cards p WHERE p.card_id=c.id))
               OR EXISTS (SELECT 1 FROM paper_cards p WHERE p.card_id=c.id AND p.paper_id=:paper_id)
            ORDER BY c.created_at,c.id""", {"paper_id": paper_id}))
        ids = {node["id"] for node in nodes}
        edges = rows(conn.execute("SELECT id,parent_card_id,child_card_id,kind FROM card_edges ORDER BY created_at,id"))
        return {"nodes": nodes, "edges": [
            edge for edge in edges if edge["parent_card_id"] in ids and edge["child_card_id"] in ids]}

    # ---- 摘要版本
    def insert_draft(conn, cid: str, did: str, body: str, messages: list[dict]) -> dict:
        rid, stamp = new_id(), now()
        conn.execute(
            "INSERT INTO card_revisions(id, card_id, status, version_no, body, source_discussion_id,"
            " supporting_message_ids, created_at, updated_at) VALUES (?,?,'draft',NULL,?,?,?,?,?)",
            (rid, cid, body, did, json.dumps([message["id"] for message in messages]), stamp, stamp))
        return revision_out(get_or_404(conn, "card_revisions", rid))

    @app.post("/api/cards/{cid}/drafts")
    def make_draft(cid: str, body: DraftIn, conn=Depends(get_conn)):
        card = get_or_404(conn, "cards", cid)
        did = body.discussion_id
        if not did:
            default = conn.execute(
                """SELECT d.id FROM discussions d LEFT JOIN discussion_archives a ON a.id=d.id
                   WHERE d.card_id=? AND a.id IS NULL ORDER BY d.created_at LIMIT 1""", (cid,)).fetchone()
            if not default:
                raise HTTPException(404, "找不到未總結的討論串。")
            did = default["id"]
        d = active_discussion(conn, did)
        if d["card_id"] != cid:
            raise HTTPException(400, "討論不屬於此卡")
        msgs = rows(conn.execute("SELECT id, role, content FROM messages WHERE discussion_id = ? ORDER BY seq", (did,)))
        res = llm.summarize(card["title"], recent_messages(msgs), build_chat_context(conn, cid))
        conn.execute("BEGIN IMMEDIATE")
        active_discussion(conn, did)
        log_llm(conn, "summarize", res)
        return insert_draft(conn, cid, did, res.text, msgs)

    @app.put("/api/revisions/{rid}")
    def edit_revision(rid: str, body: RevisionEditIn, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        r = get_or_404(conn, "card_revisions", rid)
        if r["status"] != "draft":
            raise HTTPException(409, "已發布版本不可修改，請建立新草稿")
        conn.execute("UPDATE card_revisions SET body=?, updated_at=? WHERE id=?", (body.body, now(), rid))
        return revision_out(get_or_404(conn, "card_revisions", rid))

    def publish_draft(conn, rid: str):
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        r = get_or_404(conn, "card_revisions", rid)
        if r["status"] != "draft":
            raise HTTPException(409, "此版本已發布")
        n = conn.execute("SELECT COALESCE(MAX(version_no), 0) FROM card_revisions WHERE card_id = ?",
                         (r["card_id"],)).fetchone()[0]
        conn.execute("UPDATE card_revisions SET status='published', version_no=?, published_at=? WHERE id=?",
                     (n + 1, now(), rid))
        conn.execute("UPDATE cards SET latest_revision_id=?,updated_at=? WHERE id=?", (rid, now(), r["card_id"]))
        return revision_out(get_or_404(conn, "card_revisions", rid))

    @app.post("/api/revisions/{rid}/publish")
    def publish(rid: str, conn=Depends(get_conn)):
        return publish_draft(conn, rid)

    @app.post("/api/discussions/{did}/archive")
    def archive_discussion(did: str, background_tasks: BackgroundTasks, conn=Depends(get_conn)):
        discussion = active_discussion(conn, did)
        cid = discussion["card_id"]
        title = get_or_404(conn, "cards", cid)["title"]
        messages = rows(conn.execute(
            "SELECT id, role, content FROM messages WHERE discussion_id=? ORDER BY seq", (did,)))
        if not messages:
            raise HTTPException(422, "至少完成一輪問答才能總結。")
        context = build_chat_context(conn, cid)
        recaps = [llm.summarize(title, chunk, context, detailed=True)
                  for chunk in transcript_chunks(messages)]
        if not recaps or any(not part.text.strip() for part in recaps):
            raise LLMError("模型未產出完整的總結。請重試。")
        recap = recaps[0].text if len(recaps) == 1 else "\n\n".join(
            f"### 第 {index} 段\n\n{part.text}" for index, part in enumerate(recaps, start=1))
        summaries = []
        for chunk in transcript_chunks([{"role": "assistant", "content": part.text} for part in recaps],
                                       limit=HISTORY_LIMIT // 2):
            previous = [{"role": "assistant", "content": summaries[-1].text}] if summaries else []
            summary = llm.summarize(title, recent_messages(previous, HISTORY_LIMIT // 2) + chunk, context)
            if not summary.text.strip():
                raise LLMError("模型未產出可用的摘要。請重試。")
            summaries.append(summary)

        conn.execute("BEGIN IMMEDIATE")
        active_discussion(conn, did)
        count = conn.execute("SELECT COUNT(*) FROM messages WHERE discussion_id=?", (did,)).fetchone()[0]
        if count != len(messages):
            raise HTTPException(409, "討論在總結期間已更新，請重新載入後再總結。")
        draft = insert_draft(conn, cid, did, summaries[-1].text, messages)
        revision = publish_draft(conn, draft["id"])
        replacement = create_discussion(conn, cid, discussion["title"])
        conn.execute(
            "INSERT INTO discussion_archives(id,replacement_id,revision_id,recap,created_at) VALUES (?,?,?,?,?)",
            (did, replacement["id"], revision["id"], recap, now()))
        for result in (*recaps, *summaries):
            log_llm(conn, "summarize", result)
        conn.commit()
        if codex:
            background_tasks.add_task(codex.discard_discussion, did)
        return {"discussion": replacement, "revision": revision}

    @app.delete("/api/revisions/{rid}")
    def discard_draft(rid: str, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        if get_or_404(conn, "card_revisions", rid)["status"] != "draft":
            raise HTTPException(409, "只能取消草稿。")
        conn.execute("DELETE FROM card_revisions WHERE id=? AND status='draft'", (rid,))
        return {"ok": True}

    @app.post("/api/revisions/{rid}/restore")
    def restore_revision(rid: str, conn=Depends(get_conn)):
        conn.execute("BEGIN IMMEDIATE")
        old = get_or_404(conn, "card_revisions", rid)
        if old["status"] != "published":
            raise HTTPException(422, "只能回復已發布版本。")
        new = new_id()
        stamp = now()
        conn.execute(
            """INSERT INTO card_revisions(id, card_id, status, body, source_discussion_id,
               supporting_message_ids, created_at, updated_at) VALUES (?,?,'draft',?,?,?,?,?)""",
            (new, old["card_id"], old["body"], old["source_discussion_id"],
             old["supporting_message_ids"], stamp, stamp),
        )
        return publish_draft(conn, new)

    @app.get("/api/revisions/{rid}")
    def get_revision(rid: str, conn=Depends(get_conn)):
        return revision_out(get_or_404(conn, "card_revisions", rid))

    # ---- 查詞與翻譯：只送出使用者選取的字串
    @app.post("/api/lookup")
    def lookup(body: LookupIn, conn=Depends(get_conn)):
        term = body.term.strip()
        if not term or len(term.split()) > 4:
            raise HTTPException(422, "查詞只接受單字或短語")
        res = llm.lookup(term)
        log_llm(conn, "lookup", res)
        return {"term": term, "result": res.text, "provider": res.provider, "model": res.model,
                "definitionSource": "fake" if res.provider == "fake" else "ai"}

    @app.get("/api/vocabulary")
    def list_vocabulary(conn=Depends(get_conn)):
        return rows(conn.execute("SELECT * FROM vocabulary ORDER BY created_at DESC"))

    @app.post("/api/vocabulary")
    def save_vocabulary(body: VocabularyIn, conn=Depends(get_conn)):
        if not body.term.strip() or not body.definition.strip():
            raise HTTPException(422, "請提供詞條及解釋")
        aid = create_anchor(conn, body.source)["id"] if body.source else None
        vid = new_id()
        conn.execute("INSERT INTO vocabulary VALUES (?,?,?,?,?,?,?)",
                     (vid, body.term.strip(), body.definition, aid, body.provider, body.model, now()))
        return get_or_404(conn, "vocabulary", vid)

    @app.post("/api/translate")
    def translate(body: TranslateIn, conn=Depends(get_conn)):
        text = body.text.strip()
        if not text:
            raise HTTPException(422, "沒有選取內容")
        model = getattr(llm, "model", None)
        key = sha256_bytes(json.dumps([llm.name, model, body.mode, text, body.context],
                                     ensure_ascii=False).encode())
        cached = row(conn.execute("SELECT * FROM translations WHERE id=?", (key,)).fetchone())
        if cached:
            return {"source": text, "result": cached["translated_text"], "explanation": cached["explanation"],
                    "provider": cached["provider"], "model": cached["model"], "cached": True}
        res = llm.translate(text) if body.mode == "literal" and not body.context else llm.translate(
            text, body.mode, body.context)
        result, explanation = res.text, None
        if body.mode == "deep":
            result, sep, extra = res.text.strip().partition(DEEP_SEPARATOR)
            if not sep or not result.strip() or not extra.strip():
                raise LLMError("深度理解回覆未能區分譯文與補充，請重試。")
            explanation = extra.strip()
        log_llm(conn, "translate", res)
        conn.execute("INSERT OR IGNORE INTO translations VALUES (?,?,?,?,?,?,?)",
                     (key, res.provider, res.model, body.mode, result, explanation, now()))
        return {"source": text, "result": result, "explanation": explanation,
                "provider": res.provider, "model": res.model, "cached": False}

    @app.get("/api/llm-log")
    def llm_log(limit: int = 20, conn=Depends(get_conn)):
        out = rows(conn.execute("SELECT * FROM llm_log ORDER BY created_at DESC LIMIT ?", (limit,)))
        for r in out:
            r["request"] = loads(r.pop("request_json"))
        return out

    # ---- 備份
    @app.get("/api/backup/export")
    def export_backup():
        fd, tmp = tempfile.mkstemp(suffix=".zip", prefix="paperread-backup-")
        os.close(fd)
        with pdf_storage:
            manifest = backup.export_archive(data_dir, Path(tmp))
        name = f"paperread-backup-{manifest['created_at'][:19].replace(':', '').replace('-', '')}.zip"
        return FileResponse(tmp, media_type="application/zip", filename=name,
                            background=BackgroundTask(os.unlink, tmp))

    # ---- 前端靜態檔
    _register_web_mime_types()
    sd = Path(static_dir) if static_dir else Path(__file__).resolve().parents[2] / "frontend" / "dist"
    if sd.is_dir():
        app.mount("/", StaticFiles(directory=sd, html=True), name="static")

    return app
