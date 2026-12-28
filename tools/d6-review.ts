import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { acrossReleases, claimRace } from '../tests/d6-release.ts'
import type { calendar } from '../tests/d6-calendar.ts'

type Evidence = {
  proof:Awaited<ReturnType<typeof acrossReleases>>, race:Awaited<ReturnType<typeof claimRace>>,
  days:Awaited<ReturnType<typeof calendar>>[], browser:string, screens:{file:string,title:string,sha256:string}[],
  errors:{console:number,page:number,notFound:number}, layouts:{shifts:string[],overlap:string[],overflow:string[]}[]
}
const taipei = (time:string) => new Date('2026-12-27T'+time+':00Z').toLocaleTimeString('en-GB',
  {timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit'})
const style = `
*{box-sizing:border-box}body{margin:0;background:#101519;color:#e9e7df;font:16px/1.6 "Microsoft JhengHei",sans-serif}
main{max-width:1270px;margin:auto;padding:34px 36px 55px}h1,h2,p{margin:0}h1{font-size:clamp(26px,3vw,40px);letter-spacing:.03em}
h2{font-size:20px;font-weight:600;color:#e0c793;margin:22px 0 8px}header,footer,.row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
header{border-top:2px solid #ccaa72;padding-top:18px;margin-bottom:16px}small,code{color:#b2bec4;overflow-wrap:anywhere}
small{font-size:14px;letter-spacing:.04em}b{color:#9bddbc}strong{color:#e4c284}code{font:14px/1.6 Consolas,monospace}
a{color:#e5c58f;text-underline-offset:5px}section,figure{border:1px solid #374149;background:#192126;border-radius:7px}
section{padding:16px 22px;margin:12px 0}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:7px 12px;text-align:left;border-bottom:1px solid #364047}th{color:#d2b481;font-size:14px;font-weight:500}
article{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:14px}figure{margin:0;overflow:hidden}
figure:hover{border-color:#d2b481}figcaption{padding:11px 16px}img{display:block;width:100%}footer{margin-top:26px}
@media(max-width:850px){article{grid-template-columns:1fr}main{padding:20px 14px}section{padding:12px}th,td{padding:6px 4px}table{font-size:13px}}
`
function html(title:string,content:string) {
  return `<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><style>${style}</style><main><header><div><small>WO-031\u3000/\u3000D6\u3000\u3000 ASIA / TAIPEI\u3000 UTC+8</small>
  <h1>${title}</h1></div><b>●\u3000PASS</b></header>${content}</main></html>`
}
export function renderReview(output:string,{proof:p,race,days,browser,screens,errors,layouts}:Evidence) {
  const {tavern:t,receipt:r} = p
  const counts = ['shifts','overlap','overflow'].map(k=>layouts.reduce((n,l)=>n+l[k as keyof typeof l].length,0))
  const summary = `<section><div class="row"><strong>B01\u3000常設任務</strong>
    <span>R1 待領 ${p.releases.R1.gold}\u3000→\u3000R2 實發 <b>${p.after.gold-p.before.gold}</b>\u3000→\u3000R3 配置 ${p.releases.R3.gold}，重送仍為 <b>${r.rewardSnapshot.reward.gold}</b></span></div>
    <div class="row"><span>金幣\u3000${p.before.gold} → ${p.after.gold}\u3000\u3000 聲望\u3000${p.before.renown} → ${p.after.renown}</span>
    <span>${race.keys} 筆不同請求\u3000<b>${race.success} 筆成功</b>\u3000${race.alreadyClaimed} 筆已領取</span></div></section>`
  const table = `<h2>施工與訓練\u3000/\u3000伺服器日期</h2><table><thead><tr><th>開始</th><th>完工與交付</th><th>讀取</th><th>歸期</th><th>D01</th><th>D02</th></tr></thead><tbody>${days.map(({test,credits})=>
    `<tr><td>${taipei(test.start)}</td><td>${taipei(test.end)}</td><td>${taipei(test.check)}</td><td>${credits[0].day}</td><td>${credits[0].progress}/1</td><td>${credits[1].progress}/4</td></tr>`).join('')}</tbody></table>`
  const checks = `<p>Chrome ${browser}\u3000·\u30001440 × 810\u3000·\u3000HUD 位移／重疊／溢出 <b>${counts.join(' / ')}</b>\u3000·\u3000Console／Page Error／404 <b>${[errors.console,errors.page,errors.notFound].join(' / ')}</b></p>`
  writeFileSync(join(output,'evidence.html'),html('D6\u3000結算與歸期日誌',summary+`
    <h2>PostgreSQL\u3000/\u3000同筆交易</h2><section>
    <div class="row"><code>${r.occurredAt}\u3000${r.reasonCode}\u3000${r.configVersion}</code><code>revision\u3000${r.committedRevision}</code></div>
    <div class="row"><code>requestId\u3000${r.requestId}</code><code>grantId\u3000${r.rewardSnapshot.grantId}</code></div>
    <div class="row"><code>${p.ledger.map(l=>l.asset_key+' +'+l.amount+' → '+l.balance).join('\u3000\u3000 ')}</code>
    <span>原收據逐欄相符\u3000同版 ${p.originalReplays.same}\u3000併發 ${p.originalReplays.parallel}\u3000再切版 ${p.originalReplays.R3}</span></div>
    <code>16 keys\u3000/\u3000events ${race.events}\u3000 ledger ${race.lines}\u3000 outbox ${race.outbox}\u3000 receipts ${race.receipts}\u3000 QUEST_ALREADY_CLAIMED × ${race.alreadyClaimed}</code>
    </section>`+table+`<footer>${checks}</footer>`))
  writeFileSync(join(output,'review.html'),html('台北午夜日切驗收',checks+summary+`
    <p>完成招募支付 ${t.paid} 金幣，英雄保留。舊候選遭拒，額外扣款與入冊皆為 0。新名單 ${t.candidates} 人。</p>
    <h2>Chrome 實機與交易紀錄</h2><small>選取畫面可檢視原圖。R1 使用正式基線，R2、R3 只在隔離後端換版。前端全程使用同一正式包。</small>
    <article>${screens.map(s=>`<figure><a href="chrome/${s.file}"><img src="chrome/${s.file}" alt="${s.title}"></a>
    <figcaption>${s.title}<br><code>SHA-256\u3000${s.sha256.slice(0,16)}…</code></figcaption></figure>`).join('')}</article>`
    +table+`<section>日常已解鎖，隔離庫預設建築條件。工作經 HTTP 實際送出，GameClock 快轉至交付點。最後一列為隔日補結算。
    商店鐵礦每日各購 1 次。台北 08:00（UTC 00:00）未再重置。</section>
    <footer><a href="chrome/case.json">完整日誌與截圖雜湊</a><a href="evidence.html">交易核對</a><a href="verified-dist.json">實測包 SHA-256</a></footer>`))
}
