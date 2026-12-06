from app import backup
from app.llm import FakeProvider, LLMError
from app.main import HISTORY_LIMIT


def test_archive_covers_every_message_publishes_and_starts_an_empty_thread(make_api, tmp_path):
    long_answer = "起" + ("繁" * 6250) + "終"

    class Recorder(FakeProvider):
        def __init__(self):
            self.covered = []

        def chat(self, context, history, user):
            result = super().chat(context, history, user)
            if user == "第一個問題":
                result.text = long_answer
            return result

        def summarize(self, title, transcript, context="", *, detailed=False):
            if detailed:
                self.covered.extend(transcript)
                assert sum(len(message["content"].encode()) for message in transcript) <= HISTORY_LIMIT
            return super().summarize(title, transcript, context, detailed=detailed)

    model = Recorder()
    api = make_api(provider=model)
    card = api.post("/api/cards", {"title": "合成卡"})
    cid, did = card["id"], card["discussions"][0]["id"]
    messages_path = f"/api/discussions/{did}/messages"
    archive_path = f"/api/discussions/{did}/archive"
    assert api.c.post(archive_path).status_code == 422
    messages = api.post(messages_path, {"content": "第一個問題"}) + api.post(messages_path, {"content": "最後一個問題"})
    previous = api.post(f"/api/cards/{cid}/drafts", {})
    api.post(f"/api/revisions/{previous['id']}/publish")

    result = api.post(archive_path)
    replacement = result["discussion"]["id"]
    revision = result["revision"]
    assert replacement != did
    assert api.get(f"/api/discussions/{replacement}/messages") == []
    assert api.get(messages_path) == messages
    assert api.c.post(messages_path, json={"content": "舊串不可寫入"}).status_code == 409
    assert api.c.post(archive_path).status_code == 409
    assert "".join(item["content"] for item in model.covered) == "".join(item["content"] for item in messages)
    assert revision["status"] == "published" and revision["version_no"] == 2
    assert revision["source_discussion_id"] == did
    assert revision["supporting_message_ids"] == [message["id"] for message in messages]
    reloaded = make_api().get(f"/api/cards/{cid}")
    assert reloaded["latest_published"] == revision
    assert reloaded["discussions"] == [result["discussion"]]
    archive = reloaded["discussion_archives"][0]
    assert archive["id"] == did and archive["revision_id"] == revision["id"]
    assert "第一個問題" in archive["recap"] and "最後一個問題" in archive["recap"]

    snapshot = tmp_path / "archive.zip"
    original = api.c.app.state.data_dir
    backup.export_archive(original, snapshot)
    restored_dir = tmp_path / "restored"
    backup.restore_archive(snapshot, restored_dir)
    restored = make_api(path=restored_dir)
    assert restored.get(f"/api/cards/{cid}") == reloaded
    assert restored.get(messages_path) == messages
    assert api.c.delete(f"/api/cards/{cid}").status_code == 200
    assert api.c.get(messages_path).status_code == 404


def test_failed_summary_leaves_the_entire_thread_active(make_api):
    class FailsSummary(FakeProvider):
        def summarize(self, title, transcript, context="", *, detailed=False):
            if not detailed:
                raise LLMError("合成的模型錯誤")
            return super().summarize(title, transcript, context, detailed=detailed)

    api = make_api(provider=FailsSummary())
    card = api.post("/api/cards", {"title": "合成卡"})
    did = card["discussions"][0]["id"]
    path = f"/api/discussions/{did}"
    original = api.post(f"{path}/messages", {"content": "保留我"})
    failed = api.c.post(f"{path}/archive")
    assert failed.status_code == 502
    after = api.get(f"/api/cards/{card['id']}")
    assert after["discussions"] == card["discussions"]
    assert after["discussion_archives"] == after["revisions"] == []
    assert api.get(f"{path}/messages") == original


def test_archive_rejects_a_thread_updated_during_summarization(make_api):
    class InterleavedChat(FakeProvider):
        def summarize(self, title, transcript, context="", *, detailed=False):
            if detailed:
                api.post(f"{path}/messages", {"content": "總結期間的新問答"})
            return super().summarize(title, transcript, context, detailed=detailed)

    api = make_api(provider=InterleavedChat())
    card = api.post("/api/cards", {"title": "合成卡"})
    path = f"/api/discussions/{card['discussions'][0]['id']}"
    api.post(f"{path}/messages", {"content": "原本的對話"})
    assert api.c.post(f"{path}/archive").status_code == 409
    assert len(api.get(f"{path}/messages")) == 4
    assert api.get(f"/api/cards/{card['id']}")["discussion_archives"] == []
