"""命令列：paperread serve | export | restore | dump"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="paperread")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("serve", help="啟動本機伺服器")
    s.add_argument("--data-dir", default=os.environ.get("PAPERREAD_DATA", "data"))
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8000)
    s.add_argument("--llm", default=os.environ.get("PAPERREAD_LLM", "codex"), choices=["codex", "fake", "anthropic"])
    s.add_argument("--static", default=None, help="前端 dist 目錄（預設 ../frontend/dist）")
    s.add_argument("--cloud-repo", default=os.environ.get("PAPERREAD_CLOUD_REPO"),
                   help="選用：<owner>/<repo> 格式，啟動時拉取、關閉時推送到這個私有 GitHub repo")
    s.add_argument("--cloud-branch", default=os.environ.get("PAPERREAD_CLOUD_BRANCH", "main"))

    m = sub.add_parser("migrate", help="升級資料庫 schema")
    m.add_argument("--data-dir", default=os.environ.get("PAPERREAD_DATA", "data"))

    e = sub.add_parser("export", help="匯出備份 zip")
    e.add_argument("--data-dir", default=os.environ.get("PAPERREAD_DATA", "data"))
    e.add_argument("out")

    r = sub.add_parser("restore", help="把備份還原到資料目錄")
    r.add_argument("archive")
    r.add_argument("--data-dir", required=True)
    r.add_argument("--force", action="store_true")

    d = sub.add_parser("dump", help="輸出所有資料表（JSON），用來比對備份前後")
    d.add_argument("--data-dir", default=os.environ.get("PAPERREAD_DATA", "data"))

    a = ap.parse_args(argv)
    if a.cmd == "serve":
        import uvicorn
        from . import cloud_sync
        from .llm import make_provider
        from .main import create_app

        if a.host not in {"127.0.0.1", "localhost"}:
            ap.error("閱讀器只支援本機 loopback。請使用 --host 127.0.0.1。")
        repo_url = cloud_sync.ensure_github(a.cloud_repo) if a.cloud_repo else None
        if repo_url:
            cloud_sync.sync_pull(Path(a.data_dir), repo_url, a.cloud_branch)
        app = create_app(a.data_dir, make_provider(a.llm, data_dir=Path(a.data_dir)), a.static)
        print(f"Paper Reader: http://{a.host}:{a.port}  資料目錄={Path(a.data_dir).resolve()}  LLM={a.llm}")
        try:
            uvicorn.run(app, host=a.host, port=a.port)
        finally:
            if repo_url:
                if cloud_sync.github_repo_is_private(a.cloud_repo):
                    cloud_sync.sync_push(Path(a.data_dir), repo_url, a.cloud_branch)
                else:
                    print("[雲端同步] 無法確認 GitHub repo 為私有，略過推送。")
    elif a.cmd == "migrate":
        from . import db

        db.init_db(Path(a.data_dir))
        print(f"SQLite schema v{db.SCHEMA_VERSION}")
    elif a.cmd == "export":
        from .backup import export_archive

        m = export_archive(Path(a.data_dir), Path(a.out))
        print(json.dumps(m, ensure_ascii=False, indent=2))
    elif a.cmd == "restore":
        from .backup import RestoreError, restore_archive

        try:
            m = restore_archive(Path(a.archive), Path(a.data_dir), a.force)
        except RestoreError as ex:
            print(f"還原失敗：{ex}", file=sys.stderr)
            return 1
        print(json.dumps({"restored_to": str(Path(a.data_dir).resolve()), "counts": m["counts"]},
                         ensure_ascii=False, indent=2))
    elif a.cmd == "dump":
        from . import db

        conn = db.connect(Path(a.data_dir))
        print(json.dumps(db.dump_tables(conn), ensure_ascii=False, indent=1, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
