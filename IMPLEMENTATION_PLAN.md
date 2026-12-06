# Knowledge Graph Paper Reader 實作計畫

依據 [SPEC v0.1](docs/Knowledge_Graph_Paper_Reader_SPEC.md)。本表為交接時狀態，執行者完成每階段後更新狀態與驗收證據。M0–M3 是本次範圍，M4 留待後續。

| 階段與交接狀態 | 現況與實作落點 | 通過條件 |
|---|---|---|
| M0　完成（34 後端測試含 v1 備份升級；基準 Playwright 6 項通過） | 沿用 React/TS、PDF.js、FastAPI、SQLite，以及 frontend/package-lock.json、backend/uv.lock。backend/app/db.py 已有論文版本、錨點、卡片、對話與摘要表。補可重跑的 schema 遷移、閱讀狀態、單字庫與必要關聯欄位；同步檢查 backend/app/backup.py。 | 在暫存目錄用舊 schema 建資料、升級兩次並備份還原。核對原 ID、PDF、來源與摘要。基準跑既有 A–E 和 OAuth 測試，記錄命令與實際環境。涵蓋 AC09、10、14。 |
| M1　完成（多頁專項與 A–C 通過） | 在 frontend/src/App.tsx、styles.css、pdf/Reader.tsx 與 PdfPage.tsx 實作 §3 的三欄比例、拖曳／收合與鍵盤操作、論文搜尋、閱讀清單、逐篇頁碼與閱讀位置恢復。選區附近提供可關閉工具列。擴充 backend/app/main.py、llm.py 與既有 adapters，支援明確保存詞條、標示解釋來源、三種翻譯模式及失敗重試。 | 用合成多頁雙欄 PDF 切頁、縮放、切論文後重啟。驗證同詞第二次出現、跨行選段、窄視窗及無文字層提示。驗證查詢不自動存詞、深度說明與譯文可區分、原文仍可讀。AC01–04、11、12。 |
| M2　完成（A–E 與工作區專項通過） | 擴充 frontend/src/components/CardPanel.tsx、App.tsx 與卡片 API。建立持久分頁與捲動恢復、錨點狀態標示、討論串流／停止／重試、安全 Markdown、數學式與來源連結。核對建卡連來源的交易邊界、上下文預算及來源資料與指令的區隔。摘要可取消草稿、發布、查歷史與回復成新版。 | 兩張卡交替操作，關閉及重開仍保有各自對話；打斷模型請求後可重試。兩篇論文標記都開到最新發布版；取消及回復均保留歷史。確認切換知識分頁時 PDF 位置不變。AC03、05、07–09、11、12。 |
| M3　完成（AC01–14 逐條記錄，Windows 待實機） | 接上搜尋並重用卡片、從回答及摘要選字連到新／既有卡、具類型的有向邊、關聯面板及可點選的全域圖。循環遍歷使用 visited set。沿用 frontend/e2e/acceptance.spec.ts 與 oauth.spec.ts，補 SPEC 未覆蓋斷言、元件與整合測試。 | 建立三層卡、跨分支連結及循環；從圖打開卡片、回到原選句，重啟後重查。涵蓋 AC06、08、09、13。最終逐項核對 AC01–14，重跑後端、前端測試、型別、lint、build 及 Playwright。 |

沿用閱讀器預設 OAuth／gpt-6-luna、Anthropic 與離線 fake。既有 OAuth 驗證見 docs/Codex_OAuth_Verification.md，新功能回歸先用 fake。避免把舊報告當作新版通過的證據。保留工作樹與使用者資料，使用獨立資料與截圖目錄。依 SPEC 第 2、5–8 節檢查外鍵、檔案路徑、loopback、來源限制、外部模型告知及不含秘密的 .env.example。第 3.5 節臨時探索標為建議項，完成必驗流程後再評估並記錄取捨。

交付時更新 README.md、本計畫，新增 IMPLEMENTATION_REPORT.md，逐 AC 附操作／命令、結果、平台與證據。記錄 lint 可用性、可見視窗拖曳穩定性、真實模型與 Windows 實測範圍；未測項目明列。

最終 Omarchy 複驗通過後端 39 項、前端單測 19 項、型別、lint、build，以及 Chromium 無頭與可見視窗各 8 項。交付證據及取捨見 [IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md)。
