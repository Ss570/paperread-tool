import { useEffect, useState } from "react";
import { api, type AnchorIn, type LlmResult, type TranslationMode } from "../api";

const MODE_LABELS: Record<TranslationMode, string> = {
  literal: "直譯", idiomatic: "意譯", deep: "深度理解",
};

export function LookupPanel({ kind, source, onClose, onSaved }: {
  kind: "lookup" | "translate"; source: AnchorIn; onClose: () => void; onSaved: () => void;
}) {
  const [mode, setMode] = useState<TranslationMode>("literal");
  const [result, setResult] = useState<LlmResult>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setError("");
    const request = kind === "lookup" ? api.lookup(source.quote) : api.translate(source.quote, mode);
    request.then((data) => { if (active) setResult(data); },
      (err) => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [kind, source.quote, mode, attempt]);
  return <div className="panel" data-testid={`${kind}-panel`}>
    <div className="row between">
      <h2>{kind === "lookup" ? "查詞" : "段落翻譯（繁中）"}</h2>
      <button onClick={onClose}>關閉</button>
    </div>
    <blockquote data-testid="sent-text">{source.quote}</blockquote>
    {kind === "translate" && <label>翻譯模式<select value={mode} onChange={(e) => setMode(e.target.value as TranslationMode)}>
      {Object.entries(MODE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>}
    {result && <>
      <div className={`badge provider-${result.provider}`}>
        {result.provider === "fake" ? "替身輸出（非真實模型）"
          : kind === "lookup" ? `AI 解釋 · ${result.model}` : `${result.provider} · ${result.model}`}
      </div>
      {result.cached && <span className="muted">已保存的翻譯</span>}
      <div className="result" data-testid="llm-result">{result.result}</div>
      {result.explanation && <section><h3>理解補充</h3><div className="result">{result.explanation}</div></section>}
      {kind === "lookup" && <button disabled={saved || saving} onClick={async () => {
        setSaving(true);
        setError("");
        try { await api.saveVocabulary(source.quote, result, source); setSaved(true); onSaved(); }
        catch (e) { setError(String(e)); }
        finally { setSaving(false); }
      }}>{saved ? "已儲存詞條" : "儲存詞條"}</button>}
    </>}
    {error && <div role="alert" className="error">{error}
      {!result && <button onClick={() => setAttempt((n) => n + 1)}>重試</button>}
    </div>}
    {!result && !error && <span role="status" className="muted">處理中…</span>}
  </div>;
}
