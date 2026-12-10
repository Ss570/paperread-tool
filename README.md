# Knowledge Graph Paper Reader

PaperReadTool 是本機三欄論文閱讀器。可從 PDF 選段查詞、翻譯或建立知識卡片。同一張卡可連到多篇論文，各來源有自己的定位與註記。可從 AI 回答或已發布摘要建立子卡、連結既有卡片，並在知識圖譜探索關係。

## 啟動

需要 Node.js 22.13+、24 或 26+、npm、uv，以及 Python 3.11 以上（uv 可管理 Python）。首次安裝會下載相依套件。從專案根目錄執行下面對應的命令，再開啟 http://127.0.0.1:8000。

| 平台                 | 命令                                                             |
| ------------------ | -------------------------------------------------------------- |
| Omarchy / Linux    | `./scripts/start.sh`                                           |
| Windows PowerShell | `powershell -ExecutionPolicy Bypass -File .\scripts\start.ps1` |

預設資料目錄是專案根目錄的 `data/`，內含 PDF 和 SQLite。兩個腳本都接受 `--data-dir` 和 `--port`。環境變數 `PAPERREAD_DATA` 可設定預設資料目錄。依賴更新後，在 `frontend` 執行 `npm ci` 以同步鎖檔。

### 模型與登入

| 選項                | 用途                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 預設 `--llm codex`  | 透過本機 Codex app-server 和 ChatGPT OAuth，使用 `gpt-6-luna` 查詞、翻譯、討論和整理摘要。需要可在 PATH 執行的 Codex CLI（已驗證 0.173.0）、網路及有該模型權限的 ChatGPT 帳號。 |
| `--llm fake`      | 離線測試使用 `fake-deterministic-v1`。查詞靠固定詞庫，翻譯做術語對照，討論和摘要使用固定規則。畫面標示「替身」。                                                            |
| `--llm anthropic` | 原有 Anthropic API。可透過 Anthropic SDK 支援的認證方式登入，例如設定 `ANTHROPIC_API_KEY`。使用 `PAPERREAD_MODEL` 指定 Anthropic 模型。                     |

環境變數可參考 [.env.example](.env.example)，再匯出到啟動 shell。把選項加到啟動命令後面，例如 `./scripts/start.sh --llm fake`，也可用 `PAPERREAD_LLM` 設定預設 provider。Luna 會檢查 app-server 選用的模型。未登入、模型被拒絕、重新路由或呼叫失敗時，閱讀器會顯示錯誤，由你決定重試、重新登入或明確切換 provider。

1. 以預設模式啟動，開啟 http://127.0.0.1:8000。
2. 點頂欄 **ChatGPT 登入與狀態 → 使用 ChatGPT 登入 → 開啟 OpenAI 授權頁**。在同一台電腦的瀏覽器完成 OpenAI 登入和授權。
3. 回到閱讀器等待「已登入」，也可按 **更新狀態**。要更新帳號認證可按 **重新登入**。模型目錄是否列出 Luna 是提示，實際推論結果才能確認此帳號是否有權限。

OAuth 回呼由 Codex 在本機處理。若頁面無法發起 OAuth，可先停止閱讀器中的待處理登入（關閉服務），再在新終端對閱讀器專用目錄執行官方登入。例如使用預設資料目錄時：

```sh
mkdir -p data/codex-oauth
CODEX_HOME="$PWD/data/codex-oauth" codex login
```

```powershell
New-Item -ItemType Directory -Force .\data\codex-oauth | Out-Null
$PreviousCodexHome = $env:CODEX_HOME
try {
    $env:CODEX_HOME = (Resolve-Path .\data\codex-oauth).Path
    codex login
} finally {
    $env:CODEX_HOME = $PreviousCodexHome
}
```

若設定了 `--data-dir` 或 `PAPERREAD_DATA`，將上述路徑改為實際資料目錄下的 `codex-oauth`。瀏覽器回呼不可用時也可依 [Codex 認證指南](https://learn.chatgpt.com/docs/auth) 從該目錄執行 `codex login --device-auth`。登入後重啟閱讀器或更新狀態。

閱讀器的 Codex 目錄和開發用 Codex 分開，登入資料由 Codex 自己管理。應用不讀取或記錄 OAuth token，備份 ZIP 也不含 Codex 目錄。查詞、翻譯及摘要各用獨立的暫存對話。討論串重用自己的 Codex session，每個 session 使用隔離的臨時目錄，關閉執行環境、網頁搜尋、shell、插件和 MCP。服務重啟或 session 被回收時，閱讀器的 Thread ID 保持相同，並用 SQLite 中最近已完成的問答建立新的 Codex session，重送的歷史文字上限為 18,000 UTF-8 位元組。

### 閱讀與知識工作區

- 從 PDF 選段、討論回答或已發布摘要建立新卡時，請輸入卡片名稱。所選文字會保留作為來源引文。
- 從討論回答建立的子卡會出現在該則回答下方。總結後，仍可從「總結」、對應的摘要或封存問答開啟子卡。子卡的「回到分支來源」會定位原來的選句。
- 開啟既有知識卡片後，在標題旁按「重新命名」，輸入新名稱並儲存。
- 匯入後，`pdf-inspector` 會在本機背景建立逐頁 Markdown 文字副本。按閱讀區的「搜尋本篇」可搜尋章節標題或段落、跳到原 PDF 頁面，或下載 JSON。較早匯入的論文可在搜尋面板建置副本。需要 OCR 的頁面會提示，文字副本不會自動送給 Agent。

- 每份 PDF 匯入為獨立論文。再次匯入完全相同的 PDF 會開啟原有項目。匯入或切換論文時，卡片清單、右側分頁與圖譜會跟著切換。在論文內以「＋」建立的無選段卡片也屬於該篇。
- 在書庫按論文旁的「刪除」並確認，會移除匯入的 PDF 及只屬於該論文的卡片、討論和摘要。跨論文共用的卡片會保留，其指向已刪 PDF 的來源連結會移除。單字庫仍會保留詞條。
- 「連入既有卡」可明確讓兩篇論文共用一張卡片，其討論和摘要也會共用。圖譜顯示目前工作區內卡片之間的連線。沒有論文來源或歸屬的舊卡仍可從左側「開啟未歸屬卡片」找到。
- 書庫可搜尋論文或卡片，逐篇保存頁碼、頁內位置、縮放與旋轉。分隔線可拖曳；聚焦後用左右方向鍵調整，Home/End 到最窄或最寬。小視窗可從頂欄的 KG 圖標及工作區按鈕開啟收合面板。
- PDF 選段工具列可用 Esc 關閉。查詞後按「儲存詞條」才會加入單字庫。翻譯可選直譯、意譯或深度理解；深度理解會分開顯示譯文與補充。掃描或無文字層的 PDF 可開啟原頁面，OCR 留待後續。
- 左側卡片清單、PDF 標記或圖譜節點皆可開啟知識分頁。關閉分頁會保留卡片與已儲存的對話。「討論」顯示目前的 Thread ID，回覆可停止後重送。離線 `fake` 的固定回覆無法驗證對話記憶。
- 在「總結」按「總結並開始新討論」。閱讀器整理該串所有已完成的問答，保存詳細總結與完整原始問答，並在「摘要」發布新版本。成功後「討論」會切換到空白的新 Thread ID。可從「總結」查看原始問答與當時發布的摘要。若模型失敗或討論同時更新，原討論保留，可重新載入後重試。
- 討論回答與摘要支援 Markdown、程式碼、表格和 LaTeX。行內公式可用 `$x^2$` 或 `\(x^2\)`，獨立公式可用 `$$...$$` 或 `\[...\]`。可按「檢視回答原文」讀取 LaTeX 原始文字。
- 在「關聯知識」管理具方向的關係及 PDF 來源。Markdown 內可用 `[卡片](#card-卡片UUID)` 和 `[原文](#source-來源UUID)`。
- 開啟卡片後按標題旁的「刪除卡片」，確認後移除該卡的討論、摘要版本、卡片來源連結和圖譜關聯。原始 PDF、其他卡片、單字庫及獨立的模型診斷紀錄會保留。「×」只關閉分頁。
- 卡片「版本」是摘要發布紀錄。從該處回復舊摘要會建立新的發布版本。

### PDF 閱讀操作

- 點頂欄左上角的 KG 圖標可收合或展開書庫（收合時圖標右下角有小箭頭），頂欄的「收合知識工作區／展開知識工作區」控制右欄。可用滑鼠點擊，或以 Tab 聚焦後按 Enter／Space。兩欄都收合時，PDF 使用整個閱讀區。桌面狀態會隨欄寬保存，窄視窗則從頂欄開關覆蓋面板。
- 在 PDF 閱讀區按住 Ctrl＋滾輪來放大或縮小，與工具列共用 50–300% 範圍。頁面內以游標下的 PDF 位置為中心，留白處以最近的可見頁面為基準。一般滾輪、閱讀區捲軸和鍵盤方向鍵仍可捲頁。
- 預設使用「手形」工具。左鍵按住會顯示抓手，向上下、左右或斜向拖移 PDF。放開左鍵或按 Esc 結束拖移。要拖選、複製、查詞或建卡，請先點工具列的「選字」。也可用 Tab 聚焦工具，再按 Enter 或 Space 切換。
- 兩種工具都可單擊高亮的任一行來開啟卡片及最新摘要。游標指向高亮時會顯示卡名，右欄收合時會自動展開。重疊或連到多張卡時可選擇要開啟的卡片。也可以使用頁邊標記。

### 讀取、備份與還原

可先匯入 `fixtures/dino_v1.pdf`、`fixtures/byol.pdf`，切換到「選字」。在 DINO 選 EMA 段落建卡，在 BYOL 選 EMA 段落並用「連入既有卡」。刪除 DINO 後，可從 BYOL 開啟這張共用卡片。要試討論分支，從回答中選詞後選擇建立子卡。到摘要頁「整理成草稿」，編輯後發布。

資料庫啟動時會以交易升級到 schema v6。舊資料中同一篇下的多份 PDF 會拆成獨立論文，原有來源定位及討論會保留。沒有 PDF 選段的舊卡留在原論文項目。v1–v5 備份仍可還原。也可在專案根目錄手動執行下列指令，重複執行會沿用已升級的資料。自訂目錄時替換 `./data`。

```sh
uv run --locked --project backend paperread migrate --data-dir ./data
```

按頂欄「匯出備份」下載 ZIP。ZIP 包含 SQLite 與 PDF，含閱讀位置與詞庫。欄寬、知識分頁和編輯中的本機文字保存在瀏覽器 localStorage，OAuth 由本機 Codex 管理。從專案根目錄把 ZIP 還原到乾淨目錄，再用啟動腳本開啟該資料目錄。例如在 Linux 執行下列命令。Windows 使用相同的 `uv` 命令，啟動時改用 PowerShell 腳本。

```sh
uv run --locked --project backend paperread restore /path/to/backup.zip --data-dir ./data-restored
./scripts/start.sh --data-dir ./data-restored
```

### 跨機同步（選用）

啟動時加上 `--cloud-repo <owner>/<repo>`（或設定環境變數 `PAPERREAD_CLOUD_REPO`），伺服器會在啟動時從這個私有 GitHub repo 拉取最新資料、正常關閉時（Ctrl+C）推送本次異動，讓同一份論文與卡片可以在多台自己的電腦間使用。需要先安裝 [gh CLI](https://cli.github.com/)（`winget install --id GitHub.cli -e`）；第一次執行若還沒登入，終端機會跳出 GitHub 網頁授權提示，repo 不存在的話會自動建立為**私有**。

```sh
./scripts/start.sh --cloud-repo you/paperread-cloud-data
```

同步只在伺服器啟動／關閉時發生，不是即時資料庫，因此**同一時間只建議在一台機器上開著用**：兩台機器同時各自做出不同異動再關閉的話，後關的那台會偵測到資料分岔，清楚報錯並跳過同步，不會覆蓋先關那台的資料，但需要手動確認後才會繼續同步。`data/codex-oauth/`（Codex 登入狀態）一律不會進到這個 repo。網路不通或 GitHub 操作失敗時只會印出警告，不會擋住伺服器啟動或關閉。

## 重現驗收

從專案根目錄執行。Playwright 執行 A–E、讀者與工作區專項、R1–R4 閱讀操作及 OAuth 介面測試，使用臨時資料目錄和連接埠 8765–8770。E2E 明確啟動離線 fake，OAuth 介面測試模擬登入狀態。可用 `E2E_PORT` 改起始連接埠，用 `E2E_SHOTS` 指定紀錄與截圖目錄。

```sh
uv run --locked --project backend pytest
cd frontend
npm ci
npm test
npm run typecheck
npm run lint
npm run build
npm run e2e
```

Linux 預設使用 `/usr/bin/chromium`。要用 Playwright 管理的 Chromium，在 `frontend` 執行 `npx playwright install chromium`，並在 Linux 設 `PW_CHROMIUM=` 來切換。Windows 預設使用 Playwright 管理的 Chromium，安裝後可直接執行 `npm run e2e`。兩平台皆可用 `PW_CHROMIUM` 指定其他 Chromium 執行檔。

[實作規格](docs/Knowledge_Graph_Paper_Reader_SPEC.md) · [AC01–14 驗收與實測紀錄](IMPLEMENTATION_REPORT.md) · [R1–R4 操作複驗](docs/Reader_Interaction_Verification.md)

### 真實模型抽驗

完成閱讀器 OAuth 後，可用以下合成短文驗證翻譯。讀者也可匯入驗收 fixture，在介面上做相同的查詞、翻譯、建卡討論及摘要操作。

```sh
curl -fsS http://127.0.0.1:8000/api/codex/status
curl -fsS http://127.0.0.1:8000/api/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"A momentum encoder updates its parameters with an exponential moving average (EMA)."}'
```

檢查回應的 `provider` 為 `codex`，`model` 為 `gpt-6-luna`，以及譯文是否使用繁中並保留術語。實跑結果見 [Codex OAuth 驗證紀錄](docs/Codex_OAuth_Verification.md)。
