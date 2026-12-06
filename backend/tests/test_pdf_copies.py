from app import pdf_copies


def test_import_creates_a_searchable_copy_with_original_page_numbers(api):
    imported = api.import_pdf("multi_page")
    vid = imported["version"]["id"]
    route = f"/api/versions/{vid}/copy"
    assert api.get(f"{route}/status") == {"state": "ready", "pages_needing_ocr": []}
    pages = api.get(route)["pages"]
    assert [page["page_index"] for page in pages] == [0, 1, 2]
    hits = api.get(f"{route}/search?q=Synthetic%20reading%20test-page%202")
    assert [hit["page_index"] for hit in hits] == [1]
    assert "page 2" in hits[0]["section"]
    assert api.get(f"/api/versions/{vid}/text") == []
    assert api.import_pdf("multi_page")["deduplicated"]
    assert api.get(route)["pages"] == pages
    assert api.c.delete(f"/api/papers/{imported['paper']['id']}").status_code == 200
    assert api.c.get(route).status_code == 404


def test_scan_and_extraction_failure_are_distinguished_and_can_retry(api, monkeypatch):
    scanned = api.import_pdf("no_text_layer")["version"]["id"]
    assert api.get(f"/api/versions/{scanned}/copy/status") == {"state": "ready", "pages_needing_ocr": [0]}
    extract = pdf_copies.extract_pages_markdown

    def fail(_path):
        raise ValueError("synthetic extraction error")

    monkeypatch.setattr(pdf_copies, "extract_pages_markdown", fail)
    vid = api.import_pdf("dino_v1")["version"]["id"]
    route = f"/api/versions/{vid}/copy"
    assert api.get(f"{route}/status")["state"] == "failed"
    assert api.c.get(f"/api/versions/{vid}/file").status_code == 200
    assert api.c.get(f"{route}/search?q=EMA").status_code == 409
    monkeypatch.setattr(pdf_copies, "extract_pages_markdown", extract)
    assert api.c.post(route).status_code == 202
    assert api.get(f"{route}/status")["state"] == "ready"
    assert api.get(f"{route}/search?q=EMA")
