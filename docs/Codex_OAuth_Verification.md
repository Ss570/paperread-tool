# Codex OAuth 與 Luna 驗證紀錄

2026-12-03（Asia/Taipei），Omarchy 4.5.0 x86_64，Codex CLI 0.173.0，Chromium 158.0.8127.107。開發用 Codex 的模型設定沿用原設定。

| 驗證 | 實測結果 |
| --- | --- |
| 模型 ID 與帳號 | 官方模型文件列出 `gpt-6-luna`。本機既有的 Codex ChatGPT OAuth 帳號通過 `account/read`，`model/list` 列出 Luna。以下真實推論成功，確認此帳號在本次請求具有使用權。 |
| 乾淨的閱讀器登入目錄 | 初始狀態為「未登入」。實際呼叫官方 `account/login/start` 後進入「等待授權」，返回 `auth.openai.com` 授權入口。此目錄的瀏覽器本人授權尚未完成。回呼完成後的狀態更新由自動測試模擬。 |
| 真實模型 smoke | 使用本機已有的 Codex 管理 OAuth 登入，透過 PaperReadTool 的正常 API 路徑測試查詞、翻譯、討論和摘要。每次 `thread/start` 回報的有效模型均為 `gpt-6-luna`，四次 turn 完成且有文字回覆。討論收到 Codex 回覆，摘要寫入草稿。沒有使用私人論文。 |
| 翻譯樣本 | 合成輸入為 “A momentum encoder updates its parameters with an exponential moving average (EMA).” 完成輪回覆為「動量編碼器（momentum encoder）透過指數移動平均（exponential moving average，EMA）更新其參數。」前一輪的術語斷言曾失敗，明確補充文字及術語指示後，重新執行四條路徑通過。 |
| 自動回歸 | 後端 33 項、前端單測 16 項、TypeScript/Vite build 均通過。無頭 Chromium 的 Playwright A–E 5 項與 OAuth 介面測試 1 項通過。A–E 使用離線 fake；介面測試模擬登入 API。 |

真實 smoke 驗證的模型值來自 app-server 對各次 thread 的回報及完成事件。紀錄採用 `gpt-6-luna` 這個可確認的 ID，app-server 使用的介面沒有再提供固定模型快照名稱。

閱讀器預設 OAuth 狀態由資料目錄下的 `codex-oauth` 交給 Codex 管理。以上既有帳號的 smoke 只使用 Codex 的官方登入狀態和推論協定。應用不讀取、複製或記錄 OAuth token。Windows 實機及新閱讀器目錄的本人完成授權待驗。首次授權步驟、CLI 登入備用入口、測試命令與合成短文重現方式見 [README](../README.md)。

[GPT-6 Luna 模型 ID](https://developers.openai.com/api/docs/models) · [Codex app-server 登入與事件](https://learn.chatgpt.com/docs/app-server) · [Codex 認證](https://learn.chatgpt.com/docs/auth)
