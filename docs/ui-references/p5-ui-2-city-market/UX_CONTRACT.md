# UX_CONTRACT｜P5-UI-2：NPC 公共城市廣場 ＋ 市場交易彈窗（REV-2 總監 PASS 定案｜對接 WO-023）

> **定案狀態**：視覺總監 PASS（歸檔路徑：`03-design-vault/ui-confirmed/p5-ui-2-city-market/`）｜**視覺基準**：Version C `tokens.css` 唯一色票、`1440×810` 桌機視窗、單一 `KsModal` 容器（嚴禁雙層彈窗）、零禁忌詞（統一「公會」／嚴禁免費加速或免費跳過按鈕）。畫面中所有稅率、手續費、商隊上限與掛單槽位數值皆為槽位示意，正式數值與經濟公式一律由 WO-023 後端 API 注入。

## 1. 版型家族與雙視圖結構
* **視圖 A｜NPC 公共城市廣場（承接既有 `GlobalShell` 頂部「城市」分頁）**：
  * **外框沿用**：頂部玩家卡＋「城堡／地圖／城市」頁籤、右上常駐資源列、左下訊息框與右下 9 格導覽列全數沿用既有 Version C 玻璃擬態外框（`--ks-bg-hud-glass`），不動 Phase 2–4 既有畫面。
  * **城市標題列**：城市名稱（`cityName`）、座標（`coordX / coordY`）、安全區徽章（`isSafeZone`）、佔領公會徽章（`ownerGuildName`，30-grapheme 截斷）、城市稅率徽章（`taxRatePct`）。
  * **商隊概況條**：可用商隊比（`caravanAvailable / caravanMax`，`tabular-nums`）、進行中運輸摘要晶片，以及右側 `≥ 44×44px` `[運輸中 (N) ›]` 捷徑（點擊直達視圖 B「運輸與掛單」頁籤）。
  * **三張廣場設施入口卡（垂直置中平衡，頂部 16:9 深色漸層＋金色線稿紋章頂區，無假字）**：
    1. **市場交易**（主推入口，`2px #F0D497` 亮金框聚焦）：顯示在售掛單數與我的掛單槽，祖母綠主鈕 `[進入市場]` 開啟視圖 B。
    2. **正式商店**（副入口）：對接已定案之 `P5-UI-1` / `WO-022`，次按鈕 `[開啟商店]`。
    3. **城務公告**（預留副入口）：僅顯示 1 行狀態標籤（如 `安全區休戰中`），不捏造未核可玩法。
* **視圖 B｜市場交易彈窗（`KsModal` `1280×720px`，單行 `60px` 頂欄＋`KsTabs` 三頁籤＋右上金幣／商隊膠囊＋`44×44px` 關閉鈕 `×`）**：
  * **頁籤 1：市集（`DataTableModal` 62%／38% 乾淨左右分欄，`16px` 間距）**：
    * 篩選工具列：全部／木材／石材／鐵礦／糧食晶片（`≥ 44×44px`）＋右側稅率徽章與單價排序鈕。
    * 選中任一掛單列 → 左表精簡為 4 欄（`資源`｜`單價`｜`可購數量`｜`運時`），完整四邊閉合 `2px #F0D497` 亮金選中框（零裁切）；右面板標頭完整顯示 `賣方 / 公會`（30-grapheme 截斷）、數量器（`− [數量] + [最大]`，`≥ 44×44px`）、**僅顯示變動數值**（`獲得`、`稅費`、`實付`、`餘額`、`商隊`）與祖母綠主確認鈕 `[確認購買]`。
  * **頁籤 2：上架（`SplitDetailModal`，左右頂部基準線齊平）**：
    * 左欄選取出售資源（木材／石材／鐵礦／糧食）並顯示庫存；右欄設定 `出售數量` 與 `單價`（金幣圖示內嵌輸入框右側，`金幣` 為無框純次要單位文字），僅顯示變動預估（`扣庫存`、`手續費`、`預計入帳`、`掛單槽`）與主確認鈕 `[發布掛單]`。
  * **頁籤 3：運輸與掛單（`QueueActionModal` ＋ `DataTableModal`）**：
    * 上半部 **進行中運輸**：資源圖示與數量、起迄點、進度條與倒數時間（`tabular-nums`）；**嚴禁放置任何免費加速／免費跳過按鈕**。
    * 下半部 **我的掛單**：商品、數量、單價、剩餘時間與 `[下架]` 危險次按鈕（`#A63A3A` 描邊，`≥ 44×44px`）。

## 2. 六態 `data-state` 轉換與按鈕意圖
| `data-state` | 觸發條件 | 畫面表現與鎖定範圍 | 主按鈕意圖 / 文案 |
| :--- | :--- | :--- | :--- |
| `default` | 預設瀏覽／無選中列 | 滿寬 4 欄市集表或常態上架／運輸檢視；所有互動目標 `≥ 44×44px`。 | 依頁籤呈現常態可點主鈕 |
| `selected` | 點選任一市集掛單或上架資源 | 選中列亮完整 `2px #F0D497` 框；市集轉 62%／38% 分欄並即時試算變動數值。 | 祖母綠可點：`確認購買` / `發布掛單` |
| `submitting` | 送出購買／上架／下架請求 | 僅鎖定當前表單數量器與主鈕，不鎖頁籤切換；內部鎖定原 `X-Idempotency-Key`。 | 停用顯示：`處理中…` |
| `disabled` | 金幣不足、商隊不足、庫存不足或掛單槽滿 | 紅字標示不足項（如 `實付` 紅字、`餘額不足`、`商隊不足`），介面自明不補解釋字。 | 停用顯示：`金幣不足` / `商隊不足` / `槽位已滿` |
| `success` | 後端確認成交／上架／撤單 | 即時同步頂欄金幣、商隊與庫存；顯示非阻斷單行成功回饋並更新列表。 | 依最新餘額與槽位更新按鈕態 |
| `retryable` | 逾時／`5xx` 未確認成交 | 鎖定當前數量器，主鈕上方常駐暗紅細框單行：`連線異常，重試不會重複扣款` ＋ `[重試]` ＋ `×`。 | 正下方 `[確認購買]` **必須鎖定灰化（`disabled`）**；僅 `[重試]` 沿用原 `X-Idempotency-Key` 安全重送 |

## 3. 後端 API 欄位對齊、零噪音文案與錯誤碼內部映射表
> **對接欄位槽位（WO-023 API 注入）**：`cityTaxRatePct`（稅率）、`listingFeeRatePct`（手續費率）、`caravanAvailable / caravanMax`（可用／上限商隊）、`listingSlotUsed / listingSlotMax`（掛單槽位）、`etaSeconds`（運時倒數）、`remainingSeconds`（掛單剩餘時間）。
> **零噪音五禁**：(1) 禁印原型／API 註解；(2) 禁印大寫錯誤碼或 `requestId`；(3) 禁印無變化數值；(4) 禁印官僚長標籤；(5) 空態與載入失敗封頂 1 句（`≤ 18` 字）。

| 情境 / 後端錯誤碼（僅記內部 Telemetry，**嚴禁外洩至 UI**） | HTTP / 類型 | UI 狀態 | 前端 UI 唯一核可文案（零噪音） |
| :--- | :--- | :--- | :--- |
| `MARKET_LIST_TIMEOUT` / `MARKET_LIST_5XX` / `NETWORK_OFFLINE` | 列表載入失敗 | `load-error` | `市集資料載入失敗` ＋ `[重試]`（滿寬空表框） |
| 市集篩選回傳 `orders: []` / 運輸或我的掛單為空 | 正常空集 | `empty` | `目前沒有可交易的掛單` ＋ `[檢視全部]` |
| `INSUFFICIENT_GOLD` | `409 Conflict` | `disabled` | 實付紅字；餘額：`餘額不足`；按鈕：`金幣不足` |
| `CARAVAN_BUSY` / `NO_AVAILABLE_CARAVAN` | `409 Conflict` | `disabled` | 商隊紅字 `0/3`；按鈕：`商隊不足` |
| `LISTING_SLOT_FULL` / `INSUFFICIENT_RESOURCE` | `409 Conflict` | `disabled` | 對應槽位／庫存紅字；按鈕：`槽位已滿` / `庫存不足` |
| `MARKET_ORDER_EXPIRED` / `MARKET_ORDER_SOLD_OUT` | `409 Stale` | 自動重抓 | 靜默重拉市集列表並清除失效選中項 |
| `ORDER_TIMEOUT` / `GATEWAY_502_504` / `IDEMPOTENT_UNKNOWN` | 逾時未確認 | `retryable` | `連線異常，重試不會重複扣款` ＋ `[重試]` ＋ `×`（主鈕灰化） |

## 4. 對接 `ui.icon.*` 清單、數值規範與 `v-if` 卸載清理
* **圖示綁定清單**：
  * **資源彩繪圖示（1:1 靜態 WebP）**：`ui.icon.resource.gold`、`ui.icon.resource.wood`、`ui.icon.resource.stone`、`ui.icon.resource.iron`、`ui.icon.resource.food`、`ui.icon.hud.population`。
  * **系統線稿圖示（`1.5px` 單色 SVG，`#D4AF6A` / `#C8CDD5`）**：`ui.icon.nav.{castle,map,city,guild}`、`ui.icon.city.{market,shop,notice,safezone}`、`ui.icon.market.{caravan,empty}`、`ui.icon.common.{clock,warning}`。
* **數值與無障礙基線**：全數數字強制 `font-variant-numeric: tabular-nums`；大數採 `floor` 向下取整（例 `12.4K`）；賣方與公會名採 `Intl.Segmenter` 30-grapheme 截斷；所有按鈕、篩選晶片與數量器觸控目標 `≥ 44×44px`。
* **`v-if` 關閉卸載必清項目**：關閉市場彈窗卸載時，必清運輸進度與掛單剩餘時間 `setInterval`、中止未完成請求之 `AbortController`、清除重試計時器與選中列暫存狀態，確保重新開啟零殘留且 CLS = 0。