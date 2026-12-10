"""選用功能：把 data 目錄同步到使用者自己的私有 GitHub repo，供跨機器使用。

流程：
  ensure_github(owner_repo) -- 確認已登入 gh、repo 不存在就建私有的，回傳 clone URL（任何一步失敗回傳 None）
  sync_pull(data_dir, repo_url, branch) -- 伺服器啟動前，把遠端最新狀態拉進 data_dir
  sync_push(data_dir, repo_url, branch) -- 伺服器關閉後，把 data_dir 的異動推上去

設計原則：絕不 force push、絕不靜默覆蓋衝突；任何失敗都只印警告，不擋伺服器啟動或關閉——
這個 App 本來就是本機優先的設計，雲端同步只是加分，不能變成單點故障。
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from . import db

GITIGNORE_BODY = (
    "# Codex CLI 的 OAuth 憑證與工作階段狀態，絕不同步到雲端（即使這個 repo 是私有的）。\n"
    "/codex-oauth/\n"
)


def _warn(message: str) -> None:
    print(f"[雲端同步] {message}")


def _run(args: list[str], cwd: Path, *, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(args, cwd=cwd, check=check, capture_output=True, text=True)


def _git(*args: str, cwd: Path, check: bool = True) -> subprocess.CompletedProcess:
    return _run(["git", *args], cwd=cwd, check=check)


def _gh(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    return _run(["gh", *args], cwd=Path.cwd(), check=check)


def _repo_visibility(owner_repo: str) -> subprocess.CompletedProcess:
    return _gh("repo", "view", owner_repo, "--json", "visibility", "--jq", ".visibility", check=False)


def github_repo_is_private(owner_repo: str) -> bool:
    try:
        view = _repo_visibility(owner_repo)
        return view.returncode == 0 and view.stdout.strip() == "PRIVATE"
    except OSError:
        return False


def ensure_github(owner_repo: str) -> str | None:
    """確認已登入 GitHub、對應 repo 存在（不存在就建私有的）。回傳可用的 clone URL，任何一步失敗回傳 None。"""
    if shutil.which("gh") is None:
        _warn("找不到 gh CLI，略過雲端同步。安裝方式：https://cli.github.com/")
        return None
    try:
        if _gh("auth", "status", check=False).returncode != 0:
            _warn("尚未登入 GitHub，請在瀏覽器完成授權…")
            login = subprocess.run(["gh", "auth", "login", "--web", "--git-protocol", "https"])
            if login.returncode != 0:
                _warn("GitHub 登入未完成，略過雲端同步。")
                return None
        _gh("auth", "setup-git", check=False)
        view = _repo_visibility(owner_repo)
        if view.returncode != 0:
            _warn(f"GitHub 上還沒有 {owner_repo}，建立私有 repo 中…")
            create = _gh("repo", "create", owner_repo, "--private",
                         "--description", "PaperReadTool 雲端資料庫", check=False)
            if create.returncode != 0:
                _warn(f"建立 GitHub repo 失敗：{create.stderr.strip()}")
                return None
            view = _repo_visibility(owner_repo)
        if view.returncode != 0 or view.stdout.strip() != "PRIVATE":
            _warn("無法確認 GitHub repo 為私有，略過雲端同步。")
            return None
        return f"https://github.com/{owner_repo}.git"
    except (OSError, subprocess.CalledProcessError) as exc:
        _warn(f"呼叫 gh CLI 失敗：{exc}")
        return None


def _ensure_gitignore(data_dir: Path) -> None:
    path = data_dir / ".gitignore"
    if not path.exists() or path.read_text(encoding="utf-8") != GITIGNORE_BODY:
        path.write_text(GITIGNORE_BODY, encoding="utf-8")


def _ensure_repo(data_dir: Path, repo_url: str) -> None:
    """確保 data_dir 是個 git repo，且 origin 指向目前設定的 repo_url（換過 --cloud-repo 也會跟著更新）。"""
    data_dir.mkdir(parents=True, exist_ok=True)
    if not (data_dir / ".git").exists():
        _git("init", cwd=data_dir)
        _git("remote", "add", "origin", repo_url, cwd=data_dir)
    elif _git("remote", "get-url", "origin", cwd=data_dir, check=False).stdout.strip() != repo_url:
        _git("remote", "set-url", "origin", repo_url, cwd=data_dir)


def _rev(data_dir: Path, ref: str) -> str | None:
    r = _git("rev-parse", "--verify", "--quiet", ref, cwd=data_dir, check=False)
    return r.stdout.strip() or None


def _merge_base(data_dir: Path, a: str, b: str) -> str | None:
    r = _git("merge-base", a, b, cwd=data_dir, check=False)
    return r.stdout.strip() or None


def sync_pull(data_dir: Path, repo_url: str, branch: str = "main") -> None:
    """伺服器啟動前呼叫：把遠端最新狀態拉進 data_dir。任何失敗只警告，不擋啟動。"""
    data_dir = Path(data_dir)
    try:
        _ensure_repo(data_dir, repo_url)
        fetch = _git("fetch", "origin", cwd=data_dir, check=False)
        if fetch.returncode != 0:
            _warn(f"連不上雲端 repo，使用本機現有資料繼續：{fetch.stderr.strip()}")
            return

        if _git("status", "--porcelain", cwd=data_dir).stdout.strip():
            _warn("偵測到上次未正常同步的本機異動，本機資料仍完整——將在這次關閉時一併提交推送，暫不合併遠端。")
            return

        local = _rev(data_dir, "HEAD")
        remote = _rev(data_dir, f"origin/{branch}")
        if remote is None:
            return  # 遠端還沒有任何歷史（第一次使用），這台機器會在關閉時建立第一筆。
        if local is None:
            _git("checkout", "-B", branch, f"origin/{branch}", cwd=data_dir)
            return
        if local == remote:
            return
        base = _merge_base(data_dir, local, remote)
        if base == local:
            ff = _git("merge", "--ff-only", f"origin/{branch}", cwd=data_dir, check=False)
            if ff.returncode != 0:
                _warn(f"同步遠端最新狀態失敗：{ff.stderr.strip()}")
            return
        if base == remote:
            # 本機領先遠端：代表上次 push 失敗過（例如網路中斷）。重試一次，失敗也不影響這次啟動。
            retry = _git("push", "origin", f"HEAD:{branch}", cwd=data_dir, check=False)
            if retry.returncode != 0:
                _warn("本機有尚未推送到雲端的上一次同步紀錄，將於下次關閉時重試。")
            return
        _warn(
            f"本機與雲端的資料已經分岔（可能有另一台機器同步過但本機沒先拉取）：本機 {local[:8]}、雲端 {remote[:8]}。"
            "本機資料完整可讀，但這次先跳過同步，請手動確認後再繼續跨機使用。"
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        _warn(f"同步時發生錯誤，使用本機現有資料繼續：{exc}")


def sync_push(data_dir: Path, repo_url: str, branch: str = "main") -> None:
    """伺服器正常關閉後呼叫：把 data_dir 的異動推上雲端。任何失敗只警告。"""
    data_dir = Path(data_dir)
    try:
        _ensure_repo(data_dir, repo_url)
        _ensure_gitignore(data_dir)

        # 安全快照：用 SQLite 線上備份 API 存到暫存檔，再原子取代，而不是直接複製正在使用中的檔案。
        fd, tmp_name = tempfile.mkstemp(dir=data_dir, prefix=".sync-")
        os.close(fd)
        tmp = Path(tmp_name)
        try:
            db.snapshot_to(data_dir, tmp)
            tmp.replace(data_dir / db.DB_NAME)
        finally:
            tmp.unlink(missing_ok=True)

        _git("add", "-A", cwd=data_dir)
        if not _git("status", "--porcelain", cwd=data_dir).stdout.strip():
            _warn("沒有異動，略過同步。")
            return

        timestamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
        _git("commit", "-m", f"sync: {timestamp}", cwd=data_dir)
        push = _git("push", "-u", "origin", f"HEAD:{branch}", cwd=data_dir, check=False)
        if push.returncode != 0:
            _warn(
                f"推送到雲端失敗（可能是另一台機器在這之間推送過、這邊沒先拉取）：{push.stderr.strip()}。"
                "本機資料仍然安全，下次啟動會自動重試，不會覆蓋任何一邊的資料。"
            )
        else:
            _warn("已同步到雲端。")
    except (OSError, subprocess.CalledProcessError) as exc:
        _warn(f"同步到雲端時發生錯誤，本機資料不受影響：{exc}")
