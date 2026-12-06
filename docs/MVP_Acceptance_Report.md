# MVP 驗收紀錄

2026-12-03，Asia/Taipei。依 [MVP 驗收標準](MVP_Acceptance.md) 執行。

| 平台 | 環境與操作 | 結果 |
| --- | --- | --- |
| Omarchy 實機 | Omarchy 4.5.0，Linux 7.2.15-4-omarchy x86_64，Python 3.12.16，uv 0.13.12，Node v26.14.0，npm 11.21.3，Chromium 158.0.8127.107。Playwright 使用本機 Chromium、1500 × 950 viewport、暫存資料目錄。 | 完整 A–E 在 headless Chromium 通過。包含瀏覽器匯入、滑鼠選取、翻譯、建卡、發布及下載備份。 |
| Windows | 此工作環境沒有 Windows 實機或 VM。PowerShell 腳本與測試入口已備妥。 | 待在 Windows 執行啟動、A–E 及互動操作，取得平台版本和結果。 |

## 實跑命令

| 目錄 | 命令 | 結果 |
| --- | --- | --- |
| `backend` | `uv run --locked pytest` | 24 通過 |
| `frontend` | `npm test` | 16 通過 |
| `frontend` | `npm run build` | TypeScript 與 Vite 建置通過 |
| `frontend` | `npm run e2e` | A–E 共 5 通過 |
| 專案根目錄 | `./scripts/start.sh --port 8779 --data-dir /tmp/paperread-start-smoke-W31` | Uvicorn 已啟動，首頁和 `/api/health` 回應成功 |
| 專案根目錄 | `uv run --locked --project backend python scripts/make_fixtures.py /tmp/paperread-repro-W31` | 三份重新產生的 PDF 與現有 fixture SHA-256 一致 |

## 逐條對照

| 項目 | 測得結果 | 證據 |
| --- | --- | --- |
| A 資料層與來源 | 分別用滑鼠選 DINO v1、BYOL 的跨行 EMA 段，建立及連入同一張卡。重啟後，同一卡 ID 有兩筆來源。逐筆檢查頁碼、多個矩形、引文、前後文及註記。兩筆「回到原文」均反白到各自選段的首尾。 | [回到原文](acceptance/A-goto-source.png) |
| B 閱讀器與定位 | 雙欄中選第 3 次 `momentum encoder`。150% 縮放、旋轉、重新解析與重開後，標記仍覆蓋該次出現及多行 EMA 兩端。DINO v2 自動定位兩筆，另一筆保留舊來源並顯示兩個候選，確認第 2 個才新增來源。 | [縮放旋轉](acceptance/B-zoom-rotate-90.png) · [換版候選](acceptance/B-relocate-candidates.png) |
| C 查詞與翻譯 | 右欄雙擊單字和拖曳多行段落，分別進入查詞及翻譯。攔截請求及查日誌，內容各為所選字詞或段落。右欄結果與 PDF 原文同時可見。替身輸出保留 `momentum encoder` 並配繁中術語。真實譯文品質待驗。 | [原文與替身譯文](acceptance/C-translate.png) |
| D 遞迴討論與摘要 | EMA → Low-pass Filter → cutoff frequency。三張卡有獨立對話，兩層都可跳回父回答並標出選句。儲存第二份草稿時 v1 仍公開，發布後兩篇論文標記都開 v2。歷史仍可讀 v1 和它的原訊息。 | [回到分支選句](acceptance/D-back-to-origin.png) · [標記開到最新版](acceptance/D-marker-opens-latest.png) |
| E 備份與跨平台 | Omarchy 已下載 ZIP，還原到全新目錄，比對前後 SQLite 資料表與卡片 API。還原服務可開 PDF、開啟 EMA v2 及查看三個來源與註記。後端測試亦驗證還原的所有 PDF 雜湊。Windows 部分待驗。 | [乾淨目錄還原](acceptance/E-restored.png) · [機器紀錄](acceptance/e2e-environment.json) |

## PDF.js 幾何

切換 fixture 字型之後，原工作樹仍重現 B 的右緣檢查失敗。第一行內文的文字層右緣在頁內 322.4 px，畫布墨跡約 312.1 px，PDF 的文字 advance 在當時縮放下約 253.3 px，起點約 59.3 px。PDF.js 在量測 canvas 上用 PDF 的語言選擇 fallback 字型，原文字層則繼承應用的 `zh-Hant`。同步語言後，該行右緣為 312.3 px。其餘行仍可能受 canvas 和 DOM 字型量測差異影響，因此再以實際 DOM 寬度校正到 PDF 提供的文字 advance。PDF 的 user unit 也計入比例。既有來源的引文與偏移仍匹配時，用目前文字層重畫標記，來源 ID 與備份中的已存資料可沿用。

原斷言的單像素列會漏掉部分字形，遇到空白提早停止。改為按兩欄掃描完整行高，獨立取畫布墨跡的右端。保留 3 px 上限，兩欄均須有足夠行數，每行必須偵測到墨跡。此輪所有量測行的最大差距是 1.00 px。另外以一份臨時雙欄 PDF 抽驗未內嵌的 Helvetica 和 Times-Roman。右欄重複句可用滑鼠選中並取得精確偏移，12 行的最大右緣差距為 1.20 px。

## 模型與待驗項目

A–E 使用 `fake-deterministic-v1`，所有 PDF、瀏覽器選取、API 與資料儲存均使用應用的正常入口。替身的繁中術語對照、固定對話和摘要用來驗證流程及請求邊界。Anthropic 路徑的程式預設配置為 `claude-opus-5-5`，可由 `PAPERREAD_MODEL` 覆寫。本機的 Anthropic SDK 2.16.0 未發現認證，沒有送出真實模型請求；目前沒有真實回覆、API 實際回報的模型或譯文品質紀錄。

- Omarchy 可見 Chromium 視窗以 `npm run e2e -- --headed` 做過補測，也以 XWayland 重跑。診斷時有一輪 A–E 全過，移除診斷監聽後仍間歇出現拖曳只選到部分字元，尚未取得可穩定重現的可見視窗通過。Headless 的完整 A–E 是本紀錄的自動驗收基準。
- Windows 實機依 README 啟動，跑完整 A–E。以可見瀏覽器操作匯入、選段翻譯、建卡、發布及乾淨目錄還原，記錄 Windows 版本、瀏覽器與結果。
- 有模型認證後，使用 `--llm anthropic` 重做 C，記下所用模型、請求選段、繁中語句品質及術語保留。再抽驗 D 的真實討論和摘要。
