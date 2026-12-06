"""備份匯出與還原。

封存格式（zip）：
- manifest.json：schema 版本、建立時間、各檔 sha256、各資料表筆數
- paperread.sqlite：以 SQLite backup API 取得的一致快照
- pdfs/<sha256>.pdf：原始 PDF
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import tempfile
import zipfile
from pathlib import Path

from . import db

FORMAT = "paperread-backup/1"


def _sha(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def export_archive(data_dir: Path, out: Path) -> dict:
    data_dir = Path(data_dir)
    with tempfile.TemporaryDirectory() as td:
        snap = Path(td) / db.DB_NAME
        db.init_db(data_dir)
        src = sqlite3.connect(db.db_path(data_dir))
        dst = sqlite3.connect(snap)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        conn = sqlite3.connect(snap)
        try:
            counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in db.TABLES}
            pdf_paths = [r[0] for r in conn.execute("SELECT file_path FROM paper_versions ORDER BY file_path")]
        finally:
            conn.close()
        files = {db.DB_NAME: _sha(snap)}
        for rel in pdf_paths:
            files[rel] = _sha(data_dir / rel)
        manifest = {"format": FORMAT, "schema_version": db.SCHEMA_VERSION, "created_at": db.now(),
                    "files": files, "counts": counts}
        with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            z.write(snap, db.DB_NAME)
            for rel in pdf_paths:
                z.write(data_dir / rel, rel)
    return manifest


class RestoreError(RuntimeError):
    pass


def restore_archive(archive: Path, data_dir: Path, force: bool = False) -> dict:
    data_dir = Path(data_dir)
    if data_dir.exists() and any(data_dir.iterdir()) and not force:
        raise RestoreError(f"目標資料目錄不是空的：{data_dir}（請使用乾淨目錄，或加 --force）")
    data_dir.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="paperread-restore-", dir=data_dir.parent) as temp:
        staging = Path(temp) / "data"
        staging.mkdir()
        with zipfile.ZipFile(archive) as z:
            manifest = json.loads(z.read("manifest.json"))
            if manifest.get("format") != FORMAT or manifest.get("schema_version") not in range(1, db.SCHEMA_VERSION + 1):
                raise RestoreError("不支援的備份版本")
            files = manifest["files"]
            if db.DB_NAME not in files:
                raise RestoreError("封存缺少資料庫")
            for rel in files:
                if rel != db.DB_NAME and not re.fullmatch(r"pdfs/[0-9a-f]{64}\.pdf", rel):
                    raise RestoreError(f"封存內含不安全路徑：{rel}")
            members = set(z.namelist())
            for rel, digest in files.items():
                if rel not in members:
                    raise RestoreError(f"封存缺少檔案：{rel}")
                target = staging / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(rel) as source, target.open("wb") as dest:
                    shutil.copyfileobj(source, dest)
                if _sha(target) != digest:
                    raise RestoreError(f"雜湊不符：{rel}")
        try:
            conn = db.connect(staging)
            try:
                for t, n in manifest["counts"].items():
                    if t not in db.TABLES:
                        raise RestoreError("封存包含不支援的資料表")
                    if conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] != n:
                        raise RestoreError(f"資料表 {t} 筆數不符")
                for rel, digest in conn.execute("SELECT file_path, sha256 FROM paper_versions"):
                    if rel != f"pdfs/{digest}.pdf" or files.get(rel) != digest:
                        raise RestoreError("PDF 檔案與資料庫記錄不一致")
                if conn.execute("PRAGMA foreign_key_check").fetchone():
                    raise RestoreError("封存資料庫有失效的引用")
            finally:
                conn.close()
            db.init_db(staging)
        except (sqlite3.DatabaseError, RuntimeError) as exc:
            raise RestoreError("無法驗證或升級備份資料庫") from exc
        if data_dir.exists() and any(data_dir.iterdir()):
            if not force:
                raise RestoreError("目標資料目錄不是空的")
            # Explicit force restores the validated snapshot without replacing OAuth state.
            for rel in [r for r in files if r != db.DB_NAME] + [db.DB_NAME]:
                target = data_dir / rel
                if not target.resolve().is_relative_to(data_dir.resolve()):
                    raise RestoreError("還原路徑超出目標目錄")
                target.parent.mkdir(parents=True, exist_ok=True)
                os.replace(staging / rel, target)
        else:
            os.replace(staging, data_dir)
    return manifest
