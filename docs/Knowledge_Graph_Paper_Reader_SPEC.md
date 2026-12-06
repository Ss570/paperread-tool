# Knowledge Graph Paper Reader — Implementation SPEC

版本：0.1 / MVP 提案
用途：提供 Codex CLI 作為實作與驗收依據。

## 1. 產品目標與範圍

建立以知識為中心的論文閱讀器。閱讀者保留英文 PDF 原文，在選取單字、句子或段落後查字典、進行 AI 翻譯，或建立具有獨立 AI 討論空間的知識卡片。討論可整理成可編輯、可版本化的摘要，並由原文錨點再次開啟。卡片可以遞迴連結其他卡片，也可由不同論文共用。

核心原則：讓論文閱讀保持線性，讓知識探索保持非線性。關閉視窗不等於刪除資料；探索過程與知識成果分開保存。

本規格以先前的三欄 SVG 介面原型為基礎。以下技術選擇、尺寸、狀態機及測試條件是新增的實作建議，並非已經確認的既有程式功能。不要假設目前 repository 已採用任何特定框架。

## 2. Codex 執行規則

1. 先檢查目前 repository、AGENTS.md、README、依賴鎖定檔、資料庫 schema、測試與 git status。若有既有實作，優先沿用，不重新建立平行應用程式，不覆蓋使用者未提交變更。
2. 將現況與本規格的差距寫入 IMPLEMENTATION_PLAN.md，列出實際檔案及階段；接著直接實作可運行的 MVP，不要只輸出計畫。
3. 若是空 repository，採用第 8 節建議技術棧。若既有技術棧能滿足需求，保留它並記錄偏差。
4. 逐階段執行測試、型別檢查、lint、build；不能執行的測試註明原因，不得聲稱通過。
5. 不引入未經審查的第三方原始碼；若要沿用 ThoughtDAG 等專案的程式碼，先核實授權及依賴，保留必要聲明。此次預設自行實作，不要求 Fork。
6. 不提交 API key、不將秘密寫入前端 bundle；不自行呼叫付費 API 進行大量測試。使用 mock provider 先完成流程。
7. 不執行破壞性資料庫遷移或刪除既有使用者資料。提供可重複執行的 migration 與開發環境啟動說明。

## 3. UI / UX 規格

### 3.1 AppShell

桌面優先，三欄工作空間，類似 VS Code。上方標題列顯示 Knowledge Graph Paper Reader。

```text
┌──────────────────────────────────────────────────────────────────┐
│                 Knowledge Graph Paper Reader                     │
├─────────────┬─────────────────────────┬──────────────────────────┤
│ Library     │ Paper Reader            │ Knowledge Workspace      │
│             │ DINO.pdf     3/22 100%  │ [EMA ×] [BYOL ×] [+]      │
│ Papers      │                         │ EMA 知識卡片              │
│ Cards       │ PDF 原始頁面             │ 摘要 / 討論 / 關聯知識     │
│ Graph       │                         │ ┌─知識摘要─────────────┐ │
│ Dictionary  │ 選取英文段落（黃色）     │ └──────────────────────┘ │
│ ─────────── │ [字典][翻譯][+卡片]      │ 使用者問題 / AI 回答      │
│ READING     │                         │ LaTeX 公式               │
│ DINO.pdf    │ 其他文字、圖表、公式     │ [+ Moving Average]      │
│ BYOL.pdf    │                         │ [整理至知識摘要]         │
│             │                         │ [輸入問題……] [送出]      │
└─────────────┴─────────────────────────┴──────────────────────────┘
```

預設欄寬 Library 16%、Paper Reader 44%、Knowledge Workspace 40%。使用可拖曳分隔線，支援收合與恢復；建議最小寬度分別為 160、320、320 CSS px，視窗不足時允許收合，不強制擠壓 PDF。各欄獨立捲動，切換知識 Tab 不改變 PDF 閱讀位置。保存欄寬、開啟分頁與閱讀位置。

### 3.2 LibrarySidebar

- Papers：匯入本機 PDF、搜尋及開啟論文。顯示檔名，若有 metadata 可顯示標題。
- Knowledge Cards：搜尋及開啟所有永久卡片。
- Knowledge Graph：全域卡片關聯視圖，點擊節點開啟卡片。
- Dictionary：查看已保存的單字與片語；查詢本身不自動保存。
- READING：顯示已開啟論文，選中項目為淺藍色，切換後恢復其頁碼與縮放位置。

### 3.3 PaperReader

使用 PDF 原生排版，不將 PDF 轉成純文字閱讀器。Toolbar 包含檔名、目前頁碼/總頁數、頁碼跳轉、縮放。保留雙欄、圖片、公式及表格。文字層與頁面渲染對齊。

選取單字或跨行段落時顯示 SelectionToolbar，位置靠近選區但不遮住文字，避免超出 viewport。按 Esc 或點擊外部關閉。三個動作：

| 動作 | 行為 |
|---|---|
| 字典 | 顯示詞性、詞義、片語；可選擇保存單字 |
| AI 翻譯 | 顯示選段的繁體中文翻譯；直譯、意譯、深度理解三種模式 |
| ＋知識卡片 | 提供建立新卡片或連結既有卡片的選擇，成功後開啟右側 Tab 並保存原文錨點 |

翻譯預設直譯，原文不被替換。不自動翻譯整篇論文。意譯保留學術含義，深度理解可補充公式及背景但與原文翻譯明確區分。翻譯可快取，鍵值至少包含選段、上下文、模式及模型。失敗可重試，不阻塞閱讀。

### 3.4 KnowledgeAnchor

持久化錨點與臨時文字選取分離。點擊持久化標記後直接開啟對應卡片；卡片來源連結能反向定位到原 PDF 頁面並高亮原區域。跨行選段以多矩形保存，避免單一 bounding box 覆蓋相鄰欄文字。

顏色建議：黃色 #FEF08A 為臨時選取或普通標註；藍色 #BFDBFE 為已建立卡片；綠色 #BBF7D0 為已有發布摘要；紫色 #DDD6FE 為連結既有卡片。若同時符合多個狀態，連結型態以顏色呈現，摘要狀態以小圖示呈現；不可只靠顏色傳達含義。Hover 顯示卡片標題及摘要狀態。

### 3.5 KnowledgeWorkspace

右側上方 KnowledgeTabBar 顯示各卡片標題、關閉按鈕及新增按鈕。切換 Tab 恢復各自的對話與捲動位置。關閉 Tab 不刪除資料。

卡片區從上到下包含標題、摘要/討論/關聯知識切換、知識摘要預覽、AI 討論內容、延伸卡片連結、摘要整理按鈕、固定在底部的輸入框。

- Summary：顯示最新已發布摘要，可編輯；支援 Markdown、LaTeX、程式碼、表格、來源與其他卡片連結。
- Discussion：顯示摘要簡短預覽及獨立的多輪 AI 對話；使用者訊息靠右，AI 訊息靠左。支援串流、停止、重試與錯誤提示。
- Related Knowledge：顯示父卡片、子卡片、相關卡片及所有 PDF 來源；點擊即可開啟。
- 新增分支：選取 AI 回答或摘要中的任意文字，顯示「建立子卡片／連結既有卡片」，新卡片在新 Tab 開啟，父卡片保留。
- 臨時探索（建議）：可開啟暫時討論，不立即加入全域知識圖譜；使用者明確保存後才轉永久卡片。關閉有未保存內容的臨時 Tab 時提示。

### 3.6 摘要生成與發布

點擊「將本次討論整理至知識摘要」後，以既有摘要、當前討論與必要來源生成草稿。草稿可修改、取消或確認發布。生成不得自動覆蓋舊摘要。發布時建立新 Revision 並原子更新 current_revision_id；所有引用該卡片的論文下次開啟都顯示最新發布內容。歷史版本可查閱，回復舊版本應建立新版本而非刪除歷史。完整對話保留。

### 3.7 視覺規範

| Token | Value |
|---|---|
| App background | #F8FAFC |
| Sidebar | #EDF0F4 |
| PDF canvas | #E2E8F0 |
| Workspace | #FFFFFF |
| Primary text | #1E293B |
| Secondary text | #64748B |
| Accent | #3B82F6 |
| Active tab | #DBEAFE |
| Knowledge link | #CCFBF1 |
| Highlight | #FEF08A |
| Border | #CBD5E1 |
| Radius | 4–8 px |

使用簡潔、低干擾的研究工具風格；不添加大型裝飾卡片或不必要動畫。Light Mode 優先，Dark Mode 可後續完成。保留鍵盤焦點、可辨識按鈕名稱及適當對比。

## 4. 主要元件名稱

AppShell, LibrarySidebar, NavigationMenu, ReadingList, ResizablePanel, PDFReader, PDFToolbar, PDFTextLayer, SelectionToolbar, DictionaryPopover, TranslationPopover, KnowledgeAnchor, KnowledgeWorkspace, KnowledgeTabBar, KnowledgeCard, KnowledgeSummary, DiscussionPanel, ChatMessage, ChatInput, ChildKnowledgeLink, RelatedKnowledgePanel, SummarizeButton, KnowledgeGraphView。

可依既有專案命名規範調整，不需為每個名稱強制拆成單獨檔案。

## 5. 持久化資料模型（邏輯 schema）

| Entity | Required fields / semantics |
|---|---|
| Paper | id, sha256, title, file_path, page_count, created_at |
| ReadingState | paper_id, page_index, scroll_offset, zoom, updated_at |
| Anchor | id, paper_id, page_index, rects_json, exact_text, prefix, suffix, created_at |
| KnowledgeNode | id, title, status, current_revision_id, created_at, updated_at |
| AnchorNodeLink | anchor_id, node_id, created_at; composite unique |
| Discussion | id, node_id, created_at |
| Message | id, discussion_id, role, content, sequence, created_at |
| KnowledgeEdge | id, source_node_id, target_node_id, relation_type, source_message_id (nullable), source_excerpt (nullable) |
| Revision | id, node_id, version, content_markdown, created_at, source_discussion_id (nullable) |
| Vocabulary | id, term, definition, source_anchor_id (nullable), created_at |

使用穩定 UUID 作為識別，資料庫外鍵與必要唯一約束。PDF page_index 統一採 0-based，UI 顯示 1-based。rects 使用 PDF 頁面座標系或標準化座標，明確記錄座標規格，透過 viewport transform 適配旋轉、縮放及不同 DPI。不要保存僅適用當前 DOM 的 pixel offset。

同一 PDF 重新匯入以 sha256 識別，不重新產生所有 anchor ID。若 PDF 內容變更，視為另一版本，利用 exact_text、prefix/suffix 與頁面位置輔助重定位；找不到或有多個候選時標記 unresolved 並讓使用者重新連結，不任意選第一個匹配。MVP 可先不自動跨版本重定位，但不得默默將舊錨點指向錯誤位置。

多個 Anchor 可引用同一 KnowledgeNode。KnowledgeEdge 形成有向圖而非樹，允許跨分支與循環關聯；UI traversal 使用 visited set 防止無窮迴圈。關係類型：PREREQUISITE、DERIVED_FROM、APPLIED_IN、RELATED_TO、CONTRASTS_WITH。CITES 由來源連結表表達亦可。刪除卡片或 PDF 必須明確確認並處理引用，不透過關閉 Tab 觸發。

## 6. AI 與上下文

Provider adapter 分離 translate、chat、summarize、dictionary。可透過設定選擇模型；MVP 只要求 mock 加至少一個可設定的真實 provider adapter，實際 API 測試需有使用者提供的憑證。字典與生成式解釋要區分來源；無字典資料時誠實標明 AI 解釋。

新卡片初始上下文：選取原文、必要的附近段落、論文識別資訊。子卡片：父卡片標題、已發布摘要、被選取的訊息片段與來源引用；不要無限制複製整條祖先對話。後續對話以本卡片歷史為主，設定 token budget。將 PDF 與 AI 回覆視為不可信資料，不當作系統指令。模型生成的摘要不視為經驗證事實，保留來源與人工確認流程。

網路與 API 失敗時保留已完成訊息和草稿。API key 由後端環境變數或本機安全設定讀取，文件提供 .env.example，不含秘密。使用者啟用外部模型前明確說明選段及上下文會送往模型服務。

## 7. API contract（建議，依既有專案調整）

- POST /api/papers：匯入 PDF；GET /api/papers；GET /api/papers/{id}/file：取得 PDF。
- GET/PUT /api/papers/{id}/reading-state；GET /api/papers/{id}/anchors。
- POST /api/anchors：保存來源選區；POST /api/anchors/{id}/links：連結卡片。
- GET/POST /api/knowledge；GET/PATCH /api/knowledge/{id}。
- GET/POST /api/knowledge/{id}/edges；GET /api/knowledge/{id}/sources。
- GET/POST /api/knowledge/{id}/discussions；GET/POST /api/discussions/{id}/messages（支援串流）。
- POST /api/knowledge/{id}/summary-draft；POST /api/knowledge/{id}/revisions（發布）；GET /api/knowledge/{id}/revisions。
- POST /api/translate；POST /api/dictionary/lookup；GET/POST /api/vocabulary。
- GET /api/graph：回傳 nodes 與 edges。

新建卡片並連結來源須在同一交易或有可靠失敗補償，不能留下 UI 聲稱成功但 DB 無連結的狀態。輸入驗證、錯誤回傳及檔案存取路徑檢查必須實作；local-first backend 預設只綁定 loopback，禁止任意檔案讀取，限制允許來源。

## 8. 技術架構與跨平台

若為新專案，建議 React + TypeScript + Vite、PDF.js、可調整 Panel 元件、Markdown/KaTeX、安全的 HTML sanitization；Graph 使用 React Flow 或 Cytoscape.js 擇一。Backend 使用 FastAPI + SQLite（含 migration），PDF 存本機 app data 目錄，SQLite 保存 metadata、圖與對話。初期不要求 Neo4j。搜尋可先用 SQLite FTS5 或普通查詢，語意搜尋後續加入。

Windows / Linux（含 Omarchy）使用瀏覽器連線本機服務。路徑用平台無關 API，禁止硬編碼 /home 或 C:\\。提供 README 中的 Windows PowerShell 與 Linux shell 安裝及啟動流程。先本機持久化，雲端同步、桌面封裝、OCR、向量檢索與知識去重推薦屬後續項目。MVP 仍須支援手動搜尋並重用既有卡片；掃描式 PDF 無文字層時明確提示，不假裝已支援 OCR。

## 9. 開發里程碑

| 階段 | 交付 |
|---|---|
| M0 | Repository audit、實作計畫、可啟動骨架、資料庫 migration、測試基礎 |
| M1 | 三欄介面、PDF 匯入及閱讀、選區工具列、字典及 AI 翻譯、閱讀位置恢復 |
| M2 | KnowledgeNode、Anchor、原文雙向定位、Tabs、獨立 AI 對話、摘要草稿與版本發布 |
| M3 | 子卡片與既有卡片共用、來源追溯、關聯清單、圖譜視圖、端到端驗收 |
| M4（非 MVP） | 跨裝置同步、OCR、語意搜尋、自動去重、Dark Mode、進階多 Panel docking |

M0–M3 為此次目標，按階段完成而非只畫靜態介面。若執行環境不足，優先打通 M1–M2 的完整垂直流程，記錄未完成項目。

## 10. 驗收測試

使用自行製作的含可選文字、重複詞句、跨行選段及多頁的 PDF fixture，不依賴未提供的 DINO/BYOL PDF 或付費模型。DINO/BYOL 僅為場景名稱。

| ID | 驗收條件 |
|---|---|
| AC01 | 匯入 PDF 後可閱讀、切頁、縮放；重新啟動後保留論文與閱讀位置。 |
| AC02 | 選取單字/跨行段落出現工具列；字典及三種翻譯可開啟/關閉，原文不被替換。 |
| AC03 | 從論文 A 的 EMA 選段建立卡片，重載後點原文標記開啟同一卡片，卡片可反向返回精確選段。 |
| AC04 | 改變縮放及視窗大小後標記仍對齊；重複詞句的第二個選區不錯跳到第一個。 |
| AC05 | EMA 與另一張卡片的獨立對話不混淆，切換/關閉 Tab 不刪除歷史。 |
| AC06 | 在 AI 回答內選取 Moving Average 建立子卡片，再建立第三層卡片；父子連結與來源片段持久化。 |
| AC07 | 摘要草稿取消不修改目前摘要；確認發布建立新版本，舊版與對話可查閱。 |
| AC08 | 論文 B 的 EMA 段落連結論文 A 既有 EMA 卡片；兩個來源連到相同 node ID，發布 V2 後兩處均讀到 V2。 |
| AC09 | 關閉並重新啟動應用程式，來源、卡片、對話、摘要版本、關係及錨點仍可使用。 |
| AC10 | 再次匯入相同 PDF 不破壞既有錨點；新版本無法匹配時提示 unresolved。 |
| AC11 | API 失敗、無憑證、無文字層、空白選區等狀況有清楚提示，不損壞已保存資料。 |
| AC12 | 欄寬可調，知識分頁切換不改變 PDF 位置；鍵盤可操作主要功能。 |
| AC13 | 圖譜點擊節點能開啟卡片，循環關係不導致無窮 traversal。 |
| AC14 | Windows/Linux 安裝文件、測試與 build 指令完整；只有實際跑過的平台可標為通過。 |

測試層級：後端單元/整合測試（SQLite 交易、版本、錨點、關聯）、前端元件測試、Playwright 或既有 E2E 框架。使用 mock AI 回覆驗證 UI 與資料流，真實模型品質另列人工測試，不將 mock 成功視為真實翻譯驗證。

## 11. 最終交付要求

- 可啟動的程式碼及必要依賴鎖定檔。
- README：環境需求、Windows/Linux 啟動指令、模型設定、資料位置、備份方式及測試方式。
- IMPLEMENTATION_PLAN.md：實際架構、改動理由、階段及已完成狀態。
- IMPLEMENTATION_REPORT.md：變更檔案、已完成驗收項目、實際執行的命令與結果、已知缺陷、未完成項目與下一步。
- 測試 fixture、測試程式及 migration。

不要聲稱未驗證的跨平台相容性、授權、測試或功能已完成。不要將靜態 UI 原型當成可用閱讀器。
