# R1–R4 閱讀操作複驗

2026-12-04（Asia/Taipei）。Omarchy 4.5.0 x86_64，Linux 7.2.15-4-omarchy，系統 Chromium 158.0.8127.107。Playwright 使用合成的三頁 `fixtures/multi_page.pdf`、乾淨臨時資料目錄和 `fake-deterministic-v1`。[閱讀操作規格](Reader_Interaction_SPEC.md) · [操作說明](../README.md#pdf-閱讀操作)

| 項目 | 操作與驗收 |
| --- | --- |
| R1 | 用滑鼠、Enter 及 Space 切換左右欄，量測四種組合的閱讀區寬度。調整欄寬後再收展，核對寬度、同一卡片及第二頁頁內捲動。重載確認桌面收合狀態。寬 600 px 時展開與收合左右覆蓋面板，閱讀區的矩形維持相同。 |
| R2 | 在第二頁先用普通滾輪捲頁，再以真實 Ctrl＋滾輪操作 150% → 170% → 150%。核對頁面尺寸、標記、頁碼及游標下文字位移小於 3 CSS px。兩種工具均可縮放，連續操作到 300% 和 50% 時瀏覽器縮放比及 DPR 保持不變。另測閱讀區留白縮放、鬆開 Ctrl 後立即捲頁、側欄滾輪及鍵盤捲動。側欄的 Ctrl＋滾輪事件也交由瀏覽器處理。 |
| R3 | 點擊跨行來源的首行及末行，核對手形游標提示、卡名、右欄展開、卡 ID、已發布摘要、分頁重用及捲動位置。行間空白不開卡；選字模式拖選後可用快捷鍵複製。放大及旋轉後重測，並從重疊來源選擇指定卡片。 |
| R4 | 預設手形模式在第二頁放大後斜拖，量測正文與雙軸捲動位置一起移動並可拖回。驗證按下時的抓手、在閱讀區外放開、Esc 取消及失去焦點。高亮可單擊開卡，抓移後放開不會開卡。用鍵盤切到選字工具後可跨行拖選並點翻譯工具列，頁邊按鈕仍可開卡。 |

## 重現命令

從專案根目錄執行後端測試，再從 `frontend` 執行前端命令。兩次 Playwright 的連接埠及 trace 輸出目錄彼此獨立。

```sh
uv run --locked --project backend pytest -q
cd frontend
npm test
npm run lint
npm run typecheck
npm run build
E2E_SHOTS=/tmp/paperread-reader-r4-headless npm run e2e -- --output=/tmp/paperread-reader-r4-headless-results
E2E_PORT=8800 npm run e2e -- reader-interaction.spec.ts --headed --output=/tmp/paperread-reader-r4-headed-results
```

| 實跑項目 | 結果 |
| --- | --- |
| 後端 pytest | 39 項通過 |
| 前端 Vitest | 19 項通過 |
| 前端 lint、型別及 build | 通過。建置仍有既有 React Compiler runtime 指示警告。 |
| 完整無頭 Chromium | 12 項通過（33.9 秒），包含既有回歸和 R1–R4。 |
| 可見 Omarchy Chromium | R1–R4 共 4 項通過（11.5 秒）。 |

## 未驗範圍

Windows、其他瀏覽器與觸控板／觸控硬體未測。可見視窗驗證使用 Chromium 的實際 wheel、pointer、鍵盤及剪貼簿事件。此次使用離線替身，沒有呼叫真實模型。
