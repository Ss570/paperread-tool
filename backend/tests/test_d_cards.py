"""D 遞迴討論與摘要：三卡各自對話、子卡回溯分支訊息與選句、草稿不影響發布版、標記開最新發布版。"""

import pytest

from app import db
from conftest import doc_text
from scenario import build_ema_card, discuss_and_branch, full_scenario, import_two_papers


def test_branches_keep_separate_discussions_and_origin(api):
    papers = import_two_papers(api)
    card = build_ema_card(api, papers)
    t = discuss_and_branch(api, card)
    ema = api.get(f"/api/cards/{card['id']}")
    child = api.get(f"/api/cards/{t['child']['id']}")
    grand = api.get(f"/api/cards/{t['grand']['id']}")
    assert child["title"] == "Low-pass Filter" and grand["title"] == "Cutoff frequency"

    discs = [c["discussions"][0]["id"] for c in (ema, child, grand)]
    assert len(set(discs)) == 3
    for d in discs:
        m = api.get(f"/api/discussions/{d}/messages")
        assert [x["role"] for x in m] == ["user", "assistant"]
    contents = [api.get(f"/api/discussions/{d}/messages")[0]["content"] for d in discs]
    assert len(set(contents)) == 3  # 各卡對話分開保存

    # 子卡可回到引發分支的訊息與選句
    edge = child["parents"][0]
    assert edge["parent_card_id"] == card["id"]
    origin = api.get(f"/api/messages/{edge['origin_message_id']}")
    assert origin["card_id"] == card["id"] and origin["discussion_id"] == edge["origin_discussion_id"]
    assert origin["content"][edge["origin_start"]:edge["origin_end"]] == edge["origin_quote"] == "Low-pass Filter"
    gedge = grand["parents"][0]
    assert gedge["parent_card_id"] == child["id"]
    gorigin = api.get(f"/api/messages/{gedge['origin_message_id']}")
    assert gorigin["content"][gedge["origin_start"]:gedge["origin_end"]] == "cutoff frequency"
    assert [c["child_card_id"] for c in ema["children"]] == [child["id"]]

    # 子卡的對話上下文帶入父卡與選句
    log = api.get("/api/llm-log?limit=1")[0]
    assert "父卡：Low-pass Filter" in log["request"]["system"] and "cutoff frequency" in log["request"]["system"]


def test_branch_rejects_wrong_offsets(api):
    papers = import_two_papers(api)
    card = build_ema_card(api, papers)
    msgs = api.post(f"/api/discussions/{card['discussions'][0]['id']}/messages", {"content": "EMA?"})
    r = api.c.post(f"/api/cards/{card['id']}/branch",
                   json={"message_id": msgs[1]["id"], "quote": "Low-pass Filter", "start": 0, "end": 15,
                         "title": "選句座標測試"})
    assert r.status_code == 422


def test_creating_cards_requires_an_explicit_name(api):
    assert api.c.post("/api/cards", json={"title": "  "}).status_code == 422
    card = api.post("/api/cards", {"title": " 父卡 "})
    assert card["title"] == "父卡"
    did = card["discussions"][0]["id"]
    reply = api.post(f"/api/discussions/{did}/messages", {"content": "合成問題"})[1]
    path = f"/api/cards/{card['id']}/branch"
    selection = {"message_id": reply["id"], "quote": reply["content"][:3], "start": 0, "end": 3}
    assert api.c.post(path, json=selection).status_code == 422
    assert api.c.post(path, json={**selection, "title": "  "}).status_code == 422
    assert len(api.get("/api/cards")) == 1
    branch = api.post(path, {**selection, "title": " 我的子卡名稱 "})
    assert branch["title"] == "我的子卡名稱"
    assert branch["parents"][0]["origin_quote"] == selection["quote"]


def test_rename_preserves_sources_discussions_and_edges(api):
    scenario = full_scenario(api)
    path = f"/api/cards/{scenario['card']['id']}"
    original = api.get(path)
    assert api.c.patch(path, json={"title": " "}).status_code == 422
    renamed = api.ok(api.c.patch(path, json={"title": " 我的研究筆記 "}))
    assert renamed["title"] == "我的研究筆記"
    for field in ("id", "sources", "discussions", "children", "revisions", "latest_published"):
        assert renamed[field] == original[field]
    assert next(card for card in api.get("/api/graph")["nodes"] if card["id"] == renamed["id"])["title"] == renamed["title"]


def test_revisions_draft_publish_and_markers_open_latest(make_api):
    api = make_api()
    s = full_scenario(api)
    cid = s["card"]["id"]
    v1, v2 = s["v1"], s["v2"]
    assert (v1["version_no"], v2["version_no"]) == (1, 2)

    # 草稿不改變已發布版本
    d3 = api.post(f"/api/cards/{cid}/drafts", {})
    api.put(f"/api/revisions/{d3['id']}", {"body": "尚未發布的第三版"})
    card = api.get(f"/api/cards/{cid}")
    assert card["latest_published"]["id"] == v2["id"]
    assert card["latest_published"]["body"] == "EMA 摘要第二版：EMA 是對 student 權重的低通濾波。"
    assert [r["status"] for r in card["revisions"]] == ["published", "published", "draft"]

    # 已發布版本不可修改
    assert api.c.put(f"/api/revisions/{v1['id']}", json={"body": "x"}).status_code == 409
    assert api.c.post(f"/api/revisions/{v1['id']}/publish").status_code == 409

    # 兩篇論文的標記都開到最新發布版（重啟後亦然）
    api2 = make_api()
    for key in ("dino", "byol"):
        marks = api2.get(f"/api/versions/{s['papers'][key]['version']['id']}/anchors")["anchors"]
        ema_marks = [c for a in marks for c in a["cards"] if c["card_id"] == cid]
        assert len(ema_marks) == 1
        assert ema_marks[0]["published_version"] == 2
        assert ema_marks[0]["published_revision_id"] == v2["id"]

    # 舊版及原訊息可查
    old = api2.get(f"/api/revisions/{v1['id']}")
    assert old["version_no"] == 1 and "人工編輯" in old["body"]
    card = api2.get(f"/api/cards/{cid}")
    sup = next(r for r in card["revisions"] if r["id"] == v1["id"])["supporting_message_ids"]
    assert sup == [m["id"] for m in s["ema_msgs"]]
    for mid in sup:
        assert api2.get(f"/api/messages/{mid}")["card_id"] == cid


def test_chat_context_uses_published_summary(api):
    s = full_scenario(api)
    disc = s["card"]["discussions"][0]["id"]
    api.post(f"/api/discussions/{disc}/messages", {"content": "再解釋一次 EMA"})
    log = api.get("/api/llm-log?limit=1")[0]
    assert "最新已發布摘要（v2）" in log["request"]["system"]
    assert len(log["request"]["messages"]) == 3  # 先前一問一答＋新問題


def test_delete_card_removes_dependents_and_preserves_other_reading_data(make_api, data_dir):
    api = make_api()
    scenario = full_scenario(api)
    card, child, grand = (scenario[key] for key in ("card", "child", "grand"))
    cid, did = card["id"], card["discussions"][0]["id"]
    draft = api.post(f"/api/cards/{cid}/drafts", {})
    published = scenario["v2"]
    api.post(f"/api/cards/{cid}/branch", {
        "revision_id": published["id"], "target_id": grand["id"],
        "start": 0, "end": 3, "quote": published["body"][:3],
    })
    dino = scenario["papers"]["dino"]
    v1 = dino["version"]["id"]
    v2 = api.import_pdf("dino_v2")["version"]["id"]
    api.parse(v2, doc_text("dino_v2"))
    relocations = api.post(f"/api/papers/{dino['paper']['id']}/relocate", {"from_version_id": v1, "to_version_id": v2})
    assert relocations["results"]
    lookup = api.post("/api/lookup", {"term": "momentum"})
    word = api.post("/api/vocabulary", {
        "term": "momentum", "definition": lookup["result"], "provider": lookup["provider"],
        "model": lookup["model"], "source": api.anchor_payload(v1, doc_text("dino_v1"), "momentum"),
    })
    all_sources = api.get(f"/api/cards/{cid}")["sources"]

    assert api.ok(api.c.delete(f"/api/cards/{cid}")) == {"ok": True}
    api = make_api()
    for endpoint in (
        f"/api/cards/{cid}", f"/api/discussions/{did}/messages",
        f"/api/messages/{scenario['ema_msgs'][1]['id']}", f"/api/revisions/{draft['id']}",
        f"/api/revisions/{published['id']}",
    ):
        assert api.c.get(endpoint).status_code == 404
    assert api.c.delete(f"/api/cards/{cid}").status_code == 404
    assert {item["id"] for item in api.get("/api/cards")} == {child["id"], grand["id"]}
    edges = api.get("/api/graph")["edges"]
    assert [(edge["parent_card_id"], edge["child_card_id"]) for edge in edges] == [(child["id"], grand["id"])]
    assert api.get(f"/api/discussions/{child['discussions'][0]['id']}/messages") == scenario["child_msgs"]
    assert api.c.get(f"/api/versions/{v1}/file").status_code == 200
    assert api.get("/api/vocabulary") == [word]
    anchors = api.get(f"/api/versions/{v1}/anchors")["anchors"]
    assert all(item["cards"] == [] for item in anchors)
    assert [item["id"] for item in anchors if item["in_vocabulary"]] == [word["source_anchor_id"]]
    assert api.get(f"/api/versions/{v2}/anchors")["pending_relocations"] == []
    for source in all_sources:
        assert api.c.put(f"/api/sources/{source['id']}/note", json={"note": "deleted"}).status_code == 404
    conn = db.connect(data_dir)
    try:
        assert conn.execute("SELECT COUNT(*) FROM relocations").fetchone()[0] == 0
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    finally:
        conn.close()
