"""C 查詞與翻譯：各自入口、只送出所選內容、譯文保留術語；真實 provider 用 mock 檢查請求形狀。"""

from types import SimpleNamespace

import pytest

from app import llm as llm_mod
from app.llm import AnthropicProvider, LLMError

WORD = "momentum"
PARA = ("Concretely, we use an exponential moving average (EMA) on the student weights, "
        "i.e., a momentum encoder, to build the teacher.")


def test_lookup_sends_only_selected_word(api):
    r = api.post("/api/lookup", {"term": WORD})
    assert r["provider"] == "fake" and "動量" in r["result"]
    log = api.get("/api/llm-log?limit=1")[0]
    assert log["kind"] == "lookup" and log["request"] == {"system": "SYS_LOOKUP", "user": WORD}


def test_translate_sends_only_selection_and_keeps_terms(api):
    r = api.post("/api/translate", {"text": PARA})
    assert r["source"] == PARA
    assert r["result"].startswith("【替身譯文")
    for term in ("exponential moving average", "EMA", "momentum encoder"):
        assert term in r["result"]
    assert "指數移動平均（exponential moving average）" in r["result"]
    log = api.get("/api/llm-log?limit=1")[0]
    assert log["kind"] == "translate" and log["request"]["user"] == PARA


def test_lookup_and_translate_are_separate_entrances(api):
    r = api.c.post("/api/lookup", json={"term": PARA})
    assert r.status_code == 422  # 段落不能走查詞入口
    assert api.c.post("/api/translate", json={"text": "  "}).status_code == 422


class _FakeMessages:
    def __init__(self, text="譯文：指數移動平均（exponential moving average, EMA）", stop="end_turn"):
        self.calls = []
        self.text, self.stop = text, stop

    def create(self, **kw):
        self.calls.append(kw)
        return SimpleNamespace(stop_reason=self.stop,
                               content=[SimpleNamespace(type="thinking", thinking=""),
                                        SimpleNamespace(type="text", text=self.text)])


def _provider(messages):
    p = AnthropicProvider.__new__(AnthropicProvider)
    import anthropic
    p._anthropic = anthropic
    p.model = llm_mod.DEFAULT_MODEL
    p.client = SimpleNamespace(beta=SimpleNamespace(messages=messages))
    return p


def test_anthropic_request_shape_contains_only_selection():
    msgs = _FakeMessages()
    p = _provider(msgs)
    res = p.translate(PARA)
    call = msgs.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["messages"] == [{"role": "user", "content": PARA}]
    assert "保留專業術語" in call["system"] and "繁體中文" in call["system"]
    assert call["thinking"] == {"type": "adaptive"}
    assert "fallbacks" not in call
    assert res.text.startswith("譯文") and res.provider == "anthropic"
    p.lookup(WORD)
    assert msgs.calls[1]["messages"] == [{"role": "user", "content": WORD}]


def test_anthropic_refusal_is_error():
    p = _provider(_FakeMessages(stop="refusal"))
    with pytest.raises(LLMError):
        p.translate(PARA)


def test_llm_error_maps_to_502(make_api):
    class Boom(llm_mod.FakeProvider):
        def translate(self, text):
            raise LLMError("模型認證失敗")
    api = make_api(provider=Boom())
    r = api.c.post("/api/translate", json={"text": PARA})
    assert r.status_code == 502 and "認證" in r.json()["detail"]
