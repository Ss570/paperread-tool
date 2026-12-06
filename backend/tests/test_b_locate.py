"""B 定位：重複短語、多行選段、重開與重新解析、換版重新定位與多解候選。"""

from app import textmatch
from conftest import doc_text, nth
from scenario import EMA_QUOTE_DINO

PHRASE = "momentum encoder"


def _setup(api):
    p = api.import_pdf("dino_v1", title="DINO")
    vid = p["version"]["id"]
    api.parse(vid, doc_text("dino_v1"))
    return p["paper"]["id"], vid


def test_repeated_phrase_keeps_chosen_occurrence_after_reopen_and_reparse(make_api):
    api = make_api()
    pid, vid = _setup(api)
    text = doc_text("dino_v1")
    assert text.count(PHRASE) >= 3
    card = api.post("/api/cards", {"title": "Momentum encoder",
                                   "anchor": api.anchor_payload(vid, text, PHRASE, n=3)})
    src = card["sources"][0]
    chosen = nth(text, PHRASE, 3)
    assert src["start_offset"] == chosen

    # 重開（新 app 實例）＋重新解析兩次：錨點 ID 與偏移不變
    api2 = make_api()
    for _ in range(2):
        r = api2.parse(vid, doc_text("dino_v1"))
        assert r["anchors"] == {"verified": 1, "repaired": [], "unresolved": []}
    a = api2.get(f"/api/versions/{vid}/anchors")["anchors"][0]
    assert a["id"] == src["anchor_id"]
    assert a["start_offset"] == chosen
    assert api2.get(f"/api/versions/{vid}")["parse_count"] == 3


def test_reparse_with_different_extractor_repairs_to_same_occurrence(api):
    pid, vid = _setup(api)
    text = doc_text("dino_v1")
    card = api.post("/api/cards", {"title": "ME", "anchor": api.anchor_payload(vid, text, PHRASE, n=3)})
    # 換一種斷行/空白方式（模擬解析器升級），偏移會失效，應以前後文修回第 3 次出現
    alt = text.replace("\n", " \n ")
    r = api.parse(vid, alt, extractor="other")
    assert r["anchors"]["repaired"] == [card["sources"][0]["anchor_id"]]
    a = api.get(f"/api/versions/{vid}/anchors")["anchors"][0]
    assert alt[a["start_offset"]:a["end_offset"]] == PHRASE
    expect = textmatch.find_candidates({0: alt}, PHRASE, "", "")
    order = sorted(c.start for c in expect)
    assert a["start_offset"] == order[2]


def test_multiline_selection_offsets(api):
    pid, vid = _setup(api)
    text = doc_text("dino_v1")
    assert "\n" in EMA_QUOTE_DINO and EMA_QUOTE_DINO in text
    card = api.post("/api/cards", {"title": "EMA", "anchor": api.anchor_payload(vid, text, EMA_QUOTE_DINO)})
    s = card["sources"][0]
    assert text[s["start_offset"]:s["end_offset"]] == EMA_QUOTE_DINO


def test_relocate_to_new_version(api):
    pid, v1 = _setup(api)
    t1 = doc_text("dino_v1")
    ema = api.post("/api/cards", {"title": "EMA", "anchor": api.anchor_payload(v1, t1, EMA_QUOTE_DINO),
                                  "note": "EMA 註記"})
    me = api.post("/api/cards", {"title": "ME", "anchor": api.anchor_payload(v1, t1, PHRASE, n=3),
                                 "note": "第三次出現"})
    upd_quote = "the teacher is updated"
    upd = api.post("/api/cards", {"title": "Update", "anchor": api.anchor_payload(v1, t1, upd_quote),
                                  "note": "更新時機"})

    v2 = api.import_pdf("dino_v2")
    assert not v2["deduplicated"] and v2["paper"]["id"] != pid and not v2["version"]["label"]
    v2id = v2["version"]["id"]
    t2 = doc_text("dino_v2")
    assert t2.count(upd_quote) == 2  # 換版後出現重複候選
    api.parse(v2id, t2)

    res = api.post(f"/api/papers/{pid}/relocate", {"from_version_id": v1, "to_version_id": v2id})["results"]
    by_src = {r["source_id"]: r for r in res}

    # EMA 多行選段：唯一解，自動建立新版本來源，註記沿用
    r_ema = by_src[ema["sources"][0]["id"]]
    assert r_ema["status"] == "auto"
    e = api.get(f"/api/cards/{ema['id']}")
    assert len(e["sources"]) == 2  # 舊來源保留＋新來源
    new = next(s for s in e["sources"] if s["version_id"] == v2id)
    assert t2[new["start_offset"]:new["end_offset"]] == EMA_QUOTE_DINO
    assert new["note"] == "EMA 註記" and new["derived_from_source_id"] == ema["sources"][0]["id"]

    # 重複短語第 3 次：靠前後文唯一解，對應到 v2 中同一句
    r_me = by_src[me["sources"][0]["id"]]
    assert r_me["status"] == "auto"
    m = next(s for s in api.get(f"/api/cards/{me['id']}")["sources"] if s["version_id"] == v2id)
    assert m["start_offset"] == nth(t2, PHRASE, 3)
    assert "has no queue" in t2[m["end_offset"]:m["end_offset"] + 20]

    # 多解：保留舊來源，不自動建立，列出候選
    r_upd = by_src[upd["sources"][0]["id"]]
    assert r_upd["status"] == "ambiguous"
    assert len(r_upd["candidates"]) == 2
    assert r_upd["candidates"][0]["score"] == r_upd["candidates"][1]["score"]
    u = api.get(f"/api/cards/{upd['id']}")
    assert len(u["sources"]) == 1 and u["sources"][0]["version_id"] == v1
    pend = api.get(f"/api/versions/{v2id}/anchors")["pending_relocations"]
    assert [p["id"] for p in pend] == [r_upd["relocation_id"]]

    # 使用者確認第二個候選（附錄那一次）
    idx = 1
    conf = api.post(f"/api/relocations/{r_upd['relocation_id']}/confirm", {"candidate_index": idx})
    assert conf["relocation"]["status"] == "confirmed"
    assert conf["anchor"]["start_offset"] == r_upd["candidates"][idx]["start"]
    u = api.get(f"/api/cards/{upd['id']}")
    assert len(u["sources"]) == 2
    assert {s["version_id"] for s in u["sources"]} == {v1, v2id}
    assert api.get(f"/api/versions/{v2id}/anchors")["pending_relocations"] == []

    # 重跑重新定位不會重複建立
    res2 = api.post(f"/api/papers/{pid}/relocate", {"from_version_id": v1, "to_version_id": v2id})["results"]
    assert {r["status"] for r in res2} == {"auto", "confirmed"}
    assert len(api.get(f"/api/cards/{ema['id']}")["sources"]) == 2


def test_normalize_handles_whitespace_and_hyphenation():
    n, mp = textmatch.normalize("moving  aver-\nage\n(EMA)")
    assert n == "moving average (EMA)"
    assert len(mp) == len(n) + 1


def test_locate_not_found_and_unique():
    pages = {0: "alpha beta gamma", 1: "delta beta epsilon"}
    assert textmatch.locate(pages, "zeta", "", "").status == "not_found"
    r = textmatch.locate(pages, "beta", "delta ", " epsilon")
    assert r.status == "unique" and r.best.page_index == 1
    r = textmatch.locate(pages, "beta", "", "")
    assert r.status == "ambiguous"
