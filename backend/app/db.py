"""SQLite 資料層：連線、Schema 與小工具。

所有實體都有自己的全域 ID（UUID 字串），以便卡片、來源、對話與摘要版本可以各自被引用。
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = 6

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS papers (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 同一論文的不同 PDF 版本。以 sha256 辨識同一檔案，重開或重複匯入時沿用既有版本。
CREATE TABLE IF NOT EXISTS paper_versions (
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id),
  sha256 TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  file_path TEXT NOT NULL,          -- 相對於資料目錄，跨平台可攜
  label TEXT NOT NULL,
  page_count INTEGER,
  parse_count INTEGER NOT NULL DEFAULT 0,
  extractor TEXT,
  created_at TEXT NOT NULL,
  parsed_at TEXT
);

-- 前端以 PDF.js 解析出的逐頁文字。錨點的字元偏移以此為準。
CREATE TABLE IF NOT EXISTS page_texts (
  version_id TEXT NOT NULL REFERENCES paper_versions(id),
  page_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  PRIMARY KEY (version_id, page_index)
);

-- 錨點：PDF 版本＋頁碼＋未旋轉頁面上的正規化矩形＋引文與前後文＋頁內字元偏移。
CREATE TABLE IF NOT EXISTS anchors (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES paper_versions(id),
  page_index INTEGER NOT NULL,
  rects_json TEXT NOT NULL,         -- [[x0,y0,x1,y1],...]，0..1，左上為原點，未旋轉頁面
  quote TEXT NOT NULL,
  prefix TEXT NOT NULL,
  suffix TEXT NOT NULL,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  derived_from_anchor_id TEXT REFERENCES anchors(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  latest_revision_id TEXT,          -- 最新已發布版本指標
  created_at TEXT NOT NULL
);

-- 卡片與錨點的多對多關係，每個來源有一筆專屬註記。
CREATE TABLE IF NOT EXISTS card_sources (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id),
  anchor_id TEXT NOT NULL REFERENCES anchors(id),
  note TEXT NOT NULL DEFAULT '',
  derived_from_source_id TEXT REFERENCES card_sources(id),
  created_at TEXT NOT NULL,
  UNIQUE (card_id, anchor_id)
);

-- 卡片之間的關係。分支子卡保存引發分支的訊息與選句（含訊息內偏移）。
CREATE TABLE IF NOT EXISTS card_edges (
  id TEXT PRIMARY KEY,
  parent_card_id TEXT NOT NULL REFERENCES cards(id),
  child_card_id TEXT NOT NULL REFERENCES cards(id),
  kind TEXT NOT NULL,
  origin_message_id TEXT REFERENCES messages(id),
  origin_quote TEXT,
  origin_start INTEGER,
  origin_end INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS discussions (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id),
  title TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  discussion_id TEXT NOT NULL REFERENCES discussions(id),
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  provider TEXT,
  created_at TEXT NOT NULL
);

-- 摘要版本。草稿 version_no 為 NULL；發布時在交易中取號並更新 cards.latest_revision_id。
CREATE TABLE IF NOT EXISTS card_revisions (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id),
  status TEXT NOT NULL CHECK (status IN ('draft','published')),
  version_no INTEGER,
  body TEXT NOT NULL,
  source_discussion_id TEXT REFERENCES discussions(id),
  supporting_message_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT,
  UNIQUE (card_id, version_no)
);

-- 換版重新定位紀錄。多解時保留舊來源並存放候選，待使用者確認。
CREATE TABLE IF NOT EXISTS relocations (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES card_sources(id),
  old_anchor_id TEXT NOT NULL REFERENCES anchors(id),
  target_version_id TEXT NOT NULL REFERENCES paper_versions(id),
  status TEXT NOT NULL,             -- auto | ambiguous | not_found | confirmed
  candidates_json TEXT NOT NULL DEFAULT '[]',
  new_anchor_id TEXT REFERENCES anchors(id),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (source_id, target_version_id)
);

-- 送往語言模型的請求紀錄，用來檢查「只送出所選內容」。
CREATE TABLE IF NOT EXISTS llm_log (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  request_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_anchor_version ON anchors(version_id);
CREATE INDEX IF NOT EXISTS idx_source_card ON card_sources(card_id);
CREATE INDEX IF NOT EXISTS idx_source_anchor ON card_sources(anchor_id);
CREATE INDEX IF NOT EXISTS idx_msg_disc ON messages(discussion_id, seq);
CREATE INDEX IF NOT EXISTS idx_rev_card ON card_revisions(card_id);
"""


MIGRATION_V2 = (
    """CREATE TABLE reading_states (
        version_id TEXT PRIMARY KEY REFERENCES paper_versions(id),
        page_index INTEGER NOT NULL CHECK (page_index >= 0),
        scroll_offset REAL NOT NULL CHECK (scroll_offset BETWEEN 0 AND 1),
        zoom REAL NOT NULL CHECK (zoom BETWEEN 0.5 AND 3),
        rotation INTEGER NOT NULL CHECK (rotation IN (0, 90, 180, 270)),
        updated_at TEXT NOT NULL
    )""",
    """CREATE TABLE vocabulary (
        id TEXT PRIMARY KEY, term TEXT NOT NULL, definition TEXT NOT NULL,
        source_anchor_id TEXT REFERENCES anchors(id),
        provider TEXT NOT NULL, model TEXT, created_at TEXT NOT NULL
    )""",
    """CREATE TABLE translations (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT, mode TEXT NOT NULL,
        translated_text TEXT NOT NULL, explanation TEXT, created_at TEXT NOT NULL
    )""",
    "ALTER TABLE cards ADD COLUMN status TEXT NOT NULL DEFAULT 'permanent' CHECK (status='permanent')",
    "ALTER TABLE cards ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''",
    "UPDATE cards SET updated_at=created_at WHERE updated_at=''",
    """CREATE TRIGGER IF NOT EXISTS latest_revision_in_card
       BEFORE UPDATE OF latest_revision_id ON cards WHEN NEW.latest_revision_id IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM card_revisions WHERE id=NEW.latest_revision_id
                      AND card_id=NEW.id AND status='published')
       BEGIN SELECT RAISE(ABORT, 'invalid current revision'); END""",
    "ALTER TABLE card_sources ADD COLUMN link_kind TEXT NOT NULL DEFAULT 'created' CHECK (link_kind IN ('created', 'linked'))",
    "ALTER TABLE card_edges ADD COLUMN origin_revision_id TEXT REFERENCES card_revisions(id)",
    "CREATE INDEX IF NOT EXISTS idx_edges_parent ON card_edges(parent_card_id)",
    "CREATE INDEX IF NOT EXISTS idx_edges_child ON card_edges(child_card_id)",
)

MIGRATION_V3 = (
    """CREATE TABLE discussion_archives (
        id TEXT PRIMARY KEY REFERENCES discussions(id),
        replacement_id TEXT NOT NULL UNIQUE REFERENCES discussions(id),
        revision_id TEXT NOT NULL UNIQUE REFERENCES card_revisions(id),
        recap TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""",
)

MIGRATION_V4 = (
    "ALTER TABLE cards ADD COLUMN paper_id TEXT REFERENCES papers(id)",
    "CREATE INDEX idx_card_paper ON cards(paper_id)",
)

# 用於備份一致性比對的資料表（llm_log 也包含在內）。
MIGRATION_V6 = (
    """CREATE TABLE pdf_copies (
        id TEXT PRIMARY KEY REFERENCES paper_versions(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK (state IN ('queued','ready','failed')),
        pages_json TEXT
    )""",
)

TABLES = [
    "papers", "paper_versions", "page_texts", "anchors", "cards", "card_sources",
    "card_edges", "discussions", "messages", "card_revisions", "relocations", "llm_log",
    "reading_states", "vocabulary", "translations", "discussion_archives", "pdf_copies",
]

DB_NAME = "paperread.sqlite"


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def new_id() -> str:
    return str(uuid.uuid4())


def db_path(data_dir: Path) -> Path:
    return data_dir / DB_NAME


def connect(data_dir: Path) -> sqlite3.Connection:
    data_dir.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path(data_dir), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def snapshot_to(data_dir: Path, dest: Path) -> None:
    """用 SQLite 的線上備份 API 取得一致快照，而不是直接複製可能正在寫入的檔案。"""
    src = sqlite3.connect(db_path(data_dir))
    dst = sqlite3.connect(dest)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()


def split_legacy_pdfs(conn: sqlite3.Connection) -> None:
    for paper in rows(conn.execute("SELECT * FROM papers")):
        pdfs = rows(conn.execute(
            "SELECT * FROM paper_versions WHERE paper_id=? ORDER BY created_at,id", (paper["id"],)))
        for pdf in pdfs[1:]:
            pid = new_id()
            conn.execute("INSERT INTO papers(id,title,created_at) VALUES (?,?,?)",
                         (pid, Path(pdf["filename"]).stem or paper["title"], pdf["created_at"]))
            conn.execute("UPDATE paper_versions SET paper_id=? WHERE id=?", (pid, pdf["id"]))
    conn.execute("CREATE UNIQUE INDEX idx_one_pdf_per_paper ON paper_versions(paper_id)")


def init_db(data_dir: Path) -> None:
    conn = connect(data_dir)
    try:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='meta' AND type='table'").fetchone():
            conn.executescript("BEGIN IMMEDIATE;\n" + SCHEMA + "\nCOMMIT;")
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            version = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
            current = int(version[0]) if version else 1
            if not 1 <= current <= SCHEMA_VERSION:
                raise RuntimeError(f"不支援的資料庫 schema {current}；請使用相容版本")
            for target, statements in ((2, MIGRATION_V2), (3, MIGRATION_V3), (4, MIGRATION_V4), (5, ()), (6, MIGRATION_V6)):
                if current >= target:
                    continue
                for statement in statements:
                    conn.execute(statement)
                if target == 5:
                    split_legacy_pdfs(conn)
                conn.execute(
                    "INSERT INTO meta(key, value) VALUES ('schema_version', ?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (str(target),)
                )

    finally:
        conn.close()
    (data_dir / "pdfs").mkdir(parents=True, exist_ok=True)


def row(r: sqlite3.Row | None) -> dict | None:
    return dict(r) if r is not None else None


def rows(rs) -> list[dict]:
    return [dict(r) for r in rs]


def dump_tables(conn: sqlite3.Connection) -> dict[str, list[dict]]:
    """把所有資料表依主鍵排序後輸出，供備份前後比對。"""
    out: dict[str, list[dict]] = {}
    for t in TABLES:
        order = {"page_texts": "version_id, page_index", "reading_states": "version_id"}.get(t, "id")
        out[t] = rows(conn.execute(f"SELECT * FROM {t} ORDER BY {order}"))
    return out


def loads(s: str):
    return json.loads(s) if s else None
