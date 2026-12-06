from __future__ import annotations

import io
import json
import zipfile
from queue import Empty, Queue
from time import monotonic

import pytest
from fastapi.testclient import TestClient

from app.codex_oauth import CODEX_CHAT, MODEL, AppServer, CodexOAuthProvider
from app.llm import LLMError, SYS_LOOKUP, SYS_SUMMARY, SYS_TRANSLATE
from app.main import HISTORY_LIMIT, create_app

AUTH_URL = "https://auth.openai.com/oauth/authorize?state=mock"
SAMPLE = "A momentum encoder uses an exponential moving average (EMA)."


class ProtocolStub:
    def __init__(self, home, *, signed_in=True):
        self.cwd = str(home / "empty-cwd")
        self.signed_in = signed_in
        self.selected_model = MODEL
        self.calls = []
        self.events = Queue()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        pass

    def call(self, method, params, **_options):
        self.calls.append((method, params))
        if method == "account/read":
            return {"account": {"type": "chatgpt", "email": "private@example.local"} if self.signed_in else None}
        if method == "account/login/start":
            return {"type": "chatgpt", "loginId": "login-id", "authUrl": AUTH_URL}
        if method == "model/list":
            return {"data": [{"model": MODEL}], "nextCursor": None}
        if method == "thread/start":
            return {"thread": {"id": "thread-id"}, "model": self.selected_model, "modelProvider": "openai"}
        if method == "turn/start":
            return {"turn": {"id": "turn-id"}}
        raise AssertionError(method)

    def event(self, deadline):
        try:
            return self.events.get(timeout=min(2, max(0, deadline - monotonic())))
        except Empty:
            raise LLMError("test timeout") from None

    def complete(self, *, status="completed", error=None, answer="繁中回覆（EMA）"):
        items = [
            {"id": "progress", "type": "agentMessage", "phase": "commentary", "text": "progress only"},
            {"id": "reply", "type": "agentMessage", "phase": "final_answer", "text": answer},
        ]
        self.events.put({"method": "turn/completed", "params": {
            "threadId": "thread-id", "turn": {"id": "turn-id", "items": items, "status": status, "error": error},
        }})


@pytest.fixture
def codex_client(tmp_path):
    stub = ProtocolStub(tmp_path)
    provider = CodexOAuthProvider(tmp_path / "codex-oauth", server_factory=lambda _: stub)
    with TestClient(create_app(tmp_path, provider), base_url="http://127.0.0.1") as client:
        yield stub, client


def test_default_provider_uses_reader_home_and_backup_excludes_it(tmp_path, monkeypatch):
    monkeypatch.delenv("PAPERREAD_LLM", raising=False)
    home = tmp_path / "codex-oauth"
    home.mkdir()
    (home / "placeholder").write_text("synthetic local OAuth state")
    with TestClient(create_app(tmp_path), base_url="http://localhost") as client:
        health = client.get("/api/health").json()
        assert (health["provider"], health["model"]) == ("codex", MODEL)
        with zipfile.ZipFile(io.BytesIO(client.get("/api/backup/export").content)) as archive:
            assert sorted(archive.namelist()) == ["manifest.json", "paperread.sqlite"]


def test_managed_oauth_lifecycle_and_origin(codex_client):
    stub, client = codex_client
    stub.signed_in = False
    assert client.get("/api/codex/status").json()["state"] == "signed_out"
    assert client.post("/api/codex/login", json={}, headers={"origin": "https://example.org"}).status_code == 403
    assert client.post("/api/codex/login").status_code == 403
    assert client.get("/api/codex/status", headers={"host": "example.org"}).status_code == 400
    response = client.post("/api/codex/login", json={}, headers={"origin": "http://127.0.0.1"})
    assert response.json() == {"authUrl": AUTH_URL}
    assert response.headers["Cache-Control"] == "no-store"
    assert client.post("/api/codex/login", json={}).json() == {"authUrl": AUTH_URL}
    assert client.get("/api/codex/status").json() == {"state": "signing_in", "catalogListed": None}
    stub.signed_in = True
    stub.events.put({"method": "account/login/completed", "params": {"loginId": "login-id", "success": True}})
    deadline = monotonic() + 2
    while monotonic() < deadline:
        result = client.get("/api/codex/status").json()
        if result["state"] == "signed_in":
            break
    assert result == {"state": "signed_in", "catalogListed": True, "message": None}
    assert [params for method, params in stub.calls if method == "account/login/start"] == [{"type": "chatgpt"}]


def test_luna_routes_use_text_and_scoped_context(codex_client):
    stub, client = codex_client
    for endpoint, body in (("lookup", {"term": "momentum"}), ("translate", {"text": SAMPLE})):
        stub.complete()
        reply = client.post(f"/api/{endpoint}", json=body).json()
        assert (reply["provider"], reply["model"], reply["result"]) == ("codex", MODEL, "繁中回覆（EMA）")
    card = client.post("/api/cards", json={"title": "Synthetic card"}).json()
    discussion = card["discussions"][0]["id"]
    stub.complete()
    reply = client.post(f"/api/discussions/{discussion}/messages", json={"content": "Explain EMA."}).json()
    assert reply[1]["provider"] == "codex"
    stub.complete()
    draft = client.post(f"/api/cards/{card['id']}/drafts", json={}).json()
    assert draft["body"] == "繁中回覆（EMA）"

    threads = [args for method, args in stub.calls if method == "thread/start"]
    assert [x["developerInstructions"] for x in threads] == [SYS_LOOKUP, SYS_TRANSLATE, CODEX_CHAT, SYS_SUMMARY]
    for thread in threads:
        assert thread["model"] == MODEL and thread["allowProviderModelFallback"] is False
        assert thread["approvalPolicy"] == "never" and thread["sandbox"] == "read-only"
        assert thread["ephemeral"] and thread["environments"] == thread["dynamicTools"] == []
        assert thread["cwd"] == stub.cwd
    turns = [args for method, args in stub.calls if method == "turn/start"]
    for turn in turns:
        assert turn["model"] == MODEL and turn["environments"] == []
        assert len(turn["input"]) == 1 and turn["input"][0]["type"] == "text"
    texts = [args["input"][0]["text"] for args in turns]
    assert texts[:2] == ["momentum", SAMPLE]
    assert json.loads(texts[2]) == {
        "context": "卡片主題：Synthetic card", "history": [], "question": "Explain EMA.",
    }
    assert json.loads(texts[3]) == {
        "card": "Synthetic card", "context": "卡片主題：Synthetic card", "messages": [
            {"role": "user", "content": "Explain EMA."}, {"role": "assistant", "content": "繁中回覆（EMA）"},
        ],
    }


@pytest.mark.parametrize("answer", ["已記下該代號。", "長" * 5998 + "。", "長" * 6100 + "。"])
def test_luna_stream_replays_the_previous_turn_after_the_session_closes(codex_client, answer):
    stub, client = codex_client
    card = client.post("/api/cards", json={"title": "合成實驗"}).json()
    first = card["discussions"][0]["id"]
    other = client.post(f"/api/cards/{card['id']}/discussions", json={"title": "另一組"}).json()["id"]
    question = "合成樣本的代號是琥珀水獺-742。"
    followup = "剛才的代號是什麼？"

    for discussion, content, reply in (
        (first, question, answer),
        (other, "另一組的代號是銀杏海星-951。", "收到。"),
        (first, followup, "琥珀水獺-742"),
    ):
        if content == followup:
            client.app.state.llm.discard_discussion(first)
        stub.complete(answer=reply)
        response = client.post(f"/api/discussions/{discussion}/stream", json={"content": content})
        frames = [json.loads(line) for line in response.text.splitlines()]
        assert frames[-1]["type"] == "complete"
        assert frames[-1]["messages"][1]["content"] == reply

    turns = [args for method, args in stub.calls if method == "turn/start"]
    payloads = [json.loads(turn["input"][0]["text"]) for turn in turns]
    assert payloads[1]["history"] == []
    last = payloads[2]
    assert last["question"] == followup
    assert last["history"][0] == {"role": "user", "content": question}
    previous = last["history"][1]
    assert previous["role"] == "assistant"
    assert previous["content"] and answer.endswith(previous["content"])
    if len(question.encode()) + len(answer.encode()) <= HISTORY_LIMIT:
        assert previous["content"] == answer
    assert len(last["history"]) == 2
    assert sum(len(m["content"].encode()) for m in last["history"]) <= HISTORY_LIMIT
    stored = client.get(f"/api/discussions/{first}/messages").json()
    assert [m["content"] for m in stored] == [question, answer, followup, "琥珀水獺-742"]


def test_luna_reuses_the_native_session_and_recovers_after_a_failed_turn(codex_client):
    stub, client = codex_client
    discussion = client.post("/api/cards", json={"title": "合成實驗"}).json()["discussions"][0]["id"]
    path = f"/api/discussions/{discussion}/stream"
    for content, answer in (("第一輪", "收到"), ("第二輪", "完成")):
        stub.complete(answer=answer)
        response = client.post(path, json={"content": content})
        assert json.loads(response.text.splitlines()[-1])["type"] == "complete"
    assert [method for method, _ in stub.calls].count("thread/start") == 1
    turn_args = [args for method, args in stub.calls if method == "turn/start"]
    assert turn_args[0]["threadId"] == turn_args[1]["threadId"]
    assert json.loads(turn_args[1]["input"][0]["text"])["history"] == []

    stub.complete(status="failed", error={"message": "429"})
    response = client.post(path, json={"content": "未完成"})
    assert json.loads(response.text.splitlines()[-1])["type"] == "error"
    stub.complete(answer="重試完成")
    response = client.post(path, json={"content": "重試"})
    assert json.loads(response.text.splitlines()[-1])["type"] == "complete"
    assert [method for method, _ in stub.calls].count("thread/start") == 2
    turn_args = [args for method, args in stub.calls if method == "turn/start"]
    assert [item["content"] for item in json.loads(turn_args[-1]["input"][0]["text"])["history"]] == [
        "第一輪", "收到", "第二輪", "完成",
    ]


@pytest.mark.parametrize("failure", ["signed_out", "selected_other", "rerouted", "tool", "upstream"])
def test_errors_cannot_fall_back_or_log_raw_upstream(codex_client, failure):
    stub, client = codex_client
    expected = "模型"
    if failure == "signed_out":
        stub.signed_in = False
        expected = "登入"
    elif failure == "selected_other":
        stub.selected_model = "other"
    elif failure == "rerouted":
        stub.events.put({"method": "model/rerouted", "params": {
            "threadId": "thread-id", "turnId": "turn-id", "toModel": "other",
        }})
    elif failure == "tool":
        stub.events.put({"method": "item/started", "params": {
            "threadId": "thread-id", "turnId": "turn-id", "item": {"type": "commandExecution"},
        }})
        expected = "工具"
    else:
        stub.complete(status="failed", error={"message": "429 private upstream body"})
        expected = "用量"
    result = client.post("/api/translate", json={"text": SAMPLE})
    assert result.status_code == 502
    assert expected in result.json()["detail"]
    assert "private upstream body" not in result.text
    assert client.get("/api/llm-log?limit=1").json() == []


def test_app_server_preserves_early_notifications_and_rejects_server_requests(tmp_path, monkeypatch):
    server = AppServer(tmp_path)
    sent = []
    monkeypatch.setattr(server, "_send", sent.append)
    server._incoming.put({"method": "account/login/completed", "params": {"success": True}})
    server._incoming.put({"id": 1, "result": {"loginId": "id"}})
    assert server.call("account/login/start", {"type": "chatgpt"}) == {"loginId": "id"}
    assert server.event(monotonic() + 1)["method"] == "account/login/completed"
    assert sent == [{"id": 1, "method": "account/login/start", "params": {"type": "chatgpt"}}]
    server._incoming.put({"id": 23, "method": "item/commandExecution/requestApproval", "params": {}})
    with pytest.raises(LLMError, match="授權"):
        server.event(monotonic() + 1)
