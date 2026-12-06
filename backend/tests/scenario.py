"""A–D 共用情境：兩篇論文的 EMA 選段 → 同一卡；Low-pass Filter 子卡 → 再往下一張；兩版摘要。"""

from __future__ import annotations

from conftest import Api, doc_text

EMA_QUOTE_DINO = "exponential moving average (EMA) on the student\nweights"
EMA_QUOTE_BYOL = "exponential\nmoving average (EMA) of the online parameters"


def import_two_papers(api: Api) -> dict:
    dino = api.import_pdf("dino_v1", title="DINO")
    byol = api.import_pdf("byol", title="BYOL")
    api.parse(dino["version"]["id"], doc_text("dino_v1"))
    api.parse(byol["version"]["id"], doc_text("byol"))
    return {"dino": dino, "byol": byol}


def build_ema_card(api: Api, papers: dict) -> dict:
    dv = papers["dino"]["version"]["id"]
    bv = papers["byol"]["version"]["id"]
    dt, bt = doc_text("dino_v1"), doc_text("byol")
    assert EMA_QUOTE_DINO in dt, "多行選段需跨越換行"
    card = api.post("/api/cards", {
        "title": "EMA",
        "anchor": api.anchor_payload(dv, dt, EMA_QUOTE_DINO, rects=[[0.07, 0.30, 0.49, 0.32], [0.07, 0.32, 0.30, 0.34]]),
        "note": "DINO：teacher 由 student 權重的 EMA 而來",
    })
    card = api.post(f"/api/cards/{card['id']}/sources", {
        "anchor": api.anchor_payload(bv, bt, EMA_QUOTE_BYOL, rects=[[0.07, 0.40, 0.49, 0.42]]),
        "note": "BYOL：target network 是 online 參數的 EMA",
    })
    return card


def discuss_and_branch(api: Api, card: dict) -> dict:
    disc = card["discussions"][0]["id"]
    msgs = api.post(f"/api/discussions/{disc}/messages", {"content": "EMA 在 teacher 更新裡扮演什麼角色？"})
    reply = msgs[1]
    q = "Low-pass Filter"
    s = reply["content"].index(q)
    child = api.post(f"/api/cards/{card['id']}/branch",
                     {"message_id": reply["id"], "quote": q, "start": s, "end": s + len(q),
                      "title": "Low-pass Filter"})
    cdisc = child["discussions"][0]["id"]
    cmsgs = api.post(f"/api/discussions/{cdisc}/messages", {"content": "Low-pass Filter 的直覺是什麼？"})
    creply = cmsgs[1]
    q2 = "cutoff frequency"
    s2 = creply["content"].index(q2)
    grand = api.post(f"/api/cards/{child['id']}/branch",
                     {"message_id": creply["id"], "quote": q2, "start": s2, "end": s2 + len(q2),
                      "title": "Cutoff frequency"})
    gdisc = grand["discussions"][0]["id"]
    api.post(f"/api/discussions/{gdisc}/messages", {"content": "cutoff frequency 和 m 的關係？"})
    return {"ema_msgs": msgs, "child": child, "child_msgs": cmsgs, "grand": grand}


def publish_two_versions(api: Api, card_id: str) -> dict:
    d1 = api.post(f"/api/cards/{card_id}/drafts", {})
    d1 = api.put(f"/api/revisions/{d1['id']}", {"body": d1["body"] + "\n- （人工編輯）v1 定稿"})
    v1 = api.post(f"/api/revisions/{d1['id']}/publish")
    d2 = api.post(f"/api/cards/{card_id}/drafts", {})
    d2 = api.put(f"/api/revisions/{d2['id']}", {"body": "EMA 摘要第二版：EMA 是對 student 權重的低通濾波。"})
    v2 = api.post(f"/api/revisions/{d2['id']}/publish")
    return {"v1": v1, "v2": v2}


def full_scenario(api: Api) -> dict:
    papers = import_two_papers(api)
    card = build_ema_card(api, papers)
    tree = discuss_and_branch(api, card)
    revs = publish_two_versions(api, card["id"])
    return {"papers": papers, "card": card, **tree, **revs}
