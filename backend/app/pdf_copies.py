"""Searchable sidecars for the original PDF.js documents."""

import json
import logging
import re
from contextlib import closing
from pathlib import Path
from threading import Lock

from pdf_inspector import extract_pages_markdown

from . import db

HEADING = re.compile(r"^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$")


class PdfCopies:
    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self.lock = Lock()

    def resume_queued(self):
        with closing(db.connect(self.data_dir)) as conn:
            pending = db.rows(conn.execute("SELECT id FROM pdf_copies WHERE state='queued'"))
        for item in pending:
            self.build(item["id"])

    def build(self, vid: str):
        with self.lock, closing(db.connect(self.data_dir)) as conn:
            target = conn.execute(
                """SELECT v.file_path,v.sha256 FROM pdf_copies c JOIN paper_versions v ON v.id=c.id
                   WHERE c.id=? AND c.state='queued'""", (vid,)).fetchone()
            if not target:
                return
            try:
                path = (self.data_dir / target["file_path"]).resolve()
                if path != self.data_dir / "pdfs" / f"{target['sha256']}.pdf":
                    raise ValueError("invalid stored PDF path")
                result = extract_pages_markdown(str(path))
                pages = [{"page_index": p.page, "markdown": p.markdown, "needs_ocr": p.needs_ocr}
                         for p in result.pages]
                state, payload = "ready", json.dumps(pages, ensure_ascii=False)
            except Exception:
                logging.getLogger(__name__).warning("Local PDF sidecar extraction failed for %s", vid)
                state, payload = "failed", None
            with conn:
                conn.execute("UPDATE pdf_copies SET state=?,pages_json=? WHERE id=? AND state='queued'",
                             (state, payload, vid))


def search_pages(pages: list[dict], query: str) -> list[dict]:
    needle = " ".join(query.split()).casefold()
    matches = []
    section = ""
    for page in pages:
        for paragraph in re.split(r"(?m)\n\s*\n|(?=^ {0,3}#{1,6}\s)", page["markdown"]):
            if not paragraph.strip():
                continue
            first, _, rest = paragraph.strip().partition("\n")
            heading = HEADING.fullmatch(first)
            if heading:
                section = heading[1]
                blocks = (section, rest)
            else:
                blocks = (paragraph,)
            for block in blocks:
                text = " ".join(block.split())
                start = text.casefold().find(needle)
                if start < 0:
                    continue
                left, right = max(0, start - 100), start + len(needle) + 180
                snippet = ("…" if left else "") + text[left:right] + ("…" if right < len(text) else "")
                matches.append({"page_index": page["page_index"], "section": section, "snippet": snippet})
                if len(matches) >= 50:
                    return matches
    return matches
