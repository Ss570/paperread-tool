"""前端靜態資源的 MIME 型別。Windows 的 mimetypes 讀登錄檔，常把 .mjs 當成 text/plain，
瀏覽器會因此拒絕執行 PDF.js 的 module worker，PDF 就載不進來。"""

import mimetypes

import pytest
from fastapi.testclient import TestClient

from app.main import WEB_MIME_TYPES, create_app


@pytest.fixture
def static_client(tmp_path):
    static = tmp_path / "dist" / "assets"
    static.mkdir(parents=True)
    (static.parent / "index.html").write_text("<!doctype html><html></html>", encoding="utf-8")
    (static / "pdf.worker.min.mjs").write_text("export const worker = 1;\n", encoding="utf-8")
    (static / "index.js").write_text("export const app = 1;\n", encoding="utf-8")
    app = create_app(tmp_path / "data", None, static_dir=static.parent)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        yield client


@pytest.mark.parametrize("path", ["/assets/pdf.worker.min.mjs", "/assets/index.js"])
def test_scripts_are_served_as_javascript(static_client, path):
    response = static_client.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"].split(";")[0] == "text/javascript"


def test_create_app_overrides_registry_mime_types(tmp_path, monkeypatch):
    """即使作業系統宣稱 .mjs 是 text/plain，建立 app 後也要被覆寫。"""
    monkeypatch.setitem(mimetypes.types_map, ".mjs", "text/plain")
    create_app(tmp_path / "data", None, static_dir=tmp_path / "nonexistent")
    for suffix, mime in WEB_MIME_TYPES.items():
        assert mimetypes.types_map[suffix] == mime
