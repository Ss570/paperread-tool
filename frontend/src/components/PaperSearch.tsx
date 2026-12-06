import { useEffect, useState } from "react";
import { api, type PdfCopyMatch, type PdfCopyStatus } from "../api";

export function PaperSearch({ pdfId, onPage, onClose }: {
  pdfId: string; onPage: (index: number) => void; onClose: () => void;
}) {
  const [status, setStatus] = useState<PdfCopyStatus | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PdfCopyMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = !status || status.state === "queued";

  useEffect(() => {
    if (!pending) return;
    let current = true;
    let retry: number | undefined;
    async function poll() {
      try {
        const next = await api.pdfCopyStatus(pdfId);
        if (!current) return;
        setStatus(next);
        if (next.state === "queued") retry = window.setTimeout(poll, 800);
      } catch (err) {
        if (current) setError(err instanceof Error ? err.message : String(err));
      }
    }
    void poll();
    return () => { current = false; window.clearTimeout(retry); };
  }, [pdfId, pending]);

  return <section className="panel">
    <div className="row between"><h2>搜尋本篇論文</h2><button onClick={onClose}>關閉搜尋</button></div>
    {error && <p className="error" role="alert">{error}</p>}
    {pending && !error && <p role="status">{status ? "正在建立文字副本…" : "正在查看文字副本…"}</p>}
    {(status?.state === "missing" || status?.state === "failed") && <>
      <p>{status.state === "failed" ? "文字副本解析失敗，可重新解析。" : "這篇論文尚無可搜尋的文字副本。"}</p>
      <div><button disabled={busy} onClick={async () => {
        setBusy(true);
        setError("");
        try {
          await api.preparePdfCopy(pdfId);
          setStatus({ state: "queued", pages_needing_ocr: [] });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}>{status.state === "failed" ? "重試解析" : "建立文字副本"}</button></div>
    </>}
    {status?.state === "ready" && <>
      {status.pages_needing_ocr.length > 0 && <p className="muted">
        {status.pages_needing_ocr.length} 頁可能需要 OCR，目前只搜尋可擷取的文字。
      </p>}
      <form className="row" onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !query.trim()) return;
        setBusy(true);
        setError("");
        try { setResults(await api.searchPdfCopy(pdfId, query.trim())); }
        catch (err) { setError(err instanceof Error ? err.message : String(err)); }
        finally { setBusy(false); }
      }}>
        <label>章節或段落關鍵字<input type="search" maxLength={200} value={query}
          onChange={(event) => setQuery(event.target.value)} /></label>
        <button className="primary" disabled={busy || !query.trim()}>搜尋</button>
      </form>
      <div><a className="button" href={api.pdfCopyUrl(pdfId)} download>下載文字副本（JSON）</a></div>
      {results?.length === 0 && <p role="status">沒有符合的段落。</p>}
      {results?.map((match, index) => <article className="source" key={index}>
        <button className="link" onClick={() => onPage(match.page_index)}>第 {match.page_index + 1} 頁</button>
        {match.section && <span className="muted"> {match.section}</span>}
        <p>{match.snippet}</p>
      </article>)}
    </>}
  </section>;
}
