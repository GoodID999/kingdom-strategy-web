# 王國戰略 · 晨星城

WO-001 提供 Vue 3 城景預覽、Fastify 健康檢查、共用型別與素材清單。WO-002 加入 PostgreSQL 資料模型與伺服器內部結算模組。施工依 [AGENTS.md](AGENTS.md)，核可範圍、差異及證據見 [決策紀錄](docs/governance/DECISION_LOG.md) 與 [施工帳本](docs/governance/WORK_ORDER_LEDGER.md)。

## 本機啟動

使用 Node.js 22.18 以上、npm 及已啟動的 Docker Desktop（Linux 容器、Compose v2）。以下指令在 01 根目錄執行。乾淨檢出後先執行 `npm ci`。保留 npm workspace 連結，伺服器會從共用套件讀取 TypeScript 定義與常數。

在 PowerShell 7 以隱藏輸入提供本機專用密碼，啟動兩個容器並等候健康檢查。本機環境變數由同一視窗的後端繼承。勿將密碼寫入檔案、命令列或 Git。

```powershell
$env:POSTGRES_PASSWORD = Read-Host '本機 PostgreSQL 密碼' -MaskInput
npm run db:up
npm run db:migrate
npm run dev:server
```

`npm run db:up` 等同 `docker compose up -d --wait`。映射只綁定 127.0.0.1，PostgreSQL 16 使用 5432，Redis 7 使用 6379。資料保存在 postgres-data 與 redis-data 具名卷。既有卷須沿用初始化時的密碼。用同一視窗執行 `npm run db:down` 可停止並保留資料。結束後可用 `Remove-Item Env:POSTGRES_PASSWORD` 清除該視窗的環境變數。

開另一個 PowerShell 視窗檢查 [健康端點](http://127.0.0.1:3000/health)，再啟動網頁。

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:3000/health -SkipHttpErrorCheck
npm run dev:client
```

開啟 Vite 印出的本機網址，預設為 [localhost:5173](http://localhost:5173/)。以 1440×810 視口核對[雙場景基準圖](docs/ui-references/README.md)。左上「城堡／地圖」切換場景，「城市」進入 NPC 廣場預覽，點常駐城堡列切換己城。點「施工進度」展開建造、訓練、治療。選 1 號分城可預覽施工倒數和城堡效果。右上顯示共用金幣與分城資源，右下商店可查寶石。內城右側有建造、軍營、研究，世界地圖在資源下方顯示區域地圖與比例切換。左下訊息標題列可重新對時，開發模式另有「Version C 元件預覽」入口。切回分頁時也會更新伺服器時間。

- HTTP 200 需 PostgreSQL 執行 SELECT 1、Redis 回應 PONG，兩欄均為 `ok`。任一探測失敗回傳 HTTP 503，失敗欄為 `error`。後端離線與依賴服務未就緒分別顯示。
- 未啟動資料服務仍可跑兩個開發指令及 `npm run test:unit`。完整測試需要本機 PostgreSQL 16 及 Redis 7。
- [變數範本](.env.example) 列出本機非機密預設。PORT 預設 3000，前後端須一致。WORLD_TIMEZONE 預設 Asia/Taipei。世界時間以 UTC 傳輸，日切與週五 15:00 取下一個嚴格晚於當下的重置時點。
- 在前端啟動前以環境變數 `VITE_ENABLE_DESIGNER_DEBUG=true` 開啟本機企劃面板。發資源與清佇列作用於當前預覽城池，金幣發放更新共用錢包，快轉更新預覽倒數，復線／喚醒重新查詢伺服器時間。正式編譯固定剔除企劃面板。VITE_ 變數一律視為公開資訊。

## WO-014 Phase 3 總稽核

本機 PostgreSQL 16、Redis 7 與 Chrome 就緒後，依序執行 `npm run db:migrate`、`npm run test`、`npm run build`、`npm run audit:performance`、`npm run audit:play`。兩個 audit 指令使用正式前端與隔離 Fastify 世界，將實機證據寫到 `.cache/wo-014/`。可用 `npm run audit:play -- T1 T2` 單跑步、弓開局。條件、案例、補件與逐項判定見[總稽核報告](docs/governance/PHASE_3_AUDIT_REPORT.md)。

## WO-013 避難所與主線

套用 0008 後以 `npm run verify:hud -- --progression` 重現隔離世界的 1440×810 主線 B01–B12、治療令、並行治療與空槽重用。指令使用本機 PG 16、Redis 7、Chrome、正式 release 數值和可快轉時鐘，結束即回收測試 schema。隔離測試提供野地範例及傷兵與治療令，沒有戰鬥結算。正式服務只接受玩家意圖，治療令由領主背包支付。

## WO-012 英雄與部隊

執行 `npm run db:migrate` 後，以正式配置開啟下方隔離世界。底部「英雄」預設名冊，「普通招募」讀取當日十人。手動刷新消耗一張有效英雄邀請函，開局不贈送。底部「部隊」以當前城池建立、整編及解散隊伍。只有閒置隊伍可操作，換將須先解散再組。隔離世界齒輪可選定編隊切換行軍與收隊，亦可前進到下一次台北日切。頭像和英雄屬性的暫定對照見[決策紀錄](docs/governance/DECISION_LOG.md)。

`npm run verify:hud` 在隔離世界注入種子 42，使用正式權重重現 8,000 金幣首招、訓練交付、兩隊編組、唯讀、解散與日切。一般服務由伺服器抽樣，玩家不能指定種子。套用 0007 前需確認 0001 預留的英雄和隊伍表為空，非空環境須先依核准的資料對照規劃回填。

## WO-011 正式平衡配置與本機驗收

[15 頁交付契約](docs/governance/WO-009_BALANCE.md)已完成轉檔。開發、隔離世界及正式入口均使用 [release 清單](packages/shared/src/config/generated/release/config-manifest.json) 的 `p3-release-d0a21cb995b19298`。啟動時驗證版本、結構與雜湊，缺失或竄改皆在監聽前失敗。測試與建置不需來源工作簿。

## WO-010 建築實機驗收

在本機 PostgreSQL 16、Redis 7 和 Chrome 就緒後執行 `npm run verify:hud`。手動操作可執行 `node --env-file-if-exists=.env tests/local-world.ts` 並開啟終端所列的單次准入網址。開始施工無須加載分城測資。廣場 Lv.1 的初始兵源已滿，可升至 Lv.2 後試買 2 份再買 4 份。政務廳 Lv.3 及廣場 Lv.1 可建步兵營地，從城內設施或右側軍營徵兵。左下齒輪可在此隔離世界快轉或補給。點施工列可檢視或二次確認取消。隔離世界另可跳至週五 15:00 或選定城池的下一次訓練交付，驗收截圖存於 `.cache/wo-012/`。結束時按 Ctrl+C 清除隔離世界。正式伺服器沒有這組調試路由。

## 資料庫與核心交易

- `npm run db:migrate` 依序套用 [SQL 版本檔](apps/server/migrations)。整批在同一交易取得 advisory lock，核對已套用的檔名及 SHA-256 後才執行新版本。重跑不重建資料，已套用版本若需修正請另加下一號 SQL。啟動 Fastify 不自動變更資料庫。
- 帳號可先存在。初次建立領主與主城須同一交易，提交時核對主城歸屬。城位 1～8 按帳號唯一，休眠時清空 `cell_id`。資產以 `assets` 定義歸屬與分堆，從 `asset_balances` 查詢餘額。
- [結算模組](apps/server/src/settlement.ts) 接受 PostgreSQL 連線池、已連線的 Redis、`GameClock` 及依版本解析常設任務獎勵的函式。由可信伺服器規則取得變動明細，禁止把客戶端數量直接交給 `post`。請求帶世界、領主、工作階段、`requestId` 與領主的 `expectedRevision`。重送沿用原請求，收據的提交版號只代表當次結果。
- `domain_events` 保存原因碼、請求、版本和結算證據，寫入時一併產生 `asset_ledger` 和 `outbox`。各訂閱端依事件識別與頻道去重。

## WO-003 世界與離線處理

- [0003](apps/server/migrations/0003_world_map.sql) 新增世界格位外鍵。WO-002 清空的開發庫可直接升級。若舊庫已有在圖城池及尚無地圖資料對應的 `cell_id`，外鍵驗證會使整批回滾，需先規劃正式格位對照。此版未附正式地圖資料。
- [地圖查詢](apps/server/src/world-map.ts) 採零起算、左上含右下不含的視窗。只取已配置、世界區域與格位均開放的格子，回傳依 `chunk_x,chunk_y` 分組的地形及本人動態物件。區塊尺寸未指定時沿用該世界分區尺寸。查野地用原 `targetId`，到期即失效，回收後再生成會配發新 ID。
- [內部指令](apps/server/src/world-commands.ts) 接受已驗證的身分與伺服器規則輸入。創角由介面注入 IP 限流及 Turnstile 檢查，轉綁只接收已驗證的 Email 或 Google 識別雜湊。正式登入、憑證簽發及外部驗證服務尚未接入。禁止將野地模板、守軍、時限及休眠門檻交由客戶端決定。
- `hibernate` 供伺服器離線工作呼叫。時間自最後工作階段失效或撤銷起算，無紀錄時拒絕。回流以有效工作階段送 `return` 和選區，按格位 ID 升冪挑選可鎖定的空格，格位不足整批回滾。選址尚待正式出生、備援及距離條件接入。
- [差量查詢](apps/server/src/offline.ts) 以 `readPlayerDelta` 取領主事件、已到期工作與待補算旗標。以 `nextRevision` 續取至當前版號。固定產率的資源在變更前若有完整分鐘尚未結算，先以 `catchUp` 獨立入帳，再依新版號送出異動。產量、餘數、游標、流水及事件同交易完成。工作清單沿用原到期時間，尚未派發完工獎勵。
- [Outbox](apps/server/src/outbox.ts) 以相同的訂閱集合建立 `createDispatcher`，每次傳世界 ID，投遞一筆事件給一個待處理頻道，無可鎖定事件時回傳 null。訂閱者使用傳入的交易連線，失敗回滾後重試。外部效果另以事件與頻道去重。尚未啟動常駐消費者或排程。
- 匿名預覽在掛載和手動更新時讀取 `/health`。切回可見分頁時若有上次成功的伺服器毫秒時間，改以 `/health/time?since=…` 計算時間差，沿用同源轉送。此請求不驗證資料服務健康、不讀寫玩家資產。

## WO-004 核心 HTTP API

啟動前執行 `npm run db:migrate`。開發庫需另有核可的世界與可用格位，Migration 不載入地圖或開局資產。開發伺服器轉送 `/api`。以下路由，均採 POST JSON，回應禁止快取。請求上限 4096 位元組，未知欄位及數字字串均拒絕。

共用欄位為 `worldId`、`requestId`、`expectedRevision`，創角以外另帶 `playerId`。世界及領主 ID 用小寫 UUIDv7。請求鍵限 1～128 個英數字、底線、點、冒號或連字號。版號使用非負整數。玩家工作階段以 Authorization 標頭的 Bearer 方式傳送，創角及離線工作使用各自的伺服器授權。不得將授權、憑證或工作階段識別寫入 URL 或記錄。

| 路徑 | 授權與附加輸入 | 回應或效果 |
|---|---|---|
| `/api/guests` | 訪客 X-Admission、版號 0、region | 主城、領主、首個 sessionId、八棟建築、開局資產與開局事件同筆提交。 |
| `/api/guests/bind` | 玩家及轉綁 X-Admission | 依已驗證的服務商與主體雜湊綁定，撤銷訪客憑證。 |
| `/api/session/check` | 玩家 | 工作階段到期點、領主版號、伺服器時間及含 configVersion、共用餘額、城別資源、人口、佇列與徽章的快照。 |
| `/api/world` | 玩家 | 世界配置、區塊大小、開放區域與重置時間。 |
| `/api/world/aoi` | 玩家、x、y、width、height | 半開視窗，單次查詢寬高各 1～1024，裁切前面積上限 256 格，超過須分頁。地圖邊界依世界配置裁切。 |
| `/api/internal/cities/hibernate` | 離線工作 X-Admission | 核對離線期限與資格後整批釋地。玩家工作階段無此權限。 |
| `/api/cities/return` | 玩家、region | 將休眠城池整批落回所選開放區。 |
| `/api/cities/:cityId/buildings/construct` | 玩家、slotId、buildingType | 依城市快照的 sites 固定地塊開工，回傳 job、revision 及最新快照。 |
| `/api/cities/:cityId/buildings/upgrade` | 玩家、buildingId | 依完成等級決定下一級，扣費並鎖定 job.finishesAt。 |
| `/api/cities/:cityId/buildings/cancel` | 玩家、jobId | 到期前取消，四項原實扣各退一半並無條件捨去，施工人口全退。 |
| `/api/cities/:cityId/plaza/purchase-manpower` | 玩家、quantity | 按分城本週購買量跨階計價。扣共用金幣、增加本城兵源，回傳 gold、quantity 與快照。 |
| `/api/cities/:cityId/shelter/heal` | 玩家、troops | 每兵種非負整數，合計大於零。耗四資源，原城傷兵進治療，零兵源。 |
| `/api/cities/:cityId/shelter/expand-slots` | 玩家 | 扣一份治療令，擴至三槽，延長 72 小時，超過 720 小時整份拒絕。 |
| `/api/quests/events/view-gold-field` | 玩家、targetId | 僅在開啟本人有效金幣野地詳情後送出。 |
| `/api/quests/:questId/claim` | 玩家、路徑 B01–B15、entrySource 為 quest-panel 或 quick-quest | 依世界當前版本領取，回傳 rewardSnapshot 與更新後的 snapshot.quests。 |
| `/api/heroes/state` | 玩家 | 依世界日鍵惰性建立十槽，回傳 `snapshot.command` 內的名冊、候選、邀請函數量及各城編隊。 |
| `/api/heroes/recruit` | 玩家、snapshotId、slotIndex（0～9） | 依鎖定報價入冊。過期回 `HERO_SNAPSHOT_EXPIRED`，須重新取得當期名單。已成立的重送保留原收據。 |
| `/api/heroes/refresh` | 玩家、snapshotId | 扣 1 張未過期的 `hero_invitation`，汰換整份名單。 |
| `/api/cities/:cityId/formations/create` | 玩家、heroId 或 null、troops | 以兵種 ID 對應非負整數人數，按兵種人口計容量。 |
| `/api/cities/:cityId/formations/:formationId/update` | 玩家、troops | 閒置隊整批新配置，缺省兵種為 0。帶隊異動回 `DISBAND_BEFORE_HERO_CHANGE`。 |
| `/api/cities/:cityId/formations/:formationId/disband` | 玩家 | 閒置隊全數退回原城，釋放英雄。異動以回傳的 `revision` 銜接下一單。 |
| `/api/cities/:cityId/training/enqueue` | 玩家、unitId、quantity | 扣本城四資源與兵源，回傳 batch 與快照。每設施 1 訓練＋4 等候。 |
| `/api/offline/delta` | 玩家、sinceRevision | 回傳目前快照、至多 50 筆事件、到期提示與 productionDue。以 nextRevision 續頁。 |
| `/api/offline/catch-up` | 玩家 | 依完成建築、駐軍糧耗及 GameClock 結算完整分鐘，回傳分錄、餘數及最新快照。 |

[授權介面](apps/server/src/admissions.ts) 只供可信伺服器呼叫。連線 Redis 後以 `createAdmissions(redis, clock)` 建立簽發端。訪客入口完成 IP 准入與 Turnstile 後呼叫 `guest`，轉綁入口完成供應商驗證後呼叫 `bind`，離線工作呼叫 `hibernate`。傳給對應路由的 X-Admission 限原世界、請求鍵、版號及該操作身分，有效 5 分鐘，可用 `revoke` 撤銷。服務未提供公開簽票路由，外部供應商及常駐工作未接入。正式代理部署需讓可信入口與 API 對請求來源 IP 有一致判定。

失效或撤銷的工作階段回 401，授權不符回 403。異動重送沿用同一請求鍵與內容，`committedRevision` 屬於原收據，`revision` 是鎖內核對的領主版號。若操作已提交但回應遺失，先以原請求重試。新版號衝突回 409 `STALE_REVISION` 及目前版號。用此版號搭配上次已同步的 sinceRevision 查差量後再送新意圖。工作階段及差量查詢遇到到期施工時，伺服器在鎖內結算並記錄獨立工程收據。客戶端先採納回傳的 revision 再續查。暫行門檻與覆寫方式見[決策紀錄](docs/governance/DECISION_LOG.md)。

## 工程門禁

`npm run check` 依序執行下表。`npm run test:db` 可單跑實機整合測試，使用獨立的隨機 schema 及請求鎖，結束時清理測試 schema。測試連線只接受本機回環位址，資料庫使用者需有建立 schema 的權限。

| 指令 | 檢查 |
|---|---|
| `npm run typecheck` | tsc 涵蓋共用型別、測試與 NodeNext 後端，vue-tsc 檢查前端和模板。 |
| `npm run lint` | ESLint 零警告，後端取時僅豁免 SystemGameClock 檔。 |
| `npm run deadcode` | Knip 掃描所有工作區、入口匯出與相依。 |
| `npm run test` | Vitest 驗證時鐘、UUIDv7、惰性結算、連線、健康路由、前端與正式包門禁，並實跑 Migration、八城隔離、鎖序、流水、回滾、重送及跨日領獎。 |
| `npm run build` | 產出 apps/server/dist 與 apps/client/dist。 |

正式建置後以 `npm start` 啟動後端。前端是獨立靜態站，部署時將同源的 `/health` 及玩家 `/api` 路徑轉送後端，內部工作路徑留給伺服器。開發伺服器內建轉送。

## 素材交付

[素材清單](packages/shared/src/assets/asset-manifest.json) 使用穩定 ID、版本、artTier、位元組數與 SHA-256。晨星城開局依 `morningstar.scene.opening` 取八棟配置，按地形、陰影、建築順序顯示。原始母圖及第一批定位檔保留於原型包，不作開局下載。替換素材時同步更新版本與雜湊，維持 ID 及無版本號檔名。
