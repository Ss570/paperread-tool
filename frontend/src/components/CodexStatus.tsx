import { useCallback, useEffect, useState } from "react";
import { api, type CodexAccountStatus } from "../api";

export function CodexStatus() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<CodexAccountStatus | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const next = await api.codexStatus();
      setStatus(next);
      if (next.state !== "signing_in") setAuthUrl(null);
    } catch (err) {
      setStatus(null);
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!open || status?.state !== "signing_in" || busy) return;
    const timer = window.setTimeout(refresh, 2000);
    return () => window.clearTimeout(timer);
  }, [open, status, busy, refresh]);

  async function start() {
    setBusy(true);
    setError("");
    try {
      const login = await api.codexLogin();
      setAuthUrl(login.authUrl);
      setStatus({ state: "signing_in", catalogListed: null });
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  const stateLabel = status?.state === "signed_in" ? "已登入" :
    status?.state === "signing_in" ? "等待授權" : status?.state === "signed_out" ? "未登入" : null;

  return (
    <div className="codex-status">
      <button aria-expanded={open} aria-controls="codex-status-panel" onClick={() => {
        if (!open) void refresh();
        setOpen(!open);
      }}>
        ChatGPT 登入與狀態{stateLabel ? `（${stateLabel}）` : ""}
      </button>
      {open && (
        <section id="codex-status-panel" className="codex-status-panel" aria-label="ChatGPT 登入與狀態">
          <strong>{stateLabel ?? "ChatGPT 帳號"}</strong>
          {busy && <span className="muted" role="status">查詢中…</span>}
          {status?.state === "signed_in" && (
            <p>{status.catalogListed === true ? "模型目錄列有 GPT-6 Luna，使用時會驗證此帳號的權限。"
              : status.catalogListed === false ? "模型目錄未列出 GPT-6 Luna。請確認帳號的 Codex 權限及 CLI 版本。"
              : "目前無法查詢模型目錄。"}</p>
          )}
          {status?.message && <p role="status">{status.message}</p>}
          {status?.state === "signing_in" && <p>使用本機瀏覽器完成授權，這裡會自動更新。</p>}
          {error && <p role="alert" className="error">{error}</p>}
          <div className="codex-status-actions">
            {authUrl && status?.state === "signing_in" && (
              <a className="button" href={authUrl} target="_blank" rel="noopener noreferrer">開啟 OpenAI 授權頁</a>
            )}
            {!authUrl && (
              <button onClick={start} disabled={busy}>
                {status?.state === "signing_in" ? "取得登入連結"
                  : status?.state === "signed_in" ? "重新登入" : "使用 ChatGPT 登入"}
              </button>
            )}
            <button onClick={refresh} disabled={busy}>更新狀態</button>
          </div>
        </section>
      )}
    </div>
  );
}
