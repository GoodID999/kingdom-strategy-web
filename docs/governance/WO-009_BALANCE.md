# WO-009 平衡母表盤點與交付規格

2026-12-16　依 [規則總綱](../specs/CANONICAL_RULES_SUMMARY.md) §3–20、§47、[資料契約](../specs/CANONICAL_DATA_CONTRACTS.md) §一至三、五、[首輪清單](../specs/首輪主線實機驗收清單.md) A1–A2、B01–B15 及 A08-1 核對。完整雜湊見 [本機清單](../../packages/shared/src/config/generated/local-acceptance-placeholder/config-manifest.json)。

## 現有交付

兩本 Excel 共 5 頁。以下按表格資料列計數，不含標題、表頭、說明及空列。已核對 14 筆，待補 45 筆。輸出只含核對資料，沒有從空白列生成候選、地圖或任何零值配置。

| 檔名 | 工作表 | 已核對 | 待補 | 已確認及缺口 |
|---|---|---:|---:|---|
| OI-PROGRESSION-001_正式A區落點_補件表.xlsx | 地圖與來源 | 6 | 7 | 本期 A 區局部、人口 22 起、同圖合法直線、首金 ≤6、四資源各 ≤8 且至少兩處 ≤7、攻守各至少一處、兩處備援、逐一遮蔽仍能配 5＋2。缺地圖 ID、版本、邊界、禁區、座標與距離單位、算法與取整。第七筆為交接缺口摘要。守軍模板與雙增產配對數值未交付。 |
| 同上 | 出生與野地落點 | 0 | 12 | 3 出生點、9 野地候選尚無有效資料。需點類別、點位 ID、所在圖 ID、X、Y、可用性、野地低階類型或模板、來源與狀態。 |
| 同上 | 占用資料 | 0 | 10 | 需所在圖 ID、對應點位 ID 或 X／Y、占用狀態與落點資格、類別、時點或版本、來源與狀態。兩種定位並存時須一致。 |
| OI-PROGRESSION-001_普通英雄候選_補件表.xlsx | 普通英雄候選 | 0 | 10 | 需候選設定 ID、正式級距 ID、正式模板 ID、金幣報價、Lv.1 有效攻防、帶兵容量、換算依據、來源與狀態。未核算不得抽取。 |
| 同上 | 級距與來源 | 8 | 6 | 十人名單，至少一位同時達到報價 ≤8,000、攻防各 ≥5、容量 ≥20。起始金幣 9,000。前鋒、守備、內政可重複。缺首招前各級距 ID、涵蓋等級、來源及狀態。 |

- 兩份補件保留原表頭及「已核對」「待補」狀態。核對內容按表頭分組，主鍵、點位引用、候選級距與數值交叉驗證。補件的 Lv.1 表示招募初值。未發現舊英雄等級上限、公會舊稱或強制偵查任務，也未發現已核對值與現行規格衝突。地圖門檻 22 不代表開局人口已核定。
- 已核對資料以 [補件 JSON](../../packages/shared/src/config/generated/supplements/72c2b69c7a1d148c133bca72d1c9c4050ae0a49a61438b2f7037aa02fa48502c.json) 保存，欄位順序對應原表頭扣除狀態欄。普通模板說明列的數值欄保留空值。地圖規則與敘述留作查核，未啟用正式 A 區落點分配。
- **已核定**　木 620、石 500、鐵 380、糧 720、金幣 9,000、兵源 32、八棟 Lv.1、施工 0／2、領主前三次升級門檻 50／110／180 及對應薪俸、廣場首級容量 32、週五 15:00、購買額度與價階、駐軍基準糧耗、治療槽規則、十格技能及 15 項主線順序與獎勵。
- **待製作人核定**　首城人口／容量暫用 22／36，領主 Lv.1、聲望 0、付費幣 0。木石鐵糧本機毛產每小時 240／160／120／340，容量 50,000／40,000／30,000／60,000，沿用 HUD 展示量級。兵種人口 1／1／2／1，無廣場容量 32、首級免費週補 8，英雄上限暫用 99。各級建築成本、工時、產率、倉容、人口與前置、訓練及治療量價、後續聲望薪俸、英雄成長、技能效果和候選權重需正式表。規格已列的政務廳 Lv.4 石材 480、避難所 Lv.1 工時 10 分鐘等已保留。未交付的候選池及級距為空，未給出的技能數值僅在本機以 0 驗結構。
- 本機設定集中在 [local-balance.ts](../../tools/local-balance.ts)，不依賴前端程式。產物 [p3-local-e517a6d3c99eab82.json](../../packages/shared/src/config/generated/local-acceptance-placeholder/p3-local-e517a6d3c99eab82.json) 只供驗收，`configProfile = local-acceptance-placeholder`。正式交付只接受 `release`，不可把本機檔改名當正式表。

## 正式 Excel 必交 15 頁

現有補件表不能取代下表。保留兩份補件，另交付一或多本標準 `.xlsx`，以下頁名全目錄各出現一次。第 1 列為大小寫相符的欄名，第 2 列起為資料。一欄一值，無合併、無公式，請在交付前計算後貼值。讀取器拒收公式，即使附有快取值。禁止重複欄、未知欄、缺欄、空字串、非有限數、字串型數字、錯誤儲存格或封存規則。

ID 為英數開頭的文字，可含英數、點、底線和連字號。數量／成本／人口／等級／時間為 Excel 數值型非負整數，等級、工時、兵種人口及權重須大於 0。食物倍率允許表列小數。時間 `15:00` 請設為文字。以點分隔的欄名原樣填入同一格。欄序可調整，等級按組從 1 連續遞增，累計聲望與經驗須嚴格遞增。

| 頁名 | 完整表頭 | 筆數與約束 |
|---|---|---|
| `opening` | `resources.wood, resources.stone, resources.iron, resources.food, gold, premium, renown, level, population, manpower, constructionSlots` | 1 列。符合首城資產與初始領主級距，施工 2 格。 |
| `slots` | `type, slotId, assetId, level` | 8 列。對應 [晨星城八建築](../../apps/client/public/assets/prototype/morningstar-castle/scene-assets-opening-eight.json) 的槽位與素材，類型唯一，等級 1。 |
| `lordLevels` | `level, renown, salary` | 每級一列。前四級累計聲望 0／50／110／180，薪俸 3000／3000／3000／3500。 |
| `buildings` | `type, level, hourly.wood, hourly.stone, hourly.iron, hourly.food, storage.wood, storage.stone, storage.iron, storage.food, populationCap, populationRequired, populationCost, cost.wood, cost.stone, cost.iron, cost.food, minutes, hallRequired, plazaRequired` | 每類每級一列。每小時毛產、各類倉容及人口上限是該完成等級的總效果。成本與工時為達到該級所需。兩項前置填等級或 0。政務廳、民房各 30 級，四種資源建築至少兩級。 |
| `units` | `id, facility, populationCost, trainCost.wood, trainCost.stone, trainCost.iron, trainCost.food, trainMinutes, healCost.wood, healCost.stone, healCost.iron, healCost.food, healMinutes` | 4 列。每名訓練與治療以分鐘、四資源記。兵種人口與城市繁榮人口分開。 |
| `food` | `perPopulationMinute, same.stationary, same.battle, same.march, cross.stationary, cross.battle, cross.march, shortagePercent` | 1 列。每人口每分鐘 1 糧，同圖 1／1.5／1.5，跨圖 1.5／2.5／2.5，缺糧戰力保留 10%。本單只結算駐軍。 |
| `manpower` | `weekday, time, withoutPlaza, firstBand, weeklyLimit, firstGold, nextGold` | 1 列。世界時區週五 5，時間 15:00。無廣場容量待核，價階 4／上限 8，單價 200／250。 |
| `plaza` | `level, capacity, freeWeekly` | 對應每級廣場 1 列。首級容量 32，週補不扣購買額度。 |
| `heroes` | `maxLevel, slots, roster, minimumQualified, maxGold, minAttack, minDefense, minCapacity` | 1 列。等級上限須大於 5，技能格 10，後六欄依「級距與來源」的數值核對。 |
| `growth` | `level, xp` | 至英雄上限每級一列。前四級經驗 0／120／260／450。 |
| `skills` | `family, tier, perLevel, percent` | 13 系列 × 初中高 1–3 共 39 列。每英雄等級的屬性增量和百分點分欄。 |
| `brackets` | `id, fromLevel, toLevel` | 每個普通英雄級距一列，等級起訖均含，引用領主等級。首招前 Lv.1、2 各需唯一適用級距。 |
| `candidates` | `id, template, bracket, gold, attack, defense, capacity, calculationVersion, source, weight` | 候選 ID 唯一，`bracket` 引用級距，`template` 為普通模板 ID，`source` 與換算版本填識別碼。起步報價 6000–11000，每級距至少一人同時合格。與已核對候選逐欄核對。 |
| `shelter` | `level, slots, expanded, hours, maxHours, manpower` | 1 列，依序 1／1／3／72／720／0。各兵種治療資源與分鐘見 `units`。 |
| `quests` | `id, objective, gold, renown, fieldRefresh` | 15 列，B01–B15 順排，金幣與聲望依首輪清單。B13 的個人野地刷新道具為 1，其餘 0。 |

### 識別對照

- 八棟開局依序可用 `town-hall, house, warehouse, granary, quarry, forge, lumberyard, farm`。其他建築為 `plaza, barracks, range, stable, shelter, seminary, tower, arena`。政務廳槽位為 `town-hall`，其餘為 `morningstar.<type>.01`。素材為 `morningstar.building.<type>.lv1`。
- 兵種與設施一一對應，步兵 `infantry → barracks`、弓兵 `archer → range`、騎兵 `cavalry → stable`、斥候 `scout → tower`。
- 技能依總綱 §20 順序使用 `formation, precision, charge, defense, dodge, trap, attack, guard, administration, command, infantry, archery, cavalry`。
- 主線依 B01–B15 使用 `buildPlaza, secondHouse, hall2, recruit, resource2, hall3, buildBarracks, deliverMain, buildTower, deliverScout, formTeam, viewGold, clearGold, garrison, dispatchAgain`。交付斥候與查看金幣野地為兩項獨立目標。查看不要求先派斥候。

## 轉檔與啟用

在具備當次唯讀授權的交付環節，於 01 根目錄執行下列正式命令。目錄須為工單指定白名單，不接受捷徑或連結檔。CLI 不會改動來源。

```powershell
npm run config:sync -- "C:\RYAN\AI_SLG\03-design-vault\excel-balance"
```

- WO-009 的唯讀授權只涵蓋當次盤點與轉檔。附加 `--local-acceptance` 僅適用現有補件，發現正式頁就會拒絕混用。日常開發、建置、測試及啟動均不執行轉檔。
- 一次轉檔先校驗整批，成功才在 `packages/shared/src/config/generated/release/` 寫入新版本 JSON、同版封存清單並原子切換 `config-manifest.json`。同內容重跑沿用原檔，同名內容不同拒寫。缺表時列出頁名並退出，既有版本不變。
- 版本為 `p3-<local|release>-<16 位十六進位摘要>`。摘要取自標準化規則、來源檔及工作表清冊與已核對補件。清單另含完整檔案 SHA-256 與每頁核對、待補筆數。
- 轉檔只發布 JSON，不寫世界資料庫。部署時將世界的 `config_version` 指向本次完整版本並重新啟動服務。每個服務程序讀取一份生效版本，未知世界版號拒絕套用。正式編譯入口和 `NODE_ENV=production` 均只允許正式檔，缺表或雜湊不符在監聽前失敗。已成立的收據仍依原事件回放。
- 本機可用 `npm run verify:hud` 在已安裝 Chrome、PostgreSQL 16、Redis 7 的環境重跑隔離驗收。畫面存於 `.cache/wo-009/`。僅用手動遊戲時鐘推進隔離世界，結束關閉瀏覽器、撤銷准入並移除臨時 schema。
