# UX_CONTRACT｜P5-UI-3：神學院科技研究彈窗（REV-2 總監 PASS 定案｜對接 WO-024）

> **定案狀態**：視覺總監 PASS（歸檔路徑：`03-design-vault/ui-confirmed/p5-ui-3-academy-tech/`）｜**視覺基準**：Version C `tokens.css` 唯一色票、`1440×810` 桌機視窗、單一 `KsModal` 容器（嚴禁雙層彈窗）、零禁忌詞（統一「公會」／嚴禁任何免費加速或免費跳過按鈕）。畫面中所有科技數值、資源消耗與研究耗時皆為槽位示意，正式數值與公式一律由 WO-024 後端 API 注入。

## 1. 版型家族與節點規範（`SplitDetailModal` ＋ `QueueActionModal`）
* **外框與頂部列**：承接既有 `GlobalShell` 暗化背景上之標準中央 `KsModal`（`1280×720px`、四角香檳金 L 飾角）。頂部列含標題 `神學院 · 科技研究`、`神學院 Lv.N` 徽章、右上資源摘要列與 `44×44px` 關閉鈕 `[×]`。
* **置頂緊湊研究佇列條（`QueueActionModal`）**：
  * **進行中態**：顯示研究中科技圖示、名稱、等級變化（`Lv.X → Lv.Y`）、祖母綠進度條、`tabular-nums` 剩餘時間倒數，以及 `#A63A3A` 描邊 `[取消研究]` 危險次按鈕（`≥ 44×44px`）；**嚴禁放置任何免費加速／免費跳過按鈕**。
  * **閒置態**：極簡單行細條（`研究佇列：閒置`），不堆砌說明文字。
* **分類頁籤列（`KsTabs`）**：`經濟` ｜ `軍事` ｜ `城防`（觸控高度 `≥ 44×44px`）。
* **主內容區（左 62%／右 38% 乾淨分欄，`16px` 間距）**：
  * **左欄（Icon-First 科技樹）**：完全移除寬長方形大卡外框，改以 **`72×72px` 1:1 圓角方圖示槽（對齊 `KsItemSlot`）** 為主體；等級／狀態（`Lv.X/Y`、`MAX`、`研究中`）收成緊湊膠囊貼齊圖示下緣，科技名稱 1 行置中浮貼下方無外框包覆。
    * **節點視覺態**：選中態套用 `2px #F0D497` 亮金外框＋微光暈；研究中態套用 `#5FD39B` 祖母綠外框＋底緣內嵌細進度條；滿級態套用 `#D4AF6A` 香檳金框；未解鎖態一律**壓暗保留原科技專屬圖示 ＋ 圖示槽右上角單一小鎖角標**（嚴禁雙重鎖頭）。
    * **連線規則**：已解鎖連線採香檳金、未解鎖採低對比暗灰線，起迄精準對準圖示槽左右中點，且與右欄前置清單 **100% 同步**。
  * **右欄（科技詳情與操作面板）**：
    * **標頭**：**`64×64px`** 科技圖示槽 ＋ 名稱 ＋ 等級變化（`Lv.X → Lv.Y`）＋ 右上耗時膠囊（`tabular-nums`）；滿級僅顯示金色 `👑 已滿級` 徽章，**不加任何重複橫幅或假按鈕**。
    * **效果／前置／消耗**：`效果` 僅印會變動的數值（如 `糧食產量 +8% → +12%`）；`前置` 僅於有前置時精簡列出（已達 `#5FD39B` 綠勾、未達 `#F27D7D` 紅叉）；`消耗` 顯示資源圖示與數量（餘額不足轉 `#F27D7D` 紅字）。
    * **主確認鈕**：祖母綠漸層 `#226F52 → #164B37` ＋ `1px #D4AF6A` 邊框（`開始研究`）；條件未達、資源不足、佇列忙碌或 `retryable` 時轉 `disabled` 灰化，介面自明不補解釋字。

## 2. 六態 `data-state` 轉換與按鈕意圖
| `data-state` | 觸發條件 | 畫面表現與鎖定範圍 | 主按鈕意圖 / 文案 |
| :--- | :--- | :--- | :--- |
| `default` | 預設開啟／載入完成 | 自動聚焦首個可研究或當前研究中節點；所有互動目標 `≥ 44×44px`。 | 依選中節點呈現常態主鈕 |
| `selected` | 點選任一科技節點 | 選中 `72×72px` 圖示槽亮完整 `2px #F0D497` 框；右欄同步渲染變動效果、前置與消耗。 | 祖母綠可點：`開始研究`（滿級不顯示主鈕） |
| `submitting` | 送出開始／取消研究請求 | 鎖定當前操作鈕，不鎖頁籤與節點檢視；內部鎖定原 `X-Idempotency-Key`。 | 停用顯示：`處理中…` |
| `disabled` | 佇列忙碌、前置未達或資源不足 | 前置未達紅叉、不足資源紅字，介面自明不補說明文字。 | 停用顯示：`佇列忙碌` / `條件未達` / `資源不足` |
| `success` | 後端確認開始或取消研究 | 即時同步頂部佇列條、節點研究中邊框／進度條與頂欄資源餘額。 | 依最新佇列狀態更新按鈕態 |
| `retryable` | 開始／取消研究逾時或 `5xx` 未確認 | 主鈕上方常駐**不可關閉（無 `[×]`）**暗紅細框單行：`連線異常，重試不會重複扣款` ＋ `[重試]`（`≥ 44×44px`）。 | 正下方 `[開始研究]` **必須鎖定灰化（`disabled`）**；僅 `[重試]` 沿用原 `X-Idempotency-Key` 安全重送 |

## 3. 後端 API 欄位對齊、零噪音文案與錯誤碼內部映射表
> **對接欄位槽位（WO-024 API 注入）**：`academyLevel`（神學院等級）、`activeQueue`（`techKey`、`fromLevel`、`toLevel`、`remainingSeconds`、`totalSeconds`、`serverTime`）、`nodes[]`（`techKey`、`category`、`tier`、`level`、`maxLevel`、`status`、`prerequisites[]`、`effectsDiff[]`、`costs[]`、`durationSeconds`）。
> **零噪音五禁**：(1) 禁印原型／API 註解；(2) 禁印大寫錯誤碼或 `requestId`；(3) 禁印無變化屬性；(4) 禁印官僚長標籤；(5) 空態與載入失敗封頂 1 句（`≤ 18` 字）。

| 情境 / 後端錯誤碼（僅記內部 Telemetry，**嚴禁外洩至 UI**） | HTTP / 類型 | UI 狀態 | 前端 UI 唯一核可文案（零噪音） |
| :--- | :--- | :--- | :--- |
| `TECH_TREE_TIMEOUT` / `TECH_TREE_5XX` / `NETWORK_OFFLINE` | 科技樹載入失敗 | `load-error` | `科技資料載入失敗` ＋ `[重試]`（滿寬空框） |
| `TECH_QUEUE_BUSY` | `409 Conflict` | `disabled` | 頂部同步顯示進行中佇列；按鈕：`佇列忙碌` |
| `TECH_PREREQ_UNMET` | `409 Conflict` | `disabled` | 未達前置標 `#F27D7D` 紅叉；按鈕：`條件未達` |
| `INSUFFICIENT_RESOURCE` | `409 Conflict` | `disabled` | 不足資源標 `#F27D7D` 紅字；按鈕：`資源不足` |
| `TECH_MAX_LEVEL` | `409 Conflict` | `selected` | 標頭顯示 `已滿級`，不顯示消耗與確認鈕 |
| `TECH_START_TIMEOUT` / `GATEWAY_502_504` / `IDEMPOTENT_UNKNOWN` | 逾時未確認 | `retryable` | `連線異常，重試不會重複扣款` ＋ `[重試]`（無 `×`，主鈕灰化） |

## 4. 對接 `ui.icon.*` 清單、數值規範與 `v-if` 卸載清理
* **圖示綁定清單**：
  * **資源彩繪圖示（1:1 靜態 WebP）**：`ui.icon.resource.gold`、`ui.icon.resource.wood`、`ui.icon.resource.stone`、`ui.icon.resource.iron`、`ui.icon.resource.food`、`ui.icon.hud.population`。
  * **科技節點 1:1 槽位（`ui.icon.tech.<key>`，現以 1.5px 單色 SVG 佔位，日後可無縫替換 1:1 彩繪 WebP）**：經濟樹含 `taxation`、`farming`、`mining`、`logistics`、`irrigation`、`sawmill`、`treasury`、`metallurgy`（軍事／城防依 WO-024 鍵名對齊）；頁籤線稿 `ui.icon.tech.tab_{economy,military,defense}`；通用狀態線稿 `ui.icon.common.{clock,lock,check,cross,close,warning,crown}`。
* **數值與無障礙基線**：全數數字強制 `font-variant-numeric: tabular-nums`；大數採 `floor` 向下取整（例 `12.4K`）；所有頁籤、關閉鈕、取消鈕與重試鈕觸控目標 `≥ 44×44px`。
* **`v-if` 關閉卸載必清項目**：關閉神學院彈窗卸載時，必清研究佇列倒數 `setInterval`、中止未完成請求之 `AbortController`、清除重試計時器與選中節點暫存狀態，確保重新開啟零殘留且 CLS = 0。