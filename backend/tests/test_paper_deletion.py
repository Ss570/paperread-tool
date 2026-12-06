from app import db
from conftest import doc_text
from scenario import full_scenario


def test_deleting_a_paper_keeps_shared_cards_and_removes_exclusive_data(api, data_dir):
    scenario = full_scenario(api)
    a, b = (scenario["papers"][key] for key in ("dino", "byol"))
    pid, vid = a["paper"]["id"], a["version"]["id"]
    shared = scenario["card"]["id"]
    exclusive = api.post("/api/cards", {"title": "獨立筆記", "paper_id": pid})
    deleted = exclusive["id"]
    discussion = exclusive["discussions"][0]["id"]
    chat = api.post(f"/api/discussions/{discussion}/messages", {"content": "獨立問答"})
    archive = api.post(f"/api/discussions/{discussion}/archive")
    api.post(f"/api/cards/{shared}/edges", {"target_id": deleted})
    word = api.post("/api/vocabulary", {
        "term": "momentum", "definition": "動量", "provider": "fake",
        "source": api.anchor_payload(vid, doc_text("dino_v1"), "momentum"),
    })
    api.put(f"/api/versions/{vid}/reading-state", {"page_index": 0, "scroll_offset": 0, "zoom": 1, "rotation": 0})
    assert api.ok(api.c.delete(f"/api/papers/{pid}")) == {
        "deleted_card_ids": [deleted], "file_removed": True,
    }
    for route in (f"/api/cards/{deleted}", f"/api/versions/{vid}/file", f"/api/messages/{chat[0]['id']}",
                  f"/api/revisions/{archive['revision']['id']}"):
        assert api.c.get(route).status_code == 404
    assert api.c.delete(f"/api/papers/{pid}").status_code == 404
    assert not (data_dir / a["version"]["file_path"]).exists()
    assert (data_dir / b["version"]["file_path"]).is_file()
    kept = api.get(f"/api/cards/{shared}")
    assert [source["paper_id"] for source in kept["sources"]] == [b["paper"]["id"]]
    assert api.get(f"/api/discussions/{kept['discussions'][0]['id']}/messages") == scenario["ema_msgs"]
    assert kept["latest_published"] == scenario["v2"]
    assert [item["id"] for item in api.get("/api/papers")] == [b["paper"]["id"]]
    assert api.get("/api/reading-states") == []
    assert api.get("/api/vocabulary") == [{**word, "source_anchor_id": None}]
    conn = db.connect(data_dir)
    try:
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    finally:
        conn.close()
