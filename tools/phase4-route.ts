import assert from 'node:assert/strict'
import { route } from './phase3-acceptance.ts'
import type { Session } from './phase3-browser.ts'
import { reconcile } from './phase4-evidence.ts'
import { militaryCopy } from '../apps/client/src/i18n/zh-TW.ts'

const minute=60000

// Both runs use UI actions throughout. The first two gold windows have elapsed
// during city development, so wait for the next eligible rolling window.
export async function longRoute(s:Session,archer:boolean) {
  const {page,nav,close,capture,record,wake,time}=s
  const start=time.now().getTime()
  await route(s,archer?'quarry':'lumberyard',true)
  const quick=page.locator('.quick-quest')
  const modal=page.getByRole('dialog')
  async function submit(path:string,selector:string) {
    const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+path)),page.locator(selector).click()])
    assert.equal(r.status(),200)
    return r.json()
  }
  await page.mouse.click(747,650)
  await submit('buildings/upgrade','.confirm-work')
  await wake(start+700*minute-time.now().getTime())
  await page.mouse.click(archer?608:485,archer?478:493)
  const unit=archer?'archer':'infantry'
  await modal.locator('input').fill(archer?'15':'10')
  const paid=await submit('training/enqueue','.confirm-train')
  assert.equal(paid.batch.unitId,unit)
  await close()
  await wake(20*minute)
  await nav('army')
  const input=modal.getByRole('spinbutton',{name:militaryCopy.names[unit]})
  if(archer) {
    await modal.locator('.new-team').click()
    await modal.locator('.choices button').nth(1).click()
  }
  await input.fill('15')
  const saved=await submit(archer?'formations/create':'update','.save-team')
  assert(saved.heroId)
  if (!archer) {
    await modal.locator('.new-team').click()
    await input.fill('1')
    await submit('formations/create','.save-team')
  }
  await capture('two-teams')
  await close()
  async function claim(n:number) {
    await page.locator('.quick-quest.ready[data-quest=B'+n+']').waitFor()
    if (archer) await nav('quests')
    const paid=await submit('B'+n+'/claim',archer?'.quest-action':'.quick-quest')
    if (archer) await close()
    assert.equal(paid.snapshot.quests.filter((q:{status:string})=>q.status==='claimed').length,n)
    await reconcile(s,'B'+n,paid.snapshot)
  }
  async function send(mission:string) {
    await quick.click()
    await modal.locator('[data-mission='+mission+']').click()
    const teams=modal.getByRole('radio')
    if(archer) await teams.last().click()
    await capture(mission)
    const r=await submit('marches/dispatch','.confirm-order')
    await modal.waitFor({state:'hidden'})
    record(mission,{team:r.formationId,id:r.eventId,arrival:r.arrivesAt})
  }
  await quick.click()
  await modal.locator('.field-head').waitFor()
  await capture('refill')
  await close()
  await claim(12)
  await send('attack')
  await wake(5*minute)
  await claim(13)
  await send('occupy')
  await wake(5*minute)
  await claim(14)
  await send('garrison')
  await claim(15)
  await quick.waitFor({state:'hidden'})
  await nav('quests')
  await modal.locator('.receipt').waitFor()
  assert((await modal.innerText()).includes('15/15'))
  record('finish',{unit,minutes:(time.now().getTime()-start)/minute})
  await capture('finished')
}
