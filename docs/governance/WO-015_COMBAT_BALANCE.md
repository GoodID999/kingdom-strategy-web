# WO-015 戰鬥平衡母表 v2.0 交付契約

2026-12-19　依[總綱](../specs/CANONICAL_RULES_SUMMARY.md) §13、14、20、28、31–33 與[資料契約](../specs/CANONICAL_DATA_CONTRACTS.md) A1–A2。以下列值只示範格式，尚待正式交付。現行 `p3-release-d0a21cb995b19298` 原檔及清單維持不變。

## 填表與辨識

`KS_Balance_Master_v2.0.xlsx` 共 17 頁，另附既有兩本五頁補件。[WO-009](WO-009_BALANCE.md) 的 opening、slots、lordLevels、buildings、food、manpower、plaza、growth、skills、brackets、shelter、quests 共 12 頁沿用原欄。下列 3 頁擴充、2 頁新增。每頁第 1 列為英文表頭，點號是欄名的一部分。下方以 CSV 表示相鄰儲存格。內文 ID 是英數開頭的文字，只可再用英數、點、底線及連字號。整數限安全整數，比例和係數是有限 Excel 數值。拒收公式（含快取）、錯誤格、文字型數字、未取得、非有限值、舊公會稱呼、要求先偵察才能攻打的舊詞、未知或重複欄、缺值和斷鏈。

### units · 24 欄

```csv
id,facility,populationCost,trainCost.wood,trainCost.stone,trainCost.iron,trainCost.food,trainMinutes,healCost.wood,healCost.stone,healCost.iron,healCost.food,healMinutes,attack,defInfantry,defArcher,defCavalry,defMagic,speed,carry,siegeDamage,unitCategory,tier,unlockFacilityLevel
infantry,barracks,1,15,20,30,15,1,7,10,15,7,1,12,12,9,16,8,5,20,0,infantry,1,1
```

- id 唯一。前 13 欄沿用 WO-009，人口及分鐘正整數，成本非負整數。四個必備 ID infantry、archer、cavalry、scout 各對應同名 unitCategory，tier 和 unlockFacilityLevel 皆為 1。各類分別限 barracks、range、stable、tower。magic 和 siege 可用四設施之一。新階或分支另建 ID，tier 正整數，facility ＋ unlockFacilityLevel 正整數必須命中 buildings.type ＋ level。
- attack 正整數，scout 可為 0。四防、carry、siegeDamage 為非負整數，speed 為正數（格／分鐘）。四防按來襲類型取值。攻城與斥候暫按步兵通道，純斥候不得攻打。本期訓練、治療與編組仍限四個基礎 ID。

### heroes · 8 必填 ＋ 3 可選，candidates · 10 必填 ＋ 3 可選

```csv
maxLevel,slots,roster,minimumQualified,maxGold,minAttack,minDefense,minCapacity,rarity,exclusiveSkillId,equipmentSlots
60,10,10,1,8000,5,5,20,common,,8
```

```csv
id,template,bracket,gold,attack,defense,capacity,calculationVersion,source,weight,rarity,exclusiveSkillId,equipmentSlots
CAND_L1_01,ORD_VANGUARD_01,ORD_L1,6400,7,5,22,CALC_V1_0,KS_MASTER_V1_0,12,common,,8
```

必填型別、報價、資格交集、級距 FK 與權重依 WO-009。最後三欄兩頁可各自省略或留空。rarity 及 exclusiveSkillId 是保留 ID，equipmentSlots 是 0–8 整數。尚無專屬技目錄，不解析成普通 skills 或啟用裝備。skills 的 attack、guard、administration 僅 perLevel 為正整數，其餘系列僅 percent 為正整數，另一欄為 0。每系列 1–3 階各一列。

### combatRules · 38 欄，恰一列

```csv
maxRounds,segmentSeconds,deadlineOrder,theta,q,durationC,durationBeta,attackerSlots,defenderSlots,variancePercent,shortagePercent,woundPercent,woundReturn,woundRounding,attackerMin,attackerMax,defenderMin,defenderMax,defenseWeight.infantry,defenseWeight.archer,defenseWeight.cavalry,defenseWeight.magic,infantry.infantry,infantry.archer,infantry.cavalry,infantry.magic,archer.infantry,archer.archer,archer.cavalry,archer.magic,cavalry.infantry,cavalry.archer,cavalry.cavalry,cavalry.magic,magic.infantry,magic.archer,magic.cavalry,magic.magic
60,15,segmentFirst,0.55,2,1,0.5,50,50,12,10,80,onExit,lordUnitFloor,0,1,0,1,1,1,1,1,1,0.9,1.1,1,1.1,1,0.9,1,0.9,1.1,1,1,1,1,1,1
```

| 欄位 | 型別與檢核 |
|---|---|
| maxRounds、segmentSeconds、attackerSlots、defenderSlots | 正整數。每段一回合，秒數上限 28,800。雙方隊數分開鎖定。 |
| deadlineOrder | 文字段尾同刻順序，segmentFirst 先算最後一段，deadlineFirst 先判守住。未滿一整段不交鋒。 |
| theta、q | 0 < theta ≤ 1，q > 1。己損率為 theta × 敵力^q ／（己力^q ＋ 敵力^q）。 |
| durationC、durationBeta | c > 0、0 < β < 1。自開戰起 c × 累計入場人口^β 分鐘，限制 2–480 分，僅可延長。 |
| variancePercent、shortagePercent | 隨機幅度 0–99 整數百分點。缺糧保留百分點必須等於 food.shortagePercent（10）。 |
| woundPercent、woundReturn、woundRounding | 0–100 整數百分點，文字固定 onExit、lordUnitFloor。同場同領主同兵種累積小數，向下取整，隊伍退出即回所屬城。 |
| attackerMin、attackerMax、defenderMin、defenderMax | 各通道己方損失率上下限，0 ≤ Min ≤ Max ≤ 1。 |
| defenseWeight.*、四乘四矩陣 | 全為正數，1 是中性。前四欄依來襲類型乘守力。矩陣列為攻方類型、欄為守方類型，乘攻力。 |

### fieldTemplates · 17 欄

```csv
id,kind,level,variant,guardStyle,unitId,count,gold,resources.wood,resources.stone,resources.iron,resources.food,primaryPercent,secondaryResource,secondaryPercent,lifetimeMinutes,refillMinutes
goldFirst,gold,1,first,defense,infantry,9,300,0,0,0,0,0,none,0,120,5
goldRefill,gold,1,refill,defense,infantry,8,250,0,0,0,0,0,none,0,120,5
wood1,wood,1,standard,attack,archer,6,0,20,0,0,0,10,food,5,180,5
wood1,wood,1,standard,attack,infantry,4,0,20,0,0,0,10,food,5,180,5
```

- 每個公開守軍兵種一列，主鍵 id ＋ unitId，unitId 引用 units.id，count 正整數。同一 id 僅兵種與數量可異，掉落與增產按模板取一次。kind 必含 gold、wood、stone、iron、food，各自 level 自 1 連續。guardStyle 僅 attack 或 defense，低階資源群必含兩型，均只守點。
- variant 限 first、refill、standard。前二者限金幣 1 級且都必交，各模板分別合計 9、8 人，無斥候。gold、resources 四欄為非負整數。金幣野地 gold > 0，雙增產固定 0、none、0。資源野地限 standard，主資源是 kind，secondaryResource 為另一木石鐵糧 ID，兩增幅各 1–40 整數百分點。實際合計封頂與有效駐守另由後續交易判定。
- lifetimeMinutes 正整數。refillMinutes 固定 5，自回收起算，開圖重查與新 targetId 留後續。

## OI-PROGRESSION-001 補件

保留原中文表頭、已核對來源與狀態列。01 現有 14 列已核對，45 列待補由以下五頁組成。空白表、少列及待補列不增加已核對筆數。轉檔回報 areaPending、heroPending、areaReady、ready。只有 v2 完整通過地圖檢核才有 areaReady，另須英雄全數通過才有 ready。均不直接建立落點。

| 頁名 | 待補 | 已核對列填法 |
|---|---:|---|
| 地圖與來源 | 7 | 既有六條規則外，新增七個欄位名與文字值。地圖 ID、地圖版本填 ID。邊界填 `0,0,32,18`（左上含、右下不含），禁區填 `none` 或以直線符號分隔的 X,Y 格心。座標單位、距離單位均填 `cell`。算法與取整選 `euclidean.ceil`、`euclidean.floor`、`euclidean.exact`。 |
| 出生與野地落點 | 12 | 出生點 3、野地候選 9，ID 唯一，同一地圖，X、Y 非負整數且不重疊。本期可分配／可用填「可用」或「不可用」。出生點模板留空，野地填逗號分隔、不重複的 1 級 fieldTemplates.id，例如 `goldFirst,goldRefill,wood1,stone1,iron1,food1`。 |
| 占用資料 | 10 | 每點最多一筆，同圖填點位 ID 或一對 X、Y，並填須一致。資格「占用」或「可用」，另列類別、有效時點或版本及來源。未列點沿用點位可用性。 |
| 普通英雄候選 | 10 | candidates.id、bracket、template、gold、attack、defense、capacity 逐欄一致，另填換算依據與來源。 |
| 級距與來源 | 6 | 原八列之外，首招前情境唯一、正式級距 ID 引用 brackets.id，適用欄填範圍內等級數字或相同級距 ID，再填來源。 |

每個可用出生點都驗合法直線及現有占用，再逐一遮蔽一個候選。必能找到七個互異位置，首金 ≤6，木石鐵糧各 ≤8、至少兩處 ≤7，含攻型和守型。金幣備援優先 ≤6、最遠 8，資源備援同一格可承接四資源。禁區內與直線穿越禁格內部者排除。實際分配時仍須鎖內重查。

## 交付

沿用 WO-009 的 `npm run config:sync` 顯式來源白名單及一次性授權流程。本單只在 01 用記憶體工作簿呼叫同一編譯器。15 頁走 v1，出現任何戰鬥頁或 v2.0 標準檔名就要求完整 17 頁。v1 沿用原雜湊與版號，v2 為 `p4-release-<SHA-256 前 16 碼>`，規則、來源、補件及清單 status 均入摘要。驗證完成才封存及原子切換清單。啟動重驗內容與版號，無模擬回退。正式世界切版另案。伺服器從 registry.combat 取得完整 v2，從 registry.supplementStatus 核對補件。v1 兩者均缺，不能啟動戰鬥或正式 A 區。

## 交鋒與重播

伺服器使用 `@kingdom/shared/combat`。createBattleSession 接受已驗證配置、battleId、targetId、無號 32 位 battleSeed 及有序隊伍快照。指定 templateId 即由配置組成守方，其他戰鬥傳 defenders。世界、歸屬、供糧狀態、目標和出發資格由後續伺服器交易驗證。stepBattleSegment 可傳當下新版配置，未傳沿用該工作階段快照。injectReinforcement 在下次交鋒生效，resolveBattleToEnd 逐段呼叫相同結算。固定輸入、事件順序、配置及種子即可重現。

1. 依對面各隊各兵種健康人口占比分攤己方人口，再除以每兵人口。步弓騎分別用 formation／precision／charge、defense／dodge／trap、infantry／archery／cavalry。適用百分點與 command 相加。baseAttack、baseDefense 是未含本次技能的英雄值，與英雄等級乘 attack、guard 的 perLevel 相加，按存活人數分攤一次。避免把已含天生技的有效值重複代入。administration 不參戰。
2. 每通道依序抽攻、守兩次 Mulberry32，分別乘以 1 ＋ (2u − 1) × variancePercent ／ 100。缺糧時士兵與英雄均乘 0.1。代入上表損失公式後套各方上下限，雙方同段同時扣兵。雙力皆零時先取 0。整兵累計只補償浮點加總誤差，上限十億分之一人。各來源按占比分攤實損及餘數。轉傷餘數以整數百分點保留。超額來源不增計擊殺。
3. 既有守軍超額按傳入順序後備，額滿增援回 SIDE_FULL。先補位再判守軍耗盡。限時、回合耗盡未清場或同滅均守方勝。段尾同刻由 deadlineOrder 決定。供 WO-016 排程的時間皆為開戰後經過秒數，期限向上取整秒。
4. battleReport 輸出 BattleReportPayload。start、reinforcement、damage、loss、exit、woundReturn、outcome 依序播放，loss 的 wounded、dead 是本次增加量，survivors 是剩餘量，woundReturn 為退出總量，禁止重複加計。NPC 的城與領主欄用目標識別，不能寫入玩家帳本。城防 fortificationSummary 為 null。資源勝利回 awaitingGarrison 與兩項待生效增幅，實際入帳、駐守、權限過濾、寄送和收據另案。

## 獨立試算

```powershell
npm run combat:sim
npm run combat:sim -- --scenario waves --battles 1000 --seed 15 --json .cache/waves.json
npm run combat:sim -- --config .cache/balance-v2.json --scenario gold --battles 100
```

預設 sim-baseline 僅供工具和測試。--config 接受 01 內完整 v2 JSON（含 configVersion、rules 或直接傳規則），不切換清單。--json 單用寫 .cache/combat-sim.json，可指定新路徑，拒絕覆寫。每一情境預設 1,000 場，種子自 15 起依組遞增。結果含場數、攻勝率、平均段數、攻守全體與各兵種倖存／傷兵／陣亡比、守恆率及毫秒。每場按該方實際入場人頭計率後等權平均，未出場兵種不計該兵種分母。先逐段斷言，再覆核戰報；違反守恆時整批失敗。

| --scenario | 編制與對照 |
|---|---|
| gold | 步兵 9 攻首金模板。 |
| wood | 步兵 9 攻首筆木材 1 級模板。 |
| waves | 步兵 8 對 11，第 2、3、4 段前依序加入攻弓 5、守步 4、攻騎 8。已分勝負即止。 |
| four-defense | 攻方步、弓、騎、法各 9 人輪流對守步 9。相同種子各跑一次。自訂表無法師時只列已有三組。 |
| hero | 攻方步弓騎各 3 對守步 12，同種子同一 Lv.2 英雄比較空技能及十項初級技能（排除內政、防守術、陷阱術）。 |
| shortage | 各 9 步兵，同種子只切換攻方供糧。 |
