# 王國戰略 · 晨星城

WO-001 提供 Vue 3 城景預覽、Fastify 健康檢查、共用型別與素材清單。施工依 [AGENTS.md](AGENTS.md)，核可範圍、差異及證據見 [決策紀錄](docs/governance/DECISION_LOG.md) 與 [施工帳本](docs/governance/WORK_ORDER_LEDGER.md)。

## 本機啟動

使用 Node.js 22.18 以上、npm 及已啟動的 Docker Desktop（Linux 容器、Compose v2）。以下指令在 01 根目錄執行。乾淨檢出後先執行 `npm ci`。保留 npm workspace 連結，伺服器會從共用套件讀取 TypeScript 定義與常數。

在 PowerShell 7 以隱藏輸入提供本機專用密碼，啟動兩個容器並等候健康檢查。本機環境變數由同一視窗的後端繼承。勿將密碼寫入檔案、命令列或 Git。

```powershell
$env:POSTGRES_PASSWORD = Read-Host '本機 PostgreSQL 密碼' -MaskInput
npm run db:up
npm run dev:server
```

`npm run db:up` 等同 `docker compose up -d --wait`。映射只綁定 127.0.0.1，PostgreSQL 16 使用 5432，Redis 7 使用 6379。資料保存在 postgres-data 與 redis-data 具名卷。既有卷須沿用初始化時的密碼。用同一視窗執行 `npm run db:down` 可停止並保留資料。結束後可用 `Remove-Item Env:POSTGRES_PASSWORD` 清除該視窗的環境變數。

開另一個 PowerShell 視窗檢查 [健康端點](http://127.0.0.1:3000/health)，再啟動網頁。

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:3000/health -SkipHttpErrorCheck
npm run dev:client
```

開啟 Vite 印出的本機網址。預設為 [localhost:5173](http://localhost:5173/)。可切換八棟建築名稱，右上角可重新對時。切回分頁也會更新伺服器時間。靜態城景只作原型預覽，尚無遊戲進度或玩家指令。

- HTTP 200 需 PostgreSQL 執行 SELECT 1、Redis 回應 PONG，兩欄均為 `ok`。任一探測失敗回傳 HTTP 503，失敗欄為 `error`。後端離線與依賴服務未就緒分別顯示。
- 未啟動 Docker 也能跑兩個開發指令及全部工程門禁。測試以注入探針驗證四種組合，真實連線另查端點。
- [變數範本](.env.example) 列出本機非機密預設。PORT 預設 3000，前後端須一致。WORLD_TIMEZONE 預設 Asia/Taipei。世界時間以 UTC 傳輸，日切與週五 15:00 取下一個嚴格晚於當下的重置時點。
- 在前端啟動前以環境變數 `VITE_ENABLE_DESIGNER_DEBUG=true` 開啟本機企劃面板入口。只預留入口，未開放遊戲狀態修改。正式編譯固定剔除。VITE_ 變數一律視為公開資訊。

## 工程門禁

`npm run check` 依序執行下表。單元測試不需資料庫或 Docker。

| 指令 | 檢查 |
|---|---|
| `npm run typecheck` | tsc 涵蓋共用型別、測試與 NodeNext 後端，vue-tsc 檢查前端和模板。 |
| `npm run lint` | ESLint 零警告，後端取時僅豁免 SystemGameClock 檔。 |
| `npm run deadcode` | Knip 掃描所有工作區、入口匯出與相依。 |
| `npm run test` | Vitest 驗證時鐘、UUIDv7、連線設定、健康路由、禁用語法、素材雜湊、繁中字典、喚醒及正式包剔除。 |
| `npm run build` | 產出 apps/server/dist 與 apps/client/dist。 |

正式建置後以 `npm start` 啟動後端。前端是獨立靜態站，部署時將同源的 `/health` 轉送後端。開發伺服器內建轉送。

## 素材交付

[素材清單](packages/shared/src/assets/asset-manifest.json) 使用穩定 ID、版本、artTier、位元組數與 SHA-256。晨星城開局依 `morningstar.scene.opening` 取八棟配置，按地形、陰影、建築順序顯示。原始母圖及第一批定位檔保留於原型包，不作開局下載。替換素材時同步更新版本與雜湊，維持 ID 及無版本號檔名。
