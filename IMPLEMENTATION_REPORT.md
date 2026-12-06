# Knowledge Graph Paper Reader 實作與驗收紀錄

2026-12-04（Asia/Taipei）。測試在 Omarchy 4.5.0 x86_64、Linux 7.2.15-4-omarchy、Chromium 158.0.8127.107、Node v26.14.0、Python 3.12.16 與 uv 0.13.12 執行。[規格](docs/Knowledge_Graph_Paper_Reader_SPEC.md) · [階段計畫](IMPLEMENTATION_PLAN.md)

## 實作

| 階段 | 改動與主要檔案 |
| --- | --- |
| M0 | `backend/app/db.py` 增加交易式 v1 → v2。保留原表、ID 及外鍵，新增逐版本閱讀狀態、詞庫、翻譯快取、卡片狀態及摘要來源等欄位。以觸發器驗證發布指標屬於同卡。 `backup.py` 先驗雜湊、資料表、引用及路徑，再於暫存目錄升級和還原。 `cli.py` 提供 `paperread migrate`。 |
| M1 | `App.tsx`、`Splitter.tsx`、`Reader.tsx` 與 `PdfPage.tsx` 支援書庫搜尋、閱讀清單、可調三欄、頁碼及閱讀狀態。PDF 本體仍由 PDF.js 渲染，錨點採未旋轉頁面正規化矩形。 `LookupPanel.tsx` 提供查詞、主動存詞、翻譯三模式、深度說明區和錯誤重試。 |
| M2 | `CardPanel.tsx`、`RichText.tsx` 與討論 API 接上持久分頁、安全 Markdown/KaTeX、串流、取消及重試。已完成問答在 SQLite 交易中一併保存。摘要會使用近端對話、已發布摘要與相關來源，可取消草稿及回復為新版。 |
| M3 | `KnowledgeGraph.tsx` 採 React Flow 顯示有向圖，visited set 避免在循環邊重複遍歷。回答、發布摘要與既有卡可建立有類型的關係，來源可回到原文或選句。換版未定位可重新選段連結。 |

沿用 React、TypeScript、Vite、FastAPI 及 SQLite。PDF 內容按版本雜湊儲存。閱讀狀態以 PDF 版本為鍵並寫入 SQLite，欄寬、開啟分頁及分頁捲動量依瀏覽器保存。後端延用 `/api/cards` 與 `/api/versions` 系列 API，新增能力接在既有路徑。開發用 Codex 設定、閱讀器的 OAuth 目錄及現有本機使用者資料保持原狀，升級測試使用暫存備份。

## AC01–14

下表的「通過」指這台 Omarchy 的自動驗證。A–E 為既有 Playwright 場景，另有閱讀、工作區及 OAuth 專項。模型品質與其他平台依實際驗證分開記錄。

| 項目 | 結果與驗證 |
| --- | --- |
| AC01 | 通過。多頁雙欄 fixture 匯入後跳頁、放大、切換論文及重啟服務，回到原論文第 2 頁、130%。以頁面相對於閱讀區的實際位置核對恢復結果。 |
| AC02 | 通過。真實滑鼠雙擊與跨行拖曳觸發工具列。查詞後詞庫仍空白，主動保存才出現詞條。逐一驗直譯、意譯、深度理解；補充與譯文分區，英文 PDF 留在中欄。Escape 可關閉工具列。 |
| AC03 | 通過。A 從兩份論文的 EMA 選段操作，重啟後返回同一張卡的精確範圍。D 從原文標記開啟已發布摘要。 |
| AC04 | 通過。B 驗證縮放、旋轉、重開與重解析。閱讀專項在第二頁選第二次出現的短語，變更視窗尺寸後，標記仍涵蓋第二次，首處沒有被標記。B 的雙欄文字層／畫布右緣最大差距為 1.00 CSS px。 |
| AC05 | 通過。工作區在 EMA 與 Optimization 往返切換，關閉後重開卡片仍可讀各自的對話。 |
| AC06 | 通過。D 建出兩層回答分支並逐層返回選句。工作區從 EMA 回答選 Moving Average 往下建立第三層，核對來源文字、卡片 ID 與父卡。亦驗證從摘要選句連結既有卡片。 |
| AC07 | 通過。取消編輯中的草稿維持已發布摘要。發布 v2 後回復 v1 成為 v3，保留三版及支撐訊息。D 另驗證可從版本紀錄開啟原討論。 |
| AC08 | 通過。A 的兩個來源共用 EMA 卡片 ID，各有註記。D 發布 v2 後，兩篇論文的標記均開啟同一張卡的 v2。 |
| AC09 | 通過。A 重啟保留錨點。E 從 ZIP 還原到乾淨目錄，比對資料表並開啟 PDF、卡片和註記。工作區重啟後圖譜仍保留雙向關係與摘要。另驗 v1 備份升級兩次，原 PDF 位元組、ID 與原欄位相同。 |
| AC10 | 通過。後端測試確認同檔案雜湊沿用版本與錨點。B 驗證多解保留原來源。整合測試驗找不到時回傳 unresolved 狀態，並驗證手動重選段完成連結。 |
| AC11 | 通過。閱讀專項驗無文字層、模型失敗提示與重試。後端驗空白輸入、未登入、模型不可用、不接受默默降級，以及串流錯誤或斷線時不寫入不完整問答。 |
| AC12 | 通過。工作區驗切換分頁不改變 PDF 捲動。閱讀專項驗鍵盤可調欄寬，窄視窗維持讀取空間。另提供鍵盤可操作的頁碼、縮放和選段關閉入口。 |
| AC13 | 通過。工作區建立兩個方向的邊，重啟後從圖點選 EMA。前端單測驗證含循環、多重邊與孤立節點時，每個節點只造訪一次。 |
| AC14 | 文件完成。Omarchy／Linux 依本紀錄通過。Windows PowerShell 安裝、啟動及測試指令已記錄，Windows 實機待驗。 |

## 命令與證據

| 命令 | 結果 |
| --- | --- |
| `uv run --locked --project backend pytest -q` | 39 通過 |
| `npm --prefix frontend test` | 19 通過 |
| `npm --prefix frontend run typecheck`、`npm --prefix frontend run lint` | 通過 |
| `uvx ruff check --select E9,F63,F7,F82 backend/app backend/tests` | 通過 |
| `npm --prefix frontend run build` | 通過。Rolldown 對 React Compiler runtime 的 `use no memo` 指示有依賴端警告。 |
| `npm --prefix frontend audit --omit=dev` | npm 當次回報 0 已知漏洞 |
| 在 `frontend` 執行 `E2E_SHOTS=/tmp/paperread-spec-final-headless npm run e2e -- --output=/tmp/paperread-spec-final-headless-results` | 8 通過（22.3 秒） |
| 在 `frontend` 執行 `E2E_PORT=8790 E2E_SHOTS=/tmp/paperread-spec-final-headed npm run e2e -- --headed --output=/tmp/paperread-spec-final-headed-results` | 8 通過（22.8 秒） |
| `uv run --locked --project backend paperread migrate --data-dir <暫存目錄>`（兩次） | 兩次均回報 schema v2。以 CLI 啟動同目錄，首頁及 health 回傳 200。另用獨立暫存目錄執行 `./scripts/start.sh --llm fake --port 8777 --data-dir <暫存目錄>`，首頁及 health 同樣回傳 200。 |

[AC02 深度翻譯截圖](docs/spec-acceptance/AC02-deep-translation.png) · [AC13 循環圖譜截圖](docs/spec-acceptance/AC13-graph.png) · [執行環境](docs/spec-acceptance/e2e-environment.json)

## 待驗與取捨

- 調整圖譜關係的標籤位置後，可見 Chromium 再次通過 8 項。舊版本曾有間歇拖曳問題，長時間穩定性仍待觀察。首次同時啟動兩輪 Playwright 時共用預設 trace 目錄，E 的 artifact 清理互相碰撞，改用獨立 `--output` 目錄後，兩輪均通過。

- Windows 實機待驗。OAuth 介面回歸使用本機 API 替身。此次未以真實模型重跑三種翻譯或串流，上一輪只用合成短文驗證的 Luna 帳號及結果見 [OAuth 驗證](docs/Codex_OAuth_Verification.md)。
- v1 沒有「初次建卡／連入既有卡」欄位。舊來源以一般卡片標記呈現，原引用與註記不變。新連結有明確標色及發布提示。
- 保留永久卡片流程。臨時探索、OCR 與 M4 項目留待後續。排版後的選句可回查 Markdown 偏移；若數學式排版或連結標籤難以直接選出原始字元，可切到 Markdown 原文選取。
- 停止會中止閱讀器的串流並捨棄未完成問答。Anthropic 若正等待網路上的下一個事件，底層串流需等到事件或請求逾時才能結束。
