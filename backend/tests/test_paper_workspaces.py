from scenario import full_scenario


def test_cards_and_graph_are_scoped_to_each_paper(api):
    scenario = full_scenario(api)
    dino = scenario["papers"]["dino"]["paper"]["id"]
    byol = scenario["papers"]["byol"]["paper"]["id"]
    shared, child, grand = (scenario[key]["id"] for key in ("card", "child", "grand"))
    only_dino = api.post("/api/cards", {"title": "DINO 筆記", "paper_id": dino})["id"]
    only_byol = api.post("/api/cards", {"title": "BYOL 筆記", "paper_id": byol})["id"]
    unassigned = api.post("/api/cards", {"title": "未歸屬的舊卡"})["id"]
    api.post(f"/api/cards/{only_dino}/edges", {"target_id": only_byol})
    inside = api.post(f"/api/cards/{only_dino}/edges", {"target_id": shared})
    message = scenario["ema_msgs"][-1]
    quote = message["content"][:3]
    scoped_branch = api.post(f"/api/cards/{shared}/branch", {
        "message_id": message["id"], "paper_id": byol, "quote": quote, "start": 0, "end": len(quote),
        "title": "BYOL 子卡",
    })["id"]
    cards = {card["id"]: set(card["paper_ids"]) for card in api.get("/api/cards")}
    assert cards == {
        shared: {dino, byol}, child: {dino, byol}, grand: {dino, byol},
        only_dino: {dino}, only_byol: {byol}, unassigned: set(), scoped_branch: {byol},
    }
    graph_dino = api.get(f"/api/graph?paper_id={dino}")
    graph_byol = api.get(f"/api/graph?paper_id={byol}")
    assert {node["id"] for node in graph_dino["nodes"]} == {shared, child, grand, only_dino}
    assert {node["id"] for node in graph_byol["nodes"]} == {shared, child, grand, only_byol, scoped_branch}
    assert {edge["id"] for edge in graph_dino["edges"]} == {
        scenario["child"]["parents"][0]["id"], scenario["grand"]["parents"][0]["id"], inside["id"],
    }
    assert api.get("/api/graph?paper_id=") == {
        "nodes": [{"id": unassigned, "title": "未歸屬的舊卡"}], "edges": [],
    }
    assert api.c.get("/api/graph?paper_id=missing").status_code == 404
