# 施工與驗收帳本

## 工單

| 工單 | 狀態 | 範圍與證據 | 追蹤 |
|---|---|---|---|
| WO-000 | PASS | 依 WO-001 所附驗收結論登錄。美術工坊交付紅線見 [F01](DECISION_LOG.md)。 | forge-approved 指定交付批次 8 PNG + 3 JSON 待製作人評圖。通過後另開工單授權導入 01，本次未導入。 |
| WO-001 | COMPLETE（Docker PostgreSQL 16 與 Redis 7 實機 `/health` HTTP 200 綠燈已驗收） | 2026-12-15。分流、UI 索引、憲法與雙帳本、TypeScript 工程、門禁、資料庫環境。 | 初驗與 WO-001B 補驗分列如下。 |
| WO-001B | COMPLETE | 2026-12-15。01 本機容器與後端實測、五道門禁、A08-1 決策入帳、Phase 0 稽核及換串交接。 | Phase 0 結案。Phase 1 尚未建表，Phase 2 美術及 UI 待拍板。 |

## WO-001 追溯

- 01 收錄 6 份定案文件及 28 個晨星城原型檔（25 PNG、1 WebP、2 JSON）。8 棟開局以 scene-assets-opening-eight.json 為準。未匯入 UI 圖池、試算草案或 Excel。
- 03 初始化兩份 Excel 補件表、P0 試算草案、完整 ui-confirmed 及 UI_LATEST_INDEX.md。工單預估 354 張，實收 336 張與交接清冊吻合。13 組共 18 份重複，318 份唯一內容，54 個功能模組，32 項待製作人確認。數量差額與去重分開計算。
- 99 封存施工前共 503 檔。按完整路徑排序，對相對路徑、位元組、UTC 修改時間 ticks 及內容 SHA-256 以直線分隔、換行串接，UTF-8 摘要為 `7414F9459D0369303A76FF7BB37E39D5ACCD88E90732E728B9B6C4C6E77D7B51`。
- 施工後 99 仍為 503 檔，摘要逐字相同。01 的 34 份與 03 的 369 份複製檔全部核對 SHA-256 相符。03 另建 1 份索引，54 條候選與 336 條逐圖紀錄路徑皆有效。
- 2026-12-15 實測環境為 Node.js 26.13.1、npm 11.20.0、pnpm 11.25.0，工程採 npm。未偵測到 Docker CLI、桌面程序或執行中的引擎。啟動步驟見 [本機說明](../../README.md)。

### WO-001 驗收證據

| 項目 | 結果 | 證據 |
|---|---|---|
| typecheck | PASS | tsc、vue-tsc、NodeNext 後端 3/3，0 錯誤。 |
| lint | PASS | ESLint 0 錯誤、0 警告。禁用 Date.now()、括號取值及無參 new Date() 的反例由 Vitest 實測，僅系統時鐘檔豁免。 |
| deadcode | PASS | Knip 未用檔案、匯出及相依各 0，未列相依 0。 |
| test | PASS | Vitest 4 檔 17/17，失敗 0、跳過 0。時鐘、UUIDv7、連線設定、四種模擬健康狀態、素材、喚醒、字典、ESLint 及正式包檢查。 |
| build | PASS | 後端與前端 2/2，0 警告、0 錯誤。重查正式產物 5 個文字檔，調試標記 0。 |
| 城景預覽 | PASS | 1440×810 實機開啟正式產物，八棟名稱切換與重新對時正常。 |
| PostgreSQL 16、Redis 7 | 初驗 HTTP 503，WO-001B 補驗 PASS | 初驗時未啟動容器，兩欄均為 error。回應版本 0.1.0，UTC 2026-12-15T06:31:39.902Z。補驗結果見下。 |

## WO-001B 驗收證據（2026-12-15）

### 容器與 HTTP 實測

Node.js 26.13.1、npm 11.20.0、Docker Engine 29.10.1（Linux）、Compose v5.8.1。依專案 Compose 啟動兩個具名卷服務，執行 `docker compose up -d --wait` 後以 `docker compose ps` 及容器內唯讀查詢核對。

| 服務 | 狀態 | 實測 |
|---|---|---|
| PostgreSQL 16.16 | running / healthy | 僅綁定 127.0.0.1:5432，`SELECT 1` 回傳 1，時區 UTC，使用者資料表 0 張。 |
| Redis 7.4.12 | running / healthy | 僅綁定 127.0.0.1:6379，`PING` 回傳 `PONG`，預設資料庫 0 鍵。 |
| Fastify 後端（應用程式 v0.1.0） | HTTP 200 OK | 正式建置後實際請求 `GET http://127.0.0.1:3000/health`，UTC `2026-12-15T09:03:42.961Z`、`2026-12-15T09:03:57.036Z` 均回傳 `postgresql: "ok"`、`redis: "ok"` 及 `Cache-Control: no-store`。 |

### 工程門禁與結案稽核

| 指令 | 結果 | 證據 |
|---|---|---|
| `npm run typecheck` | PASS | tsc、vue-tsc、後端 tsc 共 3/3，0 錯誤。 |
| `npm run lint` | PASS | ESLint 0 錯誤、0 警告。 |
| `npm run deadcode` | PASS | Knip 未用檔案、匯出、相依及未列相依各 0。 |
| `npm run test` | PASS | Vitest 4 檔 17/17，失敗 0、跳過 0。含 4 組注入探針的模擬健康狀態，實機連線另見上表。 |
| `npm run build` | PASS | 後端與前端 2/2，0 錯誤、0 警告。正式前端產物未見調試面板標記。 |

- **邊界**　本單限 01，未讀寫 02、03、99。99 的 503 檔與前後摘要相同為 WO-001 既有證據，本單未重新盤點或雜湊。
- **機密與殘檔**　本機設定已由 Git 排除。工作樹、建置產物、Git 索引及版本歷史未檢出本機密碼外洩。備份殘檔（`*.old`、`*.bak`）0，專案未列管檔案 0。原型 28/28 與素材清單大小、SHA-256 及正式包逐檔相符，孤立素材 0。
- **決策**　製作人核定[決策紀錄 A08-1](DECISION_LOG.md)，常設任務跨日保留待領資格，按領取時最新配置結算。D6 依新口徑待驗，41 項玩法驗收仍為 PENDING。
- **交接**　Phase 1 從 UUIDv7、多服及八城資料切分、升冪鎖序、不可變流水與 Outbox、`GameClock` 及惰性資源結算開始。Phase 2 待確認光影、投影、描邊、Version C 色票、長數字縮寫與超長名稱截斷，另追蹤 WO-000 評圖及 WO-001 記錄的 32 項 UI 待確認事項。

## 41 項自動化防作弊／實機驗收總表

依 [資料契約第八節](../specs/CANONICAL_DATA_CONTRACTS.md) 及 [實機清單](../specs/首輪主線實機驗收清單.md) 逐條核對。A 3、B 15、C 11、D 8、E 4，全部初始 PENDING。每次變更需記錄工單、測試或實機證據及版本。步兵、弓兵各跑完整主線，保留第 180 分鐘及後續第 15 項證據。試算與正式結果分列。工程門禁不代替玩法驗收。

| 編號 | 名稱 | 狀態 | 工單／證據 |
|---|---|---|---|
| A1 | 首次進城 | PENDING | — |
| A2 | 野地資料與占用 | PENDING | — |
| A3 | 入口與任務狀態 | PENDING | — |
| B01 | 建成城市廣場 Lv.1 | PENDING | — |
| B02 | 建成第二座民房 Lv.1 | PENDING | — |
| B03 | 政務廳升至 Lv.2 | PENDING | — |
| B04 | 首次招募普通英雄 | PENDING | — |
| B05 | 任一資源建築升至 Lv.2 | PENDING | — |
| B06 | 政務廳升至 Lv.3 | PENDING | — |
| B07 | 建成步兵營地 Lv.1 | PENDING | — |
| B08 | 首批主戰兵整批交付 | PENDING | — |
| B09 | 建成間諜塔樓 Lv.1 | PENDING | — |
| B10 | 首批斥候整批交付 | PENDING | — |
| B11 | 完成第一次編隊 | PENDING | — |
| B12 | 首次查看金幣野地 | PENDING | — |
| B13 | 首次通關金幣野地 | PENDING | — |
| B14 | 資源野地有效駐守增產 | PENDING | — |
| B15 | 再次合法派遣主戰部隊 | PENDING | — |
| C1 | 提前作業與跨來源領獎 | PENDING | — |
| C2 | 建造前置及面板同步 | PENDING | — |
| C3 | 十人名單與招募資格 | PENDING | — |
| C4 | 弓兵替代與佇列 | PENDING | — |
| C5 | 編隊容量、存檔和可操作性 | PENDING | — |
| C6 | 野地查看與共用選隊 | PENDING | — |
| C7 | 首戰失敗與恢復 | PENDING | — |
| C8 | 沒有合法目標、途中到期與同座標補位 | PENDING | — |
| C9 | 增產、逐隊撤軍、到期及已滿競態 | PENDING | — |
| C10 | 再派認列及兩種隊伍供給 | PENDING | — |
| C11 | 收尾兩個入口 | PENDING | — |
| D1 | 派遣一次 | PENDING | — |
| D2 | 扣款及入冊一次 | PENDING | — |
| D3 | 自動收隊一次 | PENDING | — |
| D4 | 領獎一次 | PENDING | — |
| D5 | 離線中完工或結算 | PENDING | — |
| D6 | 台灣時間 00:00 日切 | PENDING | WO-001B 依 A08-1 修訂常設任務驗收條件，跨日換版領獎及重送待實測。 |
| D7 | 兵源不足時的恢復支線 | PENDING | — |
| D8 | 超過三小時的續接 | PENDING | — |
| E1 | 正常首輪各跑步兵及弓兵一條 | PENDING | — |
| E2 | 玩家畫面核對 | PENDING | — |
| E3 | 各例留可重現證據 | PENDING | — |
| E4 | 正式驗收前補齊 | PENDING | — |
