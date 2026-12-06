from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import make_fixtures as mf  # noqa: E402
from reportlab.lib.utils import simpleSplit  # noqa: E402

from app.llm import FakeProvider  # noqa: E402
from app.main import create_app  # noqa: E402

FIXTURES = ROOT / "fixtures"


@pytest.fixture(scope="session", autouse=True)
def fixtures_dir() -> Path:
    mf.main(FIXTURES)
    return FIXTURES


def page_text(title: str, columns: list[list[str]]) -> str:
    """模擬 PDF.js 的逐行輸出：每個 drawString 一行，行尾換行。"""
    lines = [title]
    for (x0, x1), paras in zip(mf.COLS, columns):
        for p in paras:
            lines += simpleSplit(p, mf.FONT, mf.SIZE, x1 - x0)
    return "\n".join(lines)


DOCS = {
    "dino_v1": ("DINO-like: Self-Distillation with No Labels (fixture v1)",
                [[mf.P_INTRO, mf.P_TEACHER, mf.P_UPDATE], [mf.P_MOMENTUM, mf.P_COLLAPSE]]),
    "dino_v2": ("DINO-like: Self-Distillation with No Labels (fixture v2)",
                [[mf.P_V2_NEW, mf.P_INTRO, mf.P_TEACHER, mf.P_UPDATE], [mf.P_MOMENTUM, mf.P_COLLAPSE, mf.P_V2_RECAP]]),
    "byol": ("BYOL-like: Bootstrap Your Own Latent (fixture)",
             [[mf.P_BYOL_1, mf.P_BYOL_2], [mf.P_BYOL_3]]),
}


def doc_text(name: str) -> str:
    return page_text(*DOCS[name])


def nth(text: str, needle: str, n: int = 1) -> int:
    """第 n 次出現（從 1 起算）的起點。"""
    pos = -1
    for _ in range(n):
        pos = text.find(needle, pos + 1)
        assert pos != -1, f"找不到第 {n} 次的 {needle!r}"
    return pos


class Api:
    def __init__(self, client: TestClient):
        self.c = client

    def ok(self, resp, code=200):
        assert resp.status_code == code, resp.text
        return resp.json()

    def get(self, url):
        return self.ok(self.c.get(url))

    def post(self, url, json=None, code=200):
        return self.ok(self.c.post(url, json=json), code)

    def put(self, url, json=None, code=200):
        return self.ok(self.c.put(url, json=json), code)

    def import_pdf(self, name: str, paper_id: str | None = None, title: str | None = None):
        data = (FIXTURES / f"{name}.pdf").read_bytes()
        form = {k: v for k, v in {"paper_id": paper_id, "title": title}.items() if v}
        return self.ok(self.c.post("/api/papers/import", files={"file": (f"{name}.pdf", data, "application/pdf")},
                                   data=form))

    def parse(self, version_id: str, text: str, extractor="test"):
        return self.post(f"/api/versions/{version_id}/parse",
                         {"extractor": extractor, "page_count": 1, "pages": [{"page_index": 0, "text": text}]})

    def anchor_payload(self, version_id: str, text: str, quote: str, n: int = 1, rects=None):
        s = nth(text, quote, n)
        return {"version_id": version_id, "page_index": 0, "start": s, "end": s + len(quote), "quote": quote,
                "rects": rects if rects is not None else [[0.1, 0.2, 0.4, 0.22]]}


@pytest.fixture
def data_dir(tmp_path) -> Path:
    return tmp_path / "data"


@pytest.fixture
def make_api(data_dir):
    def _make(provider=None, path=None):
        app = create_app(path or data_dir, provider or FakeProvider(), static_dir=Path("/nonexistent"))
        return Api(TestClient(app, base_url="http://127.0.0.1"))
    return _make


@pytest.fixture
def api(make_api) -> Api:
    return make_api()
