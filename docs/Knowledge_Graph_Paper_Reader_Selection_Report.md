# Knowledge Graph Paper Reader 技術選型報告

2026 年 12 月 3 日

## 選型結論

**長期採用獨立專案，自建知識卡片、來源定位與摘要版本的資料層，優先評估移植 ThoughtDAG 的 PDF 閱讀與定位程式。** 如果目標是先試用完整閱讀手感，ThoughtDAG 是首選，可從固定版本建立短期原型。正式採用整庫 Fork 的前提是，PDF 標記、卡片與討論能透過明確的介面接合，修改範圍可以集中在 reader 與一個獨立資料服務。

你要保存的核心是「一個知識概念及其經確認的解釋」。以 EMA 為例，DINO 和 BYOL 的選段應各自保留來源位置，並共同連到同一張 EMA 卡片。卡片可延伸出 Low-pass Filter，而任何一篇論文重新打開時，原文標記應直接開到 EMA 的最新已確認摘要，並能繼續原本的討論。這條路徑決定了卡片、來源、對話與摘要版本需要各自有 ID。四個上游都有能借用的環節，所查版本均未提供這整條資料流程。

## 功能與相容性

| 專案、檢查版本 | 授權與維護跡象 | Windows／Linux | PDF 選段定位 | 遞迴 AI 對話 | 摘要持久化與翻譯 |
|---|---|---|---|---|---|
| **ThoughtDAG** · `893dd72` · tag `v0.5.30` | MIT。主分支 12/03 有多位貢獻者的 PR 與修正，版本更新最活躍 | Electron 有 Windows x64 NSIS、Linux x64 AppImage 的打包腳本和 CI。Linux 原始碼已建置。此次查得 `v0.5.30` tag，既有 release 頁可核對到 `v0.5.29`，`v0.5.30` 安裝檔未確認 | 原始 PDF 頁碼＋相對頁面矩形，頁邊按鈕開回討論，節點頁碼可返回 PDF。重排文字檢視主要提供頁碼 | 可選取回答展開分支、線性續問、用多上游上下文與交叉連線 | IndexedDB 保存回答版本與節點摘要。另有論文導讀及多輪凝練副本。閱讀器未見專用即時字典或選段翻譯入口 |
| **Knowledge Canvas** · `e59b61c` | MIT。主分支 11/01 有連續功能提交，當次歷史集中於主要作者。git 遠端未見 tag | Node＋瀏覽器，適合 Win／Linux 本機執行。CI 在 Ubuntu 跑 lint/build，README 明示目前無桌面版 | 頁碼、PDF／OCR 層、引用字串、父節點 ID。返回時查找同一文字節點內第一個完全匹配 | PDF、OCR、AI 回答能建立子節點。繼承來源與有長度上限的祖先上下文 | 畫布及對話存在 localStorage，PDF 在 IndexedDB。未見可發布的摘要物件、即時字典或專用選段翻譯 |
| **Paper Flow Reader** · `766fae8` | Apache-2.0，另需看 PyMuPDF、Qt 等依賴。主分支僅 05/02 一次公開提交，git 遠端未見 tag | Windows 啟動與 PyInstaller 打包腳本，Linux 用 `run.sh`。本次 Linux 已做 Qt 離屏初始化及跨次資料讀取，Windows 安裝未測 | 細粒度頁面幾何，支援句段等解析錨點及點回原文。重解析後 UUID 會改，已重現舊卡片失去定位 | 有論文內多個聊天、錨點提問、AI 解讀樹。聊天會話沒有遞迴父子欄位 | SQLite 保存卡片、對話、按頁翻譯及會話記憶摘要。內建翻譯面向論文分頁流程，選段可透過通用 AI 提問；未見專用選段翻譯或字典流程 |
| **Spider** · `035f4b0` · tag `0.1.14` | MIT。10/07 有多次版本與修正，之後未見主分支提交；有插件發版 workflow 與測試 | 依附 Obsidian 1.8.7+，Obsidian 有 Windows 和 Linux 版本。此次驗證插件建置及測試 | 對話來源有訊息 ID、UTF-16 偏移與引用文字；插件未實作 PDF 來源定位 | 選 AI 回答按 Tab 開子節點，可遞迴，預設帶父節點重點 | 可手動或選擇自動產生一句摘要，寫入節點 JSON，能匯出 Markdown。摘要更新原欄位，未見版本發布或 PDF 翻譯入口 |

維護判斷以實際檢出的預設分支、tag 與建置配置為基礎。提交多寡反映近期開發與升級成本，無法預測未來維護。Windows、Omarchy 原生安裝及真實 AI 翻譯呼叫此次均未執行。

## 逐一檢視原始碼

### ThoughtDAG

React／TypeScript／Vite 前端用 React Flow 呈現畫布，Zustand 保存圖與 UI 狀態，PDF.js 提供渲染和文字層，IndexedDB 保存畫布。Node／Express 與 Vercel AI SDK 負責模型代理，Electron 提供桌面外殼。程式庫同時包含 Harness、session mirror、CLI、MCP 等工作流，因此整庫 Fork 也會繼承其建置面與升級負擔。此版的 Linux x64 與 Windows x64 目標均可在 workflow 核對。 [套件](https://github.com/chenxiachan/thoughtdag/blob/893dd72/package.json) · [桌面打包](https://github.com/chenxiachan/thoughtdag/blob/893dd72/desktop/package.json) · [桌面 CI](https://github.com/chenxiachan/thoughtdag/blob/893dd72/.github/workflows/desktop-build.yml)

- **PDF 到對話**。原始頁面上的 `Range.getClientRects()` 會轉成頁面比例座標，存於相應的問題節點。頁邊按鈕由已存錨點重建，點開後顯示該題與線性續問。畫布上有頁碼入口能回到同頁。選區最多取八個矩形，定位用選區起點所在頁，故跨頁與長多行段落應補測；資料型別沒有 PDF 版本指紋或文字前後綴來做替換後恢復。裁切筆記可另以附件 ID 保存來源。 [MaterialReader](https://github.com/chenxiachan/thoughtdag/blob/893dd72/src/components/MaterialReader.tsx#L280-L352) · [畫布反向跳轉](https://github.com/chenxiachan/thoughtdag/blob/893dd72/src/components/ThoughtNode.tsx#L141-L155) · [資料型別](https://github.com/chenxiachan/thoughtdag/blob/893dd72/src/types.ts#L339-L387)
- **遞迴與摘要**。討論支線是畫布裡的節點。回答版本附帶各自的摘要，PDF Guided Digest 是獨立導讀節點，凝練功能另建一份壓縮副本、以 `condensedFrom` 保存原節點 ID。PDF 標記目前開回討論節點，若要顯示跨論文共用的最新已確認摘要，需增加自己的卡片 ID、錨點關聯與摘要發布入口。 [選段工具](https://github.com/chenxiachan/thoughtdag/blob/893dd72/src/components/SelectionToolbar.tsx) · [圖節點與邊](https://github.com/chenxiachan/thoughtdag/blob/893dd72/src/store/slices/nodes.ts) · [凝練](https://github.com/chenxiachan/thoughtdag/blob/893dd72/src/lib/condense.ts#L198-L249) · [持久化](https://github.com/chenxiachan/thoughtdag/blob/893dd72/src/lib/persistence.ts)

### Knowledge Canvas

React／TypeScript／Vite、React Flow、Zustand、react-pdf／PDF.js。Node 同源代理接模型與 PaddleOCR，另有瀏覽器擴充套件和 ACP 代理。PDF 內容可留在本地，使用外部模型或 OCR 時會送出相應資料。Windows 與 Linux 可用瀏覽器操作，這個提交的官方 CI 只驗證 Ubuntu。 [README](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/README.md) · [CI](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/.github/workflows/ci.yml)

- **PDF 到對話**。`SourceAnchor` 記錄父節點 ID、引用文字、頁碼與頁面/OCR 文字層，聊天分支還可記錄父訊息 ID。跳回來源後，`findTextRange` 用 DOM TreeWalker，取單一文字節點裡的第一個完全匹配。重複短語可能跳到第一個，跨 span 選段可能只能回頁而無法正確反白。遇上雙欄論文和跨行選段，這套定位需要重做。 [SourceAnchor](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/app/src/types/canvas.ts#L14-L37) · [返回定位](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/app/src/hooks/use-selection-tool.ts#L76-L108)
- **遞迴與保存**。分支有 `parentId`，請求組裝會帶選段、有上限的上層歷史與文件文字；移除父節點時可將來源上下文凍結。畫布快照在 localStorage，PDF 原檔在 IndexedDB。上下文函數裡的 `summary` 只是來源節點數與選段狀態，資料型別未見討論結論或卡片摘要。適合作為分支交互及 OCR 參考。 [分支與保存](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/app/src/store/canvas-store.ts#L695-L747) · [模型上下文](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/app/src/lib/context.ts#L94-L203) · [PDF 檔案保存](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/app/src/lib/files.ts#L61-L81)

### Paper Flow Reader

Python／PySide6 桌面應用，PyMuPDF 渲染與解析 PDF，支援配置 MinerU 協助掃描頁解析，SQLite 保存論文、錨點、卡片、翻譯和聊天。讀者介面主要集中在逾一萬行的 `reader_window.py`。已有論文導向 UI，改成跨論文卡片與可遞迴討論會穿過讀者 UI、服務和資料表。 [依賴](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/requirements.txt) · [啟動與打包](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/README.md) · [Reader UI](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/app/ui/reader_window.py)

- **PDF 到卡片**。`AnchorRecord` 保存頁、次序、文字、bbox、多個 shape boxes／points 及版面層級，`ReaderCardRecord` 以 `anchor_id` 連回去。解析器產生 UUID，重解析以整批替換原錨點。這次以同一 PDF 解析兩次，確認相同文字和座標得到不同 ID。重開資料庫仍能讀取卡片和聊天，替換錨點後，卡片依然保存已不存在的 ID。 [資料模型](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/app/models.py#L32-L45) · [重建錨點](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/app/database.py#L525-L551) · [解析入口](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/app/services/library.py#L519-L555)
- **討論、摘要、翻譯**。解讀樹是從論文內容建立的閱讀結構。聊天的 session 以 `paper_id` 歸屬論文，message 以 `session_id` 歸屬會話，與解讀樹分開。Agent 的 rolling summary 用於控制會話記憶，寫入 session metadata。卡片本文可以保存，逐頁翻譯也可存檔。程式沒有把「選一段 AI 回答生出子卡 → 將該討論寫成有版本的跨論文摘要」接起來。 [卡片、聊天與翻譯模型](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/app/models.py#L176-L259) · [分頁翻譯](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/app/services/library.py#L1918-L2002) · [會話記憶](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/app/services/agent.py#L1392-L1423)

### Spider

TypeScript／React／React Flow／Dagre，esbuild 打包，使用 Obsidian 的 vault、Markdown 渲染與 HTTP API。圖與 UI、儲存、AI provider 分在不同模組。想在 Obsidian 中快速試用遞迴討論，它是低成本選項；獨立網頁應用能借用純 domain 模組和互動設計，宿主 API 仍需重接。 [套件與測試](https://github.com/111pointer111/spider/blob/035f4b0/package.json) · [插件相容性](https://github.com/111pointer111/spider/blob/035f4b0/manifest.json) · [Obsidian 下載](https://obsidian.md/download)

- **對話定位**。子節點保存父節點 ID、選取引用、訊息 ID 和 UTF-16 文字區間，提供回到原回答的定位基礎。樹結構適合連續展開；第一版可用同樣做法將父卡摘要與選句帶入子卡討論。PDF 頁面及座標需另外實作。 [分支型別](https://github.com/111pointer111/spider/blob/035f4b0/src/types.ts#L17-L58) · [訊息定位](https://github.com/111pointer111/spider/blob/035f4b0/src/ui/messageSelection.ts) · [上下文組裝](https://github.com/111pointer111/spider/blob/035f4b0/src/ai/openAICompatibleProvider.ts)
- **摘要保存**。可以手動生成，亦可選擇每次 AI 回答後生成一句摘要，回寫 `ChatNode.summary`。vault 以 map 為單位保存 JSON，同一 map 的寫入會序列化。紀錄包含對話和節點摘要，匯出可使用 Markdown。希望保留上次發布的摘要、審核新稿與回溯版本，需增加資料層與 UI。 [摘要寫入](https://github.com/111pointer111/spider/blob/035f4b0/src/state/viewState.ts#L215-L241) · [MapRepository](https://github.com/111pointer111/spider/blob/035f4b0/src/storage/mapRepository.ts#L78-L94) · [匯出](https://github.com/111pointer111/spider/blob/035f4b0/src/export/exporters.ts)

## 授權對選型的影響

- ThoughtDAG、Knowledge Canvas、Spider 的根目錄是 MIT。直接移植程式碼時保留對應的著作權與授權文字，另外核對被移植檔案及相依套件的獨立聲明。Knowledge Canvas 另列圖示來源與商標聲明。 [ThoughtDAG MIT](https://github.com/chenxiachan/thoughtdag/blob/893dd72/LICENSE) · [Knowledge Canvas MIT 與第三方聲明](https://github.com/LaplaceYoung/knowledge-canvas/blob/e59b61c/app/THIRD_PARTY_NOTICES.md) · [Spider MIT](https://github.com/111pointer111/spider/blob/035f4b0/LICENSE)
- Paper Flow Reader 根目錄為 Apache-2.0，移植時保留適用聲明、標示修改並檢查 NOTICE 義務。PyMuPDF 官方明列 AGPL／商業雙授權，Qt for Python 和實際發行的 Qt 模組也要各自查條款。如果將來封閉發行，應把 PyMuPDF 授權路線視為發行設計的一部分，尤其避免依根目錄 Apache 標記推斷整個安裝包的使用條件。這次只核對主授權與關鍵依賴，尚未做依賴清單的逐項發行審核。 [專案授權](https://github.com/zhangtianhong-1998/paper-flow-reader/blob/766fae8/LICENSE) · [PyMuPDF 官方授權](https://pymupdf.readthedocs.io/en/latest/about.html#license-and-copyright) · [Qt for Python 授權](https://doc.qt.io/qtforpython-6/licenses.html)

## Fork 或自行開發

| 路線 | 能直接使用 | 主要工程成本 | 適用情況 |
|---|---|---|---|
| ThoughtDAG 暫時 Fork | PDF 幾何錨點、原文與對話雙向跳轉、圖、分支、桌面殼 | 新增字典與繁中選段翻譯，卡片獨立 ID、摘要版本、跨論文來源關聯，逐步拆開與畫布狀態的耦合 | 想先用 DINO／BYOL 驗證閱讀流程 |
| Knowledge Canvas Fork | 檔案匯入、OCR、分支聊天 | 重做定位與儲存策略，還要新增卡片、翻譯、摘要版本及跨來源關聯 | OCR 或 AI 網頁對話整合優先 |
| Paper Flow Reader Fork | 論文管理、細粒度解析、SQLite、閱讀側欄、頁級翻譯 | 修復重解析錨點、設計遞迴討論與跨論文卡片、處理桌面打包依賴 | 必須沿用 Python 桌面 UI，且文件解析優先 |
| Spider Fork | 對話分支、摘要寫入、Markdown 匯出 | 補 PDF 來源連結、翻譯、版本與跨論文關聯，並決定維持 Obsidian 宿主 | 確定產品要做成 Obsidian 插件 |
| **獨立開發＋移植元件** | 從 ThoughtDAG 借 PDF 選段幾何、頁邊標記和返回交互，從 Spider 借訊息定位與分支設計 | 要搭建 reader 和資料遷移入口，核心資料關聯與工作流程可直接按需求實作 | **目前首選**。以 Windows／Linux 可用的論文閱讀器為產品主體 |

我會以 **React／TypeScript＋PDF.js，FastAPI＋SQLite** 作為第一版。你已有 FastAPI 經驗，兩台電腦都可先用本機瀏覽器。圖譜先用 SQLite 的關聯表和簡單的卡片關聯畫面，跨裝置先確保可備份與復原，再視需要加入同步。在自建 reader 裡，優先採用 ThoughtDAG 的選區幾何與頁邊入口，資料就從建立時寫入自有的 `Anchor` 與 `CardSource`。

| 實體 | 第一版需要存的內容 |
|---|---|
| `PaperVersion` | 論文 ID、PDF 雜湊與原檔位置。相同檔案重開時可直接沿用來源定位 |
| `Anchor` | PDF 版本、逐頁的正規化座標、引用全文及前後文。用 PDF 頁面座標或可明確轉換的比例座標處理縮放與旋轉 |
| `Card`、`CardSource` | 全域卡片 ID，卡片和錨點的多對多關係，每個來源可有一筆論文專屬註記 |
| `Discussion`、`Message` | 一張卡可有多輪討論，子卡保留引發分支的來源訊息及選句；使用父卡摘要與選句作為預設上下文 |
| `CardRevision` | 摘要正文、版本號、來源討論與支撐訊息。「整理」產生草稿，「發布」在交易內建立版本並換最新版本指標 |
| `CardEdge` | 卡片間關係，如延伸、前置、比較。支援把既有卡片接入，避免知識分裂成重複紀錄 |

### MVP 的驗收方式

1. 以一頁雙欄 PDF 選一個單字或段落。字典查詢與 AI 段落翻譯各有一個入口，只處理選段，英文畫面持續可讀。AI 回覆保留專業術語並顯示繁中譯文。
2. 以 DINO 的 EMA 選段建立卡片，在右欄討論。從回答選取 Low-pass Filter 建立子卡，再向下建立一張卡。每張卡的對話分開保存，能跳回來源。
3. 將 EMA 討論整理成摘要草稿，確認發布後，原文標記預設開到已發布摘要。再發布第二版，兩版及原對話仍可讀。BYOL 的 EMA 段落能連到同一張卡，並保存其專屬註記。
4. 重開、縮放、調整旋轉與重解析同一份 PDF，確認可回到原選段。對更換版本的 PDF 用引用與前後文重新定位，遇到多個候選就保留舊來源並交由使用者確認。要以重複短語和多行選段測試。
5. 用 Windows 和 Omarchy 各完成一次匯入、選段、翻譯、建卡、發布與備份還原。若短期 Fork 串接錨點和卡片時，已需同時修改 ThoughtDAG 的核心圖結構、匯入匯出和 Agent 執行層，正式版本採用獨立專案的成本會更可控。

## 本次驗證紀錄

| 專案 | 在 Linux 測試環境完成的檢查 |
|---|---|
| Knowledge Canvas | Node 24 下 `npm ci`、`npm run lint` 與 `npm run build` 通過。選段回查的限制來自原始碼檢查 |
| Paper Flow Reader | Python 3.12 語法編譯、Qt 離屏初始化、測試 PDF 解析及 SQLite 重開通過。以同一測試 PDF 重現重解析後的錨點失聯 |
| Spider | `npm run build` 通過，Vitest 18 個測試檔共 82 項測試通過。未將插件安裝到 Obsidian 桌面宿主 |
| ThoughtDAG | `npm run build`、圖佈局、來源資料與備份測試通過。本機由原始碼啟動 Vite 與 Node 代理。用 Chromium 載入上游提供的 PDF／對話樣本，驗證畫布頁碼切回 PDF、頁邊按鈕、討論顯示，以及瀏覽器重載後的錨點幾何與既存摘要 |

報告中的程式碼連結固定在受檢 commit。桌面發布產物、Windows 和 Omarchy 的原生相容性、真實 AI 模型輸出與 OCR 品質需要後續驗證。

