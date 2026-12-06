"""Integration checks for reading, tools, discussion, and the graph."""

import json

from app.llm import FakeProvider, LLMError
from conftest import doc_text
from scenario import full_scenario


def test_reading_state_translation_cache_and_explicit_vocabulary(api):
    p = api.import_pdf("dino_v1")
    version = p["version"]["id"]
    text = doc_text("dino_v1")
    api.parse(version, text)
    payload = {"page_index": 0, "scroll_offset": 0.52, "zoom": 1.3, "rotation": 90}
    api.put(f"/api/versions/{version}/reading-state", payload)
    assert api.get("/api/reading-states")[0]["scroll_offset"] == 0.52
    assert api.c.put(f"/api/versions/{version}/reading-state", json={**payload, "page_index": 8}).status_code == 422
    lookup = api.post("/api/lookup", {"term": "momentum"})
    assert lookup["definitionSource"] == "fake"
    assert api.get("/api/vocabulary") == []
    payload = {"term": "momentum", "definition": lookup["result"], "provider": lookup["provider"],
               "model": lookup["model"], "source": api.anchor_payload(version, text, "momentum", n=2)}
    word = api.post("/api/vocabulary", payload)
    assert api.get("/api/vocabulary") == [word] and word["source_anchor_id"]

    results = {}
    for mode in ("literal", "idiomatic", "deep"):
        body = {"text": "A momentum encoder retains EMA.", "mode": mode, "context": "Synthetic"}
        r = api.post("/api/translate", body)
        assert r["cached"] is False
        assert api.post("/api/translate", body) == {**r, "cached": True}
        results[mode] = r
    assert results["deep"]["explanation"] and "替身補充" not in results["deep"]["result"]
    assert "意譯替身" in results["idiomatic"]["result"]
    assert not api.post("/api/translate", {**body, "context": "Other"})["cached"]


def test_cancel_restore_and_reference_a_published_revision(make_api):
    api = make_api()
    s = full_scenario(api)
    card = s["card"]
    current = api.get(f"/api/cards/{card['id']}")["latest_published"]
    draft = api.post(f"/api/cards/{card['id']}/drafts", {})
    assert api.c.delete(f"/api/revisions/{draft['id']}").status_code == 200
    assert api.get(f"/api/cards/{card['id']}")["latest_published"]["id"] == current["id"]
    assert api.c.delete(f"/api/revisions/{current['id']}").status_code == 409
    old = next(r for r in api.get(f"/api/cards/{card['id']}")["revisions"] if r["version_no"] == 1)
    restored = api.post(f"/api/revisions/{old['id']}/restore", {})
    assert restored["version_no"] == 3 and restored["body"] == old["body"]
    assert restored["supporting_message_ids"] == old["supporting_message_ids"]

    child = s["child"]
    excerpt = old["body"][:4]
    api.post(f"/api/cards/{card['id']}/branch", {"revision_id": old["id"], "start": 0, "end": len(excerpt),
             "quote": excerpt, "target_id": child["id"], "kind": "APPLIED_IN"})
    api.post(f"/api/cards/{child['id']}/edges", {"target_id": card["id"], "kind": "CONTRASTS_WITH"})
    graph = make_api().get("/api/graph")
    assert len(graph["nodes"]) == 3
    assert {(e["parent_card_id"], e["child_card_id"], e["kind"]) for e in graph["edges"]} >= {
        (card["id"], child["id"], "APPLIED_IN"), (child["id"], card["id"], "CONTRASTS_WITH"),
    }
    linked = make_api().get(f"/api/cards/{child['id']}")
    assert any(e["origin_revision_id"] == old["id"] and e["origin_quote"] == excerpt for e in linked["parents"])


def test_chat_stream_commits_only_completed_turns(make_api):
    class FailedStream(FakeProvider):
        def chat_stream(self, ctx, history, user, emit, cancelled):
            emit("uncommitted")
            raise LLMError("請重試")

    api = make_api()
    card = api.post("/api/cards", {"title": "EMA"})
    did = card["discussions"][0]["id"]
    path = f"/api/discussions/{did}"
    failure = make_api(provider=FailedStream())
    response = failure.c.post(f"{path}/stream", json={"content": "try once"})
    assert [json.loads(line)["type"] for line in response.text.splitlines()] == ["delta", "error"]
    assert api.get(f"{path}/messages") == []
    response = api.c.post(f"{path}/stream", json={"content": "try again"})
    frames = [json.loads(line) for line in response.text.splitlines()]
    assert len(frames) > 2 and frames[-1]["type"] == "complete"
    assert "".join(f["text"] for f in frames[:-1]) == frames[-1]["messages"][1]["content"]
    assert api.get(f"{path}/messages") == frames[-1]["messages"]


def test_local_origin_blank_text_and_unresolved_version(api):
    original = api.import_pdf("dino_v1")
    vid = original["version"]["id"]
    text = doc_text("dino_v1")
    api.parse(vid, text)
    card = api.post("/api/cards", {"title": "Source", "anchor": api.anchor_payload(vid, text, "momentum encoder")})
    other = api.import_pdf("no_text_layer")["version"]["id"]
    api.parse(other, "")
    result = api.post(f"/api/papers/{original['paper']['id']}/relocate",
                      {"from_version_id": vid, "to_version_id": other})
    assert result["results"][0]["status"] == "not_found"
    assert api.get(f"/api/cards/{card['id']}")["sources"] == card["sources"]
    # A new extraction can make a valid manual selection available.
    replacement = "Manually chosen replacement."
    api.parse(other, replacement)
    api.post(f"/api/relocations/{result['results'][0]['relocation_id']}/resolve",
             api.anchor_payload(other, replacement, replacement))
    sources = api.get(f"/api/cards/{card['id']}")["sources"]
    assert len(sources) == 2 and sources[0]["id"] == card["sources"][0]["id"]
    assert sources[1]["quote"] == replacement and sources[1]["version_id"] == other
    assert api.c.post("/api/translate", json={"text": "   "}).status_code == 422
    assert api.c.post("/api/translate", json={"text": "x"}, headers={"Origin": "https://example.org"}).status_code == 403


def test_client_disconnect_cancels_a_partial_turn(make_api):
    import asyncio
    from threading import Event

    stopped = Event()

    class WaitForDisconnect(FakeProvider):
        def chat_stream(self, ctx, history, user, emit, cancelled):
            from time import monotonic, sleep
            emit("partial")
            deadline = monotonic() + 2
            while not cancelled() and monotonic() < deadline:
                sleep(0.01)
            if cancelled():
                stopped.set()
                raise LLMError("已停止")
            raise AssertionError("client disconnect did not cancel provider")

    api = make_api(provider=WaitForDisconnect())
    card = api.post("/api/cards", {"title": "Disconnect"})
    did = card["discussions"][0]["id"]

    async def send_request():
        app = api.c.app
        path = f"/api/discussions/{did}/stream"
        queue = asyncio.Queue()
        queue.put_nowait({"type": "http.request", "body": b'{"content":"synthetic"}', "more_body": False})

        async def send(frame):
            if frame["type"] == "http.response.body" and b"partial" in frame.get("body", b""):
                queue.put_nowait({"type": "http.disconnect"})

        await asyncio.wait_for(app({
            "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1",
            "method": "POST", "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"",
            "headers": [(b"host", b"127.0.0.1"), (b"content-type", b"application/json")],
            "client": ("127.0.0.1", 20000), "server": ("127.0.0.1", 80), "root_path": "",
        }, queue.get, send), timeout=5)
        assert await asyncio.to_thread(stopped.wait, 2)

    asyncio.run(send_request())
    assert api.get(f"/api/discussions/{did}/messages") == []
