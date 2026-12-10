"""測試 cloud_sync.py 的推拉邏輯。用本機 bare repo 當假遠端，不碰真實網路／GitHub／gh。

內容同步使用本機假遠端，可見性檢查使用 gh 替身。
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from app import cloud_sync, db


@pytest.fixture(autouse=True)
def git_identity(monkeypatch):
    """不依賴這台機器是否已經設定全域 git 身分，讓測試在任何環境都能 commit。"""
    for key, value in [
        ("GIT_AUTHOR_NAME", "Test"), ("GIT_AUTHOR_EMAIL", "test@example.com"),
        ("GIT_COMMITTER_NAME", "Test"), ("GIT_COMMITTER_EMAIL", "test@example.com"),
    ]:
        monkeypatch.setenv(key, value)


def _git(*args: str, cwd: Path) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True)


def _bare_remote(tmp_path: Path) -> str:
    remote = tmp_path / "remote.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(remote)], check=True, capture_output=True, text=True)
    return remote.resolve().as_uri()


def _make_data_dir(path: Path, paper_title: str | None = None) -> Path:
    db.init_db(path)
    if paper_title:
        conn = db.connect(path)
        try:
            conn.execute("INSERT INTO papers(id, title, created_at) VALUES (?,?,?)",
                         (db.new_id(), paper_title, db.now()))
            conn.commit()
        finally:
            conn.close()
    return path


def _paper_titles(path: Path) -> list[str]:
    conn = db.connect(path)
    try:
        return [r["title"] for r in conn.execute("SELECT title FROM papers ORDER BY title")]
    finally:
        conn.close()


def _remote_files(tmp_path: Path, branch: str = "main") -> list[str]:
    """列出假遠端目前 branch 下所有追蹤的檔案路徑。"""
    bare = tmp_path / "remote.git"
    r = subprocess.run(["git", "--git-dir", str(bare), "ls-tree", "-r", branch, "--name-only"],
                       check=True, capture_output=True, text=True)
    return r.stdout.splitlines()


@pytest.mark.parametrize("visibility,accepted", [("PRIVATE", True), ("PUBLIC", False), ("INTERNAL", False)])
def test_only_private_github_repositories_are_accepted(monkeypatch, visibility, accepted):
    monkeypatch.setattr(cloud_sync.shutil, "which", lambda _: "gh")

    def gh(*args, **_):
        return subprocess.CompletedProcess(args, 0, visibility if args[:2] == ("repo", "view") else "")

    monkeypatch.setattr(cloud_sync, "_gh", gh)
    url = cloud_sync.ensure_github("example/reader-data")
    assert (url == "https://github.com/example/reader-data.git") is accepted
    assert cloud_sync.github_repo_is_private("example/reader-data") is accepted


def test_first_push_excludes_codex_oauth(tmp_path):
    remote = _bare_remote(tmp_path)
    a = _make_data_dir(tmp_path / "machine-a", "Paper One")
    (a / "codex-oauth").mkdir()
    (a / "codex-oauth" / "auth.json").write_text('{"token": "secret"}', encoding="utf-8")

    cloud_sync.sync_push(a, remote)

    files = _remote_files(tmp_path)
    assert db.DB_NAME in files
    assert ".gitignore" in files
    assert not any(f.startswith("codex-oauth/") for f in files)


def test_second_machine_pulls_first_machines_data(tmp_path):
    remote = _bare_remote(tmp_path)
    a = _make_data_dir(tmp_path / "machine-a", "Paper One")
    cloud_sync.sync_push(a, remote)

    b = tmp_path / "machine-b"
    cloud_sync.sync_pull(b, remote)

    assert _paper_titles(b) == ["Paper One"]


def test_unclean_shutdown_skips_merge_without_losing_local_changes(tmp_path, capsys):
    remote = _bare_remote(tmp_path)
    a = _make_data_dir(tmp_path / "machine-a", "Paper One")
    cloud_sync.sync_push(a, remote)

    # 模擬「上次這台機器沒有正常關閉」：本機有未提交的異動。
    (a / "pdfs" / "leftover.txt").write_text("not yet synced", encoding="utf-8")

    cloud_sync.sync_pull(a, remote)

    assert "未正常同步" in capsys.readouterr().out
    assert (a / "pdfs" / "leftover.txt").read_text(encoding="utf-8") == "not yet synced"


def test_diverged_history_is_reported_not_force_resolved(tmp_path, capsys):
    remote = _bare_remote(tmp_path)
    a = _make_data_dir(tmp_path / "machine-a", "Paper One")
    cloud_sync.sync_push(a, remote)

    b = tmp_path / "machine-b"
    b.mkdir()
    cloud_sync.sync_pull(b, remote)

    # 機器 A 先同步一筆新異動。
    conn = db.connect(a)
    try:
        conn.execute("INSERT INTO papers(id, title, created_at) VALUES (?,?,?)",
                     (db.new_id(), "Paper From A", db.now()))
        conn.commit()
    finally:
        conn.close()
    cloud_sync.sync_push(a, remote)

    # 機器 B 在沒有先拉取 A 的新異動之前，自己也做了不同的異動。
    conn = db.connect(b)
    try:
        conn.execute("INSERT INTO papers(id, title, created_at) VALUES (?,?,?)",
                     (db.new_id(), "Paper From B", db.now()))
        conn.commit()
    finally:
        conn.close()
    cloud_sync.sync_push(b, remote)  # push 會被拒絕（non-fast-forward），只警告不 force

    b_titles_before = set(_paper_titles(b))
    cloud_sync.sync_pull(b, remote)  # 下次啟動：偵測到真正分岔

    assert "分岔" in capsys.readouterr().out
    # 分岔時完全不合併，機器 B 的本機資料原封不動。
    assert set(_paper_titles(b)) == b_titles_before
    assert "Paper From B" in b_titles_before


def test_push_with_no_changes_creates_no_new_commit(tmp_path, capsys):
    remote = _bare_remote(tmp_path)
    a = _make_data_dir(tmp_path / "machine-a", "Paper One")
    cloud_sync.sync_push(a, remote)
    head_after_first_push = _git("rev-parse", "HEAD", cwd=a).stdout.strip()

    cloud_sync.sync_push(a, remote)  # 沒有任何新異動

    assert _git("rev-parse", "HEAD", cwd=a).stdout.strip() == head_after_first_push
    assert "沒有異動" in capsys.readouterr().out
