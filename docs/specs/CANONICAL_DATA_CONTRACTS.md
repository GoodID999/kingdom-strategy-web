# Kingdom Strategy Web ｜ 核心資料契約與驗收

**2026-12-13 · PC MVP · 版本 1**　[規則總綱](CANONICAL_RULES_SUMMARY.md) · [試算配置](P0_CONFIG_SCHEMA_DRAFT.json) · [實機勾選本](./首輪主線實機驗收清單.md)

依第 120 批、第 121～127 批核可及介面確認截至第五批第 01 次的明示變更整併。玩家可觀察結果與限定範圍沿用批准內容。下列英文命名、儲存形態、索引、鎖順序及同步方式是落地提案，可等價替換。正式部署、帳號入口、付款供應商及效能門檻仍待選定。

## 一、識別與資料邊界

- 所有 Id 為不透明字串。表內「鍵」左側為主識別，多欄以 ＋ 表示複合鍵。關聯必須屬同一世界，領主私有資料還須核對歸屬。角色由伺服器依工作階段推導。座標、姓名、畫面序號、動畫位置均不得充當交易或實體身分。
- 伺服器為時間、資格、資產、規則、亂數結果及進度的唯一寫入方。客戶端可保存顯示快取及待查請求識別。時間欄位 At 採 UTC 時點，輸出 RFC 3339，日週期按 Asia/Taipei 切分，期限採起含迄不含。倒數由 serverNow 和 endsAt 計算。
- 每份可寫狀態帶 worldId、revision（遞增整數）、updatedAt。規則快照帶 configVersion。Id? 容許空值。數量、等級、次數、金幣採非負整數，signedDelta 可正負。時間長度明記單位。資源、糧耗、經驗、戰損進位前以固定精度保存，精度及未決取整 [CONFIG_PARAM]。保留明確零值，不以空值代零。
- 四資源鍵固定為 wood、stone、iron、food。部隊明細為 unitTypeId 與 count 配對，同一容器每兵種唯一。單位人口 populationCost 和城市繁榮 population 分欄。所有配置引用按版本解析，已提交的報價、獎勵及戰報使用當時快照。

### 靜態配置與補件對照

[試算 Schema](P0_CONFIG_SCHEMA_DRAFT.json) 以 examples[0] 作輸入範例。x-config-params 列出 [CONFIG_PARAM]，試算版固定禁止發布。

|來源|對應表與鍵|匯入檢核|
|---|---|---|
|[正式 A 區落點](../policies/OI-PROGRESSION-001_正式A區落點_補件表.xlsx)|areaA.mapId ＋ mapVersion ＋ cellId|地圖與來源提供邊界、禁區、距離單位與取整。出生點對 origin，野地候選對 cells，點類型轉 gold 及 allowedResources。占用依點位或同版座標解析至 occupancy，保留類別、阻擋狀態與版本。|
|[普通英雄候選](../policies/OI-PROGRESSION-001_普通英雄候選_補件表.xlsx)|heroes.brackets[].bracketId ＋ rows[].candidateConfigId|模板識別 templateId，報價 quoteGold，等級 1 有效攻防 effectiveAttack、effectiveDefense，容量 capacity。換算依據連 calculationVersion，來源連 sourceId。未核算的列不得抽取。|
|[開局八建築](../assets/morningstar-castle/scene-assets-opening-eight.json)|buildings[].slotId ＋ assetId|sceneAnchorPx 依 x、y 對 anchorPx。貼圖、陰影及繪製次序以城景清單為準。|
|兵種、戰鬥及規則|configVersion ＋ unitTypeId 或 rulesVersion|版本鎖定費率、兵種人口、交鋒參數、精度與取整。按戰鬥事件保存當次配置版本。|

## 二、玩家、城市與生產

|實體與鍵|必要關聯及狀態欄位|約束與狀態轉換|
|---|---|---|
|Account accountId ／ Session sessionId|accountId、providerSubject、expiresAt、revokedAt?|伺服器驗證並綁定可操作角色，只傳授權範圍。|
|World worldId ／ Faction factionId|mode、allowPlayerHostility、epoch、serverNow、configVersion、enabledRegions|PvE 關閉直接及間接敵對。所有路由同查 [世界政策](../policies/server-policy.json)。|
|Lord lordId|accountId、worldId、factionId、mainCityId、level、renown、rankId、freeSkillPoints、tutorialStep、dailyUnlockedAt?|世界內隔離。開局授予與正式操作分源。|
|Wallet lordId ＋ currencyId ／ Ledger entryId|balance、sourceEventId、lineNo、signedDelta、balanceAfter、effectiveAt|每來源每分錄一次。金幣、魔晶、公會幣分帳，各城引用同一領主餘額。|
|LordSkill lordId ＋ skillId ／ Salary lordId ＋ dayId|level、spentPoints ／ claimedAt、lordLevelAtClaim、gold、entryId|技能與薪俸獨立，日切只開新期。|
|City cityId|lordId、mapId、cellId、name、isMain、population、capacity、governorHeroId?、status|首城八個已完成實例。施工人口與訓練兵源分帳。|
|Stock cityId ＋ resourceId|amount、capacity、protectedAmount、baseRate、bonusSources、carry、settledThrough、foodDebt|按分鐘一次，糧債另記。倉滿阻止自然增量。按來源判斷溢出。|
|Building buildingId|cityId、slotId、buildingTypeId、assetId、completedLevel、activeJobId?|城與槽位唯一。施工時保留原完成等級，首建未完成不供功能。|
|Job jobId|kind、cityId、facilityId、targetId、targetLevel、status、costSnapshot、paidEventId、queuedAt、startedAt?、endsAt?、finishedEventId?|建造、研究、訓練及治療共用時間語意。waiting → running → completed。僅訓練可等候。|
|Research cityId ＋ techId|facilityId、completedLevel、jobId?|每設施一件。在完成事件更新效果。|
|Manpower cityId ／ Purchase cityId ＋ weekId|stock、capacity、freeWeekly、lastRefillWeek ／ purchased、priceBands、purchaseId、amount、totalGold|週五 15:00 切週，已購數與餘額鎖在同筆交易。免費補與購買分別計。|
|TimedEffect effectId|ownerId、cityId?、itemId、kind、beginsAt、endsAt、sourceEventId|建造與治療各自計時。到期不刪在途工作。|
|Inventory stackId ／ Item itemId|lordId、itemTypeId、quality、specId、tradeable、expiresAt?、quantity、boundToId?|分堆鍵含到期及交易資格。使用與生效一併提交。|
|ShopOffer offerId ／ Limit lordId ＋ shopId ＋ productId ＋ weekId|price、currencyId、maxCount、purchased、unlockRuleId|按商店、商品與期別隔離。|

## 三、英雄、兵種與編隊

|實體與鍵|必要關聯及狀態欄位|約束與狀態轉換|
|---|---|---|
|Roster rosterId|lordId、dayId、generation、bracketId、generatedAt、refreshCause、status|每名領主一份現行快照。日切或邀請函生成新的十槽。|
|Candidate candidateId|rosterId、slot、candidateConfigId、templateId、quoteGold、effectiveAttack、effectiveDefense、capacity、innateSkills、status、heroId?|available → hired 或 expired。招募當下重驗所屬快照，已招槽留空。資格需同一人同時滿足。|
|Hero heroId|lordId、templateId、sourceId、quality、level、xp、talent、growth、allocatedStats、freePoints、command、capacity、role、teamId?、cityId?|角色任職、帶隊與閒置依資格互斥。派出前重查可用性。|
|HeroSkill heroId ＋ slot|skillId、familyId、source、level、quality、learnedAt|十槽，來源保留。入戰時鎖定適用效果。|
|Encounter lordId ＋ namedHeroId|affinity、lastTalkDay、giftBlockedUntil?、persuasionCount、guaranteed、acquiredHeroId?|每日交談人數另按領主與日期累計。|
|UnitType unitTypeId|factionId、classId、facilityTypeId、populationCost、speed、trainCost、trainMinutes、healCost、healMinutes、attack、defenseByClass|靜態表，數值及版本見 P0 草案。|
|TroopPool cityId ＋ unitTypeId|standby、wounded、inTreatment、supplyCityId|各池分開守恆，編隊健康兵另存。待治兵不足就整筆拒絕。|
|Training jobId ／ Treatment jobId|facilityId、queueOrder?、slot?、units、resourceCost、manpowerCost、duration、deliveredAt?|訓練一進行加四等待。治療單批可混選，兵源成本為零。預設一格，擴充共三格。完工將各兵種移至原城待命池，釋出可重用槽位。|
|Team teamId ／ TeamUnit teamId ＋ unitTypeId|lordId、homeCityId、heroId?、capacity、supplyCityId、status、currentTripId? ／ healthyCount|home、outbound、fighting、garrisoned、returning。全滅保留原隊與英雄綁定，直接回可接收城，不建立一般返程。英雄綁定至解散。|
|FormationDraft draftId|teamId?、cityId、heroId?、baseRevision、proposedUnits|前端草稿。儲存重驗原編制、兵池、容量、同城及狀態，原兵數加回後整批扣新值。離開未儲存不寫兵池。|

## 四、地圖、行軍、戰鬥及報告

|實體與鍵|必要關聯及狀態欄位|約束與狀態轉換|
|---|---|---|
|Map mapId ／ Cell cellId|regionId、mapId、x、y、terrainId、roadIds、open、occupiedById?、occupancyVersion|座標只定位格子。分配出生點與落地占用使用同一現況。|
|Vision lordId ＋ cellId|visible、sourceIds、observedAt、lastSnapshot、visibilityVersion|僅送可見欄位。離開視野沿用末次觀測。|
|Field fieldId|ownerLordId、originCityId、cellId、templateId、kind、tier、spawnedAt、expiresAt、occupiedAt?、holdUntil?、guardSnapshot、status|available、engaged、held、vacant、retired。補位產生全新身分。開戰成立後依戰鬥結算。|
|Spawn spawnEventId ／ Vacancy vacancyId|lordId、cityId、fieldId、channel、committedAt ／ previousFieldId、retiredAt、eligibleAt、filledById?|成功生成才記額度，補位搶占同格重查，時間與配額保留在伺服器。|
|Benefit benefitId|fieldId、beneficiaryCityId、garrisonTeamIds、resourcePair、rates、active、expiresAt|有效來源限一城。兩項同開同停。城滿額時保留駐守，玩家確認替換才切來源。|
|Order orderId ／ Trip tripId|teamId、orderType、originCityId、targetFieldId、targetCellId、targetVersion、departedAt、arrivesAt、returnStartedAt?、returnsAt?、phase、invalidReason?、closedAt?|每隊僅一趟有效行程。抵達重驗原點。失效則自抵達位置返原城，返程不可編輯，收隊只清該趟綁定。|
|Battle battleId|targetId、startedAt、deadlineAt、enteredPopulation、segmentNo、rulesVersion、status、outcome、settledAt?|進行、勝、敗。期限、增援及提前結束依第 28 章。|
|Participant battleId ＋ teamId|side、enteredAt、exitedAt?、reserve、heroSnapshot、troopsAtEntry、foodFactor、losses、survivors|備戰、入場、退出、結算。入場前不分配傷害。|
|Segment battleId ＋ segmentNo ／ LossShare|effectiveAt、sourceTeamId、targetTeamId、unitTypeId、assignedPopulation、power、lossCarry、sourceShare、woundCarry|整兵餘數按隊與兵種，轉傷餘數按同場領主及兵種。來源貢獻可追溯。|
|Settlement settlementId|battleId、lordId、teamId?、result、kills、wounded、dead、heroXp、lootGrantId?、resolvedAt|隊伍退出時結算兵損及傷兵。合格通關時戰利、戰報與任務進度一起可見。|
|ScoutEvent scoutEventId|orderId、targetId、participants、effectiveStrength、detected、actualLosses、wounded、contribution、intelSnapshot|單次取整並按固定排序分攤，各隊傷兵回應接收城。|
|Report reportId ／ Mail mailId|battleId?、orderId、recipientLordId、type、summarySnapshot、ownTeams、visibleEquipment、loot、createdAt、readAt?|按人保存戰報或偵察報告。讀信只改已讀。返城不再派發戰利。|

## 五、任務、收據與防重送

|實體與鍵|必要關聯及狀態欄位|唯一性|
|---|---|---|
|Quest questInstanceId|lordId、questDefId、chainId、ordinal、periodId?、status、progress、required、acceptedAt?、achievedAt?、sourceEventIds、rewardSnapshot、claimedAt?|locked → active → claimable → claimed。常設已完成保留版本。日常獨立按期，未完成到期為 expired，已達標仍可領。|
|Progress questInstanceId ＋ sourceEventId|objectiveId、delta、effectiveAt、qualifies|同一成果可供不同任務各認一次。同任務不重複累加。|
|RewardGrant grantId|lordId、sourceType、sourceInstanceId、entitlementId、items、entryIds、grantedAt|唯一鍵為世界、領主、來源類別、來源實例、應得獎項。整包獎勵一次，入口不入鍵。|
|Operation requestId|worldId、lordId、kind、payloadHash、expectedRevision、state、resultCode、resultSnapshot、effectIds、committedRevision、committedAt?|世界與領主內請求鍵唯一，綁定操作及正規化內容。|
|AutoEvent eventId|kind、entityId、occurrence、effectiveAt、processedAt、result、effectIds|同一工作完工、同趟抵達或收隊、同場分段、同週補給各有固定事件鍵。|
|Notification messageId|eventId、recipientId、type、deliveryState|通知以事件與收件人去重，投遞失敗只補通知。|

1. **查詢既有結果**　先驗身分及世界，再查請求。相同鍵配不同內容拒絕。已提交的同內容請求即使跨日、改版、目標消失或開始下一趟，仍回原收據及最新狀態，禁止把舊快照覆回新狀態。
2. **鎖定及重驗**　可用資料庫交易搭配固定順序列鎖或版本條件更新。對此次涉及的格子、城市、資產、隊伍、任務及應得獎項按穩定鍵排序。鎖內重讀收據，處理已到期事件，再驗版本、目標身分、資格、容量及價格。未明定的同刻先後需另核。
3. **原子提交**　效果、分錄、事件、更新狀態及結果同成同敗。逾時不推定失敗。唯一鍵衝突重讀既有結果。操作鍵防同筆重送，應得獎項唯一鍵另防兩個入口以不同請求同領。自動結算重跑沿原事件鍵。
4. **斷線恢復**　committed 取收據並同步兩入口。pending 鎖定相關動作且只查結果。確認未成立且可重試才以原鍵原內容重新驗證。rejected 回原因及最新狀態。更改隊伍、目標、數量或條件需另建操作。
5. **首勝與手領**　戰利來源使用 battleId，首通手領使用 questInstanceId。第 13 項通關可領，兩入口回同一份結果。成功才切下一節。D4 另以兩個入口同時送出不同 requestId，驗證一筆完整任務獎勵與同一 grantId。日常開放另看勝隊返城事件。第 15 項依增產成立後的新出發事件判定。

## 六、後續擴充的識別保留

下列為後續邊界，依總綱分期啟用。各項仍需歸屬、版本、事件及交易紀錄。

|系統|實體識別及狀態|
|---|---|
|英雄任務、裝備|missionId、orderPoolId、stage、temporaryUnits、pursuitChoice、remainingOrders。equipmentId、ownerId、slot、quality、stars、setId、affixes、equippedHeroId?、pendingReforgeId?。|
|城防、分城、保護|villageId、terrainId、governorId、controlId、controllerLordId、wallHp、burnProgress、relocationId、remainingHealTime、protectionId、startsAt、endsAt、cooldownUntil。|
|公會、奇蹟、王國|guildId、memberId、role、applicationId、diplomacyId、fundBalance、guildTechId、weeklyQuestId、periodId、memberClaimId、wonderId、occupation、controllerGuildId、cardId、kingdomId、rulingGuildId、vassalGuildId。|
|運輸與交易|shipmentId、senderCityId、receiverCityId、cargo、capacityReserved、phase、deliveredAt?、returnId?。listingId、sellerId、buyerId?、price、fee、escrowId、settledAt?、pickupId、remainingQuantity。|
|活動、付款與社交|activityId、periodId、drawId、poolVersion、paymentId、providerOrderId、verifiedAt、entitlementId、subscriptionId、refundId、friendshipId、channelId、messageId、rankingId、snapshotAt。|

<a id="observability"></a>

## 七、同步與觀測

- 世界地圖依目前視窗和授權區域分塊。地形及美術依版本快取，動態物件依識別、修訂及刪除標記增量更新。版本斷層僅重取受影響視窗。回應須過濾個人野地及情報，不發送尚未公開的生成條件。
- 介面以權威時間推算倒數，事件或重連再校正。只載入當前內容，限制預載及長連線快取。參照 [交付政策](../policies/delivery-policy.json)。
- 觀測欄位採 eventId、requestId、kind、occurredAt、configVersion、resultCode、latencyMs、revision、bytesSent。遠端收集預設關閉。驗收可留去識別化收據、輸入、前後差額及可重現步驟，排除憑證及私人訊息。

## 八、41 項驗收規則

41 項實機驗證結果見[實機勾選本](./首輪主線實機驗收清單.md)，A 3 項、B 15 項、C 11 項、D 8 項、E 4 項。B 前綴對應主線序號，E 依原清單順序編碼。步兵與弓兵分別跑完整條路，保留第 180 分鐘觀測及後續至第 15 項的證據。試算和正式結果分開記錄。

### A　建立領地與起點

- [ ] **A1 首次進城**　由正常入口新建領地，落在本期 A 區可分配的合法座標，進入晨星城主城。核對開局八座各 Lv.1，政務廳、民房、倉庫、糧倉、採石場、鍛冶場、伐木場、農田。起始木／石／鐵／糧為 620／500／380／720，金幣 9,000，兵源 32。城市人口試算 22／36，施工 0／2。英雄名冊及部隊起初為空。開局自動承接「建成城市廣場 Lv.1」。關閉教學提示後，從任務窗仍可定位、推進和領獎。依 AC-01、PROG-23～26、33、36、51，及第 114 批。

- [ ] **A2 野地資料與占用**　依第 121～122 批檢查人口門檻 22、同圖合法落點與邊界。正常分配及逐一占用單個合法候選點後，仍須滿足首金距離 ≤6、木石鐵糧各一且距離 ≤8、至少兩處資源 ≤7，以及互異的金幣、資源備援。金幣備援優先 ≤6、最遠 8，資源備援可承接任一合法資源。分配前重查實際占用，排除未通過的出生點。已建城補缺保留既有野地，共用落點依首勝前的金幣優先規則分配。覆核首批資源攻型、防型及各自守軍模板，NPC 只守點。依 25-18～27、第 112、113、121、122 批。

- [ ] **A3 入口與任務狀態**　左下訊息區上方只追蹤一項主線。點未完成導引前往目標，點施工中的導引定位原工程，點綠色可領取導引直接手領，成功後留在原場景並切換下一項。右下「任務」打開完整任務窗，有待領主線時預選該項，獎勵與領取鍵同在右側。任務金點依實際可領待辦，戰報未讀使用信件標記。兩處顯示取同一份進度。依 47-10、PROG-36～37、41～44。

### B　主線 01～15

逐節驗「定位、操作、達標、手領、切換下一項」。數量依金幣／聲望排列，道具另列。獎勵的名稱及用途只出現在圖示說明中。

- [ ] **B01 建成城市廣場 Lv.1**　點導引開原槽位的置中詳情，標「建成 Lv.1」。核對四資源、工時、前置與施工名額。「城市人口」旁顯示與 HUD 一致的人形圖示。確認開工扣費並回城景，左上及地圖更新施工、進度條和倒數。完工換成廣場並釋出名額，手領後切民房 02。　**獎勵 40／2**

- [ ] **B02 建成第二座民房 Lv.1**　點導引開固定 02 號槽位。政務廳已達 Lv.1 即可依資源及施工名額建造，檢查民房免人口門檻與剩餘人口額度限制。完工增加容量，手領後切政務廳 Lv.2。　**獎勵 20／1**

- [ ] **B03 政務廳升至 Lv.2**　導引開既有政務廳的置中詳情，顯示「Lv.1 → Lv.2」。按人口門檻、剩餘容量、四資源和施工名額處理。完工更新地圖等級，手領後切首次招募普通英雄。　**獎勵 40／2**

- [ ] **B04 首次招募普通英雄**　任務導引直達普通招募。另從常駐「英雄」驗預設「我的英雄」，可切普通招募。刷新後完整十人名單在單窗左欄，右欄預覽同一人的有效攻防、有效內政、統帥、容量及技能。核對報價與執行資格，成功後同窗回名單、候選留空、短暫成功提示，HUD 與名冊只更新一次。入冊後首招才可領，手領後切資源建築 Lv.2。　**獎勵 200／10**

- [ ] **B05 任一資源建築升至 Lv.2**　導引預設伐木場。驗伐木場、採石場、鍛冶場或農田的合法 Lv.2 完工都能觸發同一節獎勵。施工中帶到實際工程。手領後切政務廳 Lv.3。　**獎勵 20／1**

- [ ] **B06 政務廳升至 Lv.3**　開「Lv.2 → Lv.3」詳情。缺人口、容量、四資源或施工名額時照實提示，符合才開工。完工地圖顯示 Lv.3，手領後切步兵營地。　**獎勵 40／2**

- [ ] **B07 建成步兵營地 Lv.1**　政務廳 Lv.3＋城市廣場 Lv.1 後，導引開步兵營地槽位。步兵營地完工才達標。弓兵靶場依原資格開放建造，單獨完工時此節維持原進度。手領後切首批主戰兵。　**獎勵 40／2**

- [ ] **B08 首批主戰兵整批交付**　由導引開右側軍營對應分頁，已有合格批次可定位等候或訓練列。兩者均可招且沒有在途批次時預選侍從步兵。侍從步兵或魔龍弓箭兵任一合法批次整批進主城待命兵池才達標。兩種前後交付只認同一節。手領後切間諜塔樓。　**獎勵 200／10**

- [ ] **B09 建成間諜塔樓 Lv.1**　導引開塔樓槽位，核對政務廳 Lv.3＋城市廣場 Lv.1。完工後軍營解鎖斥候，手領後切首批斥候。　**獎勵 40／4**

- [ ] **B10 首批斥候整批交付**　軍營開「偵察兵」並預選斥候，已有批次時可查看進度。整批交付主城待命兵池才可領，手領後切「完成第一次編隊」。　**獎勵 40／4**

- [ ] **B11 完成第一次編隊**　導引開右下「部隊」的主城編隊視窗。從可用英雄或「無英雄」建立合法新隊，確認後左欄新增，待命兵池按實際編入更新，成功提示淡出。主戰隊、純斥候隊及無英雄隊依原資格均可。草稿、無效或未成功儲存皆維持未完成。手領後切查看金幣野地。　**獎勵 20／2**

- [ ] **B12 首次查看金幣野地**　點導引定位並打開有效的本人金幣野地詳情，手動從地圖打開也可。詳情完整開啟即達標。顯示數字等級、剩餘時間、公開守軍的兵種圖／名稱／類型／數量、可獲得金幣及「攻擊」。本項毋須派斥候。手領後優先導回剛查看且仍有效的金幣野地。　**獎勵 100／10**

- [ ] **B13 首次通關金幣野地**　由世界地圖詳情按「攻擊」，選合法主戰隊並確認。守軍清除且至少一支合格己方隊伍有存活士兵，通關結算即入帳金幣、回收野地並寄戰報。第 13 項達標立即可領。分別在返程中及收隊後透過任務頁或快速導引手領，再接資源野地。日常開放時點沿 PROG-49 單獨核驗。　**獎勵 300／20 ＋個人野地刷新道具 ×1**

- [ ] **B14 資源野地有效駐守增產**　點導引直開合法資源野地詳情，核對公開 NPC 守軍、預期增產、剩餘時間及「攻占並駐守」。合法派隊、攻占並有效駐守，指定受益城兩項配置加成實際生效時才可領。手領後切「再次派遣主戰部隊」。　**獎勵 200／20**

- [ ] **B15 再次合法派遣主戰部隊**　在第 14 項增產成立之後，用含健康可作戰士兵的合格主戰隊，從世界地圖對有效目標實際出發。送出成功且已出發時即轉可領。用任務窗或導引分別驗最後一次手領，主線 15／15，任務窗保留最後一項的已領取明細，左下主線導引收起。關窗後左下訊息區照常顯示。　**獎勵 200／10**

### C　分支與共用狀態

- [ ] **C1 提前作業與跨來源領獎**　廣場領獎前先在 02 建民房，分別驗領完廣場時民房仍在施工及已完工。前者顯示正確剩餘時間，後者直接可領。另跑開局已招募、先交付主戰兵或斥候、提前合法編隊、手動先開金幣野地詳情、先首勝通關、先形成有效增產。前一項已領後按合法成果回認，當前節仍手領。初始贈送、無效成果及錯誤目標維持原進度。相同成果符合支線或日常時各自認列，各任務只領一次。

- [ ] **C2 建造前置及面板同步**　在同一工程各看未開工、施工、完工。分別用資源不足、城市人口或容量不足、施工滿額檢查詳情停用與可行條件。滿額時維持現有工程，無額外扣款。合法提交才扣四資源，左上施工、地圖進度、導引取同一筆。完工等級與名額立即更新，左上提示 10 秒。無其他工程則回「目前無施工」，新工程開工即顯示進度。

- [ ] **C3 十人名單與招募資格**　以「初抽已有合格者／初抽零合格者」測生成。前者原樣，後者從同級距合法池只補一格。同一人須同時符合報價 ≤8,000、有效攻防各 ≥5、容量 ≥20。驗起步及首招前可達級距、當日升級不改原快照、刷新後依當下級距，招走後原候選空缺維持至合法刷新。候選不合資格可檢視。PC 餘額在 HUD。金幣不足報價紅字，最終確認停用，按桌面新版的短原因顯示。十格技能含先天與後天總數，點已持有圖示查看詳情。送出失敗或未成立時資產、名冊和任務進度維持原值。

- [ ] **C4 弓兵替代與佇列**　先蓋弓兵靶場並讓弓兵交付，驗第 7 項仍等步兵營地完工，第 8 項之後回認弓兵。另驗預設步兵路線。軍營數量鍵靠招募鍵，所需時間、所需兵源、可用兵源、四資源可同區閱讀。合法提交即扣資源與兵源。兩種佇列皆有兵種圖、數量及進度條，時間欄在等候時顯示所需時間、開訓後顯示剩餘時間。測同建築第 1 筆訓練及最多 4 筆等候，前批交付後下一批自動開訓，資源及兵源維持提交後的值。兵源不足提示在招募鍵上方。

- [ ] **C5 編隊容量、存檔和可操作性**　驗有／無英雄、容量剛滿／超限及同一士兵或英雄再次被配置。已編隊英雄頭像對應其隊伍，未編隊可用英雄進新隊草稿。行軍、返程、駐守或交戰中的隊伍唯讀，返城且收隊完成才可合法整編。切隊有草稿時分別驗儲存、放棄及繼續。只在成功儲存時改兵池或任務。MVP 邊界沿已核可的個別編隊及解散。

- [ ] **C6 野地查看與共用選隊**　懸停僅看簡易資訊，使用數字等級及「剩餘時間」，金幣野地的懸停不認列第 12 項。點目標才開詳情。選隊與逐隊撤軍共用可捲動單選列，超過一頁也可選到最末列，選中亮框及單選標記保留。列內有頭像、名稱與類型或「無英雄」、最多五種兵種圖與數量及容量。派遣只列合格隊伍，合格數為零時顯示「目前沒有可派遣的部隊」並停用確認。以單隊駐守、多隊駐守和混合狀態覆核同一句。受益城與「首個抵達」依適用的指令顯示。四支仍在外時，可另派合格第五隊，個別資格照常。

- [ ] **C7 首戰失敗與恢復**　驗清光守軍但無合格存活士兵、主動撤回、戰敗及未達通關資格時，第 13 項維持未完成，戰利金幣與日常維持原資格。有效期內按既有規則重試，核對傷兵、死亡、健康兵分流。走一條補招或治療後可再派的恢復路線。補招扣兵源，治療回到原兵種。缺糧分支比較欠糧、庫存恰零及恢復為正後再出發，依實際供糧城與欠額檢查攻防。

- [ ] **C8 沒有合法目標、途中到期與同座標補位**　第 12 項已達標而原點消失時，第 13 項導往另一處有效本人金幣野地，無合法點時沿生成條件等候。補位自實際回收滿 5 分鐘才檢查，另驗金幣生成滾動 12 小時 2 筆，以及開圖有合法落點才實際生成。到期前已合法開戰照常結算。同刻抵達先判到期，失效在途隊伍於抵達重驗時返原出發城。已佔領資源野地消失時，赴援隊伍同樣依確認結果返城。補位後即使座標相同，舊指令仍指向原點，新點須另派。查看、在途、失敗重試均沿原有效期。

- [ ] **C9 增產、逐隊撤軍、到期及已滿競態**　資源野地未攻占、只有去程、無有效駐軍或增產未生效時，第 14 項維持未完成。以同地多隊、撤一隊、撤空逐一驗，仍有有效駐軍時加成持續，最後有效隊撤回立即停止兩項增產並釋出一處來源，原佔領倒數繼續。期滿停止增產、釋出來源並返城。再派駐守在抵達時重查，有空位恢復兩項。若途中填滿則駐守可成立，顯示「增產未啟用」，三處舊來源維持。點受益城目前城別、選滿額主城後進來源替換，取消保留原配置，確認後才生效。首輪單城驗主城替換。多城切換屬另案。全程確認 NPC 只守點。

- [ ] **C10 再派認列及兩種隊伍供給**　有其他合格主戰隊時，讓原隊繼續駐守並派出另一隊。只有駐守隊則驗共用空狀態，依原流程撤回、收隊、整編或等待其他合格隊伍後再派。只有斥候、出發前取消、確認失敗、出發早於本次增產達標均維持未完成。有效增產後、手領第 14 項前已合法出發，領完第 14 項後可立即回認。第 15 項於實際出發認列，無須等抵達或戰鬥結算。

- [ ] **C11 收尾兩個入口**　從同一個第 15 項待領存檔分別用任務窗及左下導引領取。結果未確認時維持當前任務並鎖重複提交。成功後共用一次獎勵結果並顯示短暫提示。任務窗重開仍可查最後一項已領明細。左下只收起主線導引，支線及日常依各自資格保留，任務金點按其他實際待領事項判定。

### D　離線、日切及重送

- [ ] **D1 派遣一次**　同一筆合法指令只有一趟行程，去程、抵達及任務事件各一。按各隊資格驗行程及隊伍狀態。

- [ ] **D2 扣款及入冊一次**　用獨立第 127 批情境，起始 9,000 金幣、未領薪俸與主線前置獎勵，H3 扣 8,000 後餘 1,000，名冊新增一名。重送及重登金額和名冊一致。

- [ ] **D3 自動收隊一次**　在首勝或失效折返的返程中重登，抵達原出發城只收隊一次。保留原編組、英雄與存活士兵，狀態可恢復編輯。舊趟結果重讀後不影響新趟。

- [ ] **D4 領獎一次**　金幣野地在合格通關時自動入帳一次。第 13 項由任務頁「領取」或左下完成導引直接手領，以同一待領存檔分兩組驗證雙向交叉領取。第一組先由任務頁送出，再點左下快速導引。第二組先由左下快速導引送出，再於任務頁操作。兩組皆在結果確認中、確認成功後，以及重登後核對另一入口。確認中不可另送，成功後兩處同步，整份獎勵合計只增加金幣 300、聲望 20、刷新道具 1 份。驗返程或收隊領取、未讀戰報、重登及連點。分別從兩個入口送出後斷線，驗已領取、確認中阻擋重複送單、未成立可用原請求安全重試。收隊不再次入帳。第 15 項跨導引、任務窗及重登只領一次。對照領前、已提交回覆遺失與領後，最後顯示 15／15 及已領取明細。

- [ ] **D5 離線中完工或結算**　分別在施工、訓練、主戰或返程中離線，於事件前／後重登。核對資源、施工／待命兵池、健康兵與傷兵、任務、戰報及 HUD。已支付的等待批次補算交付時沿原扣款。遊戲內時間依對照樣本，查每個事件一次。依 RD-01、RD-02。

- [ ] **D6 台灣時間 00:00 日切**　比較切日前已招募成立、只選中舊候選尚未成立、切日後重送舊成功請求。舊成功保留。未成立舊候選請求無扣款、無入冊。只載入當期十人。常設已達標待領任務跨日保留其完成時版本與獎勵。若日常已開，再驗跨日施工或訓練按實際完工／交付時間歸期。依第 119、123、127 批、PROG-44、RD-04／05／09。

- [ ] **D7 兵源不足時的恢復支線**　首敗後需要補兵時，從城市廣場查看本城兵源，核對庫存容量、免費週補量、金幣補買週額分列。買入窗看數量、當前兵源 → 購買後兵源、本次總價，重置用剩餘時間。驗週額用完、庫存已滿各自停用，金幣不足以紅色總價及停用顯示，減量可負擔後恢復。第 124 批首輪口徑為廣場 Lv.1 容量 32、每城週額 8、前 4 個每個 200、後 4 個每個 250 金幣，台灣時間週五 15:00 重置。免費週補量與更高等級值為 [CONFIG_PARAM]。依 11-3～12、AC-06、RD-10。

- [ ] **D8 超過三小時的續接**　取一個到期折返樣本，返程中重登、正常收隊、合法補位後由玩家重派。由新點公開詳情查閱 NPC 情報並選隊。比較在線與重登的一致結果。依第 126、127 批、RD-03。

### E　對帳、觀察與正式判定

- [ ] **E1 正常首輪各跑步兵及弓兵一條**　弓兵路線仍完成第 7 項指定建築。用自然操作與等待記錄第 180 分鐘實際進度，繼續到可驗證第 15 項。計入找到英雄、軍營、部隊、金幣野地及任務入口的時間，也記候選比較、看懂條件與確認操作結果的時間。區分玩家理解所耗時間、系統等待與卡關點。三小時為觀察窗。依 PROG-34、AC-03／04、EX-03。

- [ ] **E2 玩家畫面核對**　建築固定槽位可選，詳情置中，任務、英雄與選隊視窗各自保持可讀與單一主關閉鍵。選取態清楚，可執行的招募數量控制與停用狀態可區分。施工與行軍的進度和 HUD 使用實際狀態。普通成功提示淡入再淡出，施工完工沿 10 秒例外。只在畫面留操作、狀態、實際結果與影響決定的原因。確認六類提示修正版中的週額用完、庫存已滿、兵源不足、撤空或到期造成的增產變動仍可判讀。

- [ ] **E3 各例留可重現證據**　每筆記錄案例 ID、遊戲版本及配置、瀏覽器與視窗、起訖時間、輸入操作、完成事件、資產差額、玩家畫面與結果（通過／失敗／阻塞）。重送案例可附操作識別與讀取時點。內部候選與正式資料各自留結果。

- [ ] **E4 正式驗收前補齊**　A 區座標／占用、普通英雄表與可驗收版本先就緒。野地攻／守正式守軍模板、雙增產配對及幅度、數字等級與美術對應，按各自待定資料覆核。手機 HUD、目標裝置效能、完整跨日與延伸系統仍沿原清單另驗。本文按已核可流程列出通過條件，實機通過須有可重現結果。

### 對帳例與觀察窗

以下用 8,000 金幣招募、1,800 戰利金幣的示例對帳，無薪俸及支線收入。兩個招募例獨立計算。正式結果依實際交易逐筆重建。

|路徑|核對結果|
|---|---|
| 僅跑首城至招募 | 9,000 → 扣 8,000 → 1,000。英雄入冊一名。 |
| 跑完整 15 項 | 先領第 1～3 項，9,000 → 9,100。扣 8,000 → 1,100。領第 4 項 → 1,300。均未領薪俸與支線獎勵。 |
| 第 13 項通關及手領分帳 | 採核可圖的戰利金幣 1,800 為例，合格通關 1,800 → 3,600。手領第 13 項才到 3,900，另入聲望與刷新道具。 |
| 第 14 項與最終領完 | 3,900 → 4,100 → 4,300。累計主線 **1,500 金幣、100 聲望、刷新道具 ×1**。只計主線仍為領主 Lv.2，下一聲望門檻 110。正式錢包以實際招募、戰利和其他消費入帳為準。 |
