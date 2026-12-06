"""A 資料層與來源：兩份 PDF 的 EMA 選段 → 同一卡 ID，重啟後仍各自帶頁碼、座標、引文、前後文與註記。"""

from conftest import doc_text
from scenario import EMA_QUOTE_BYOL, EMA_QUOTE_DINO, build_ema_card, import_two_papers


def test_two_sources_same_card_survive_restart(make_api):
    api = make_api()
    papers = import_two_papers(api)
    card = build_ema_card(api, papers)
    cid = card["id"]

    # 「重啟服務」：丟掉 app，對同一資料目錄建立新的 app
    api2 = make_api()
    c = api2.get(f"/api/cards/{cid}")
    assert c["id"] == cid
    assert len(c["sources"]) == 2
    by_paper = {s["paper_title"]: s for s in c["sources"]}
    assert set(by_paper) == {"DINO", "BYOL"}

    for title, quote, name, note_kw in (("DINO", EMA_QUOTE_DINO, "dino_v1", "DINO"),
                                        ("BYOL", EMA_QUOTE_BYOL, "byol", "BYOL")):
        s = by_paper[title]
        text = doc_text(name)
        assert s["page_index"] == 0
        assert s["rects"] and all(len(r) == 4 for r in s["rects"])
        assert s["quote"] == quote
        assert text[s["start_offset"]:s["end_offset"]] == quote
        assert s["prefix"] and text[:s["start_offset"]].endswith(s["prefix"])
        assert s["suffix"] and text[s["end_offset"]:].startswith(s["suffix"])
        assert note_kw in s["note"]
        # 可回到原文：PDF 檔可下載，閱讀器的標記清單包含此錨點並指回同一卡
        f = api2.c.get(f"/api/versions/{s['version_id']}/file")
        assert f.status_code == 200 and f.content.startswith(b"%PDF")
        marks = api2.get(f"/api/versions/{s['version_id']}/anchors")["anchors"]
        m = next(a for a in marks if a["id"] == s["anchor_id"])
        assert m["cards"][0]["card_id"] == cid and m["cards"][0]["note"] == s["note"]


def test_source_notes_are_per_source(api):
    papers = import_two_papers(api)
    card = build_ema_card(api, papers)
    s0, s1 = card["sources"]
    api.put(f"/api/sources/{s0['id']}/note", {"note": "只改 DINO 的註記"})
    c = api.get(f"/api/cards/{card['id']}")
    notes = {s["id"]: s["note"] for s in c["sources"]}
    assert notes[s0["id"]] == "只改 DINO 的註記"
    assert notes[s1["id"]] == s1["note"]


def test_anchor_rejects_mismatched_quote(api):
    papers = import_two_papers(api)
    vid = papers["dino"]["version"]["id"]
    bad = {"version_id": vid, "page_index": 0, "start": 0, "end": 5, "quote": "nope!", "rects": []}
    r = api.c.post("/api/anchors", json=bad)
    assert r.status_code == 422


def test_reimport_same_pdf_reuses_version(api):
    a = api.import_pdf("dino_v1")
    b = api.import_pdf("dino_v1")
    assert b["deduplicated"] and b["version"]["id"] == a["version"]["id"]
    assert doc_text("dino_v1")  # sanity
