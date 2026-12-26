import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import type { Browser } from 'playwright-core'
import { withModal } from './modal-layout.ts'

// Isolated presentation fixture. No guest session, application API or release data changes.
export async function checkQuestLayout(browser: Browser, directory?: string) {
  return withModal(browser,`import {createApp} from 'vue'
          import QuestModal from './components/modals/QuestModal.vue'
          import './styles/tokens.css'
          import './styles/base.css'
          const reward = {gold:10000,renown:125000,fieldRefresh:999999,equipment:['gear.weapon'],books:['book.attack.1','book.guard.1']}
          const state = {status:'claimable',reward,progress:1,target:1}
          createApp(QuestModal,{
            quests:[{...state,id:'B01',objective:'buildPlaza'}],
            extra:[{...state,id:'S01',track:'side'},{...state,id:'D01',track:'daily',quality:'common'}],
            busy:false,locked:false,retry:false,error:''
          }).mount('#app')`, async page => {
    const measurements = []
    for (const [i,track] of ['main','side','daily'].entries()) {
      await page.getByRole('tab').nth(i).click({timeout:5000})
      const row = page.locator('.reward-strip')
      const amounts = ['10,000','125,000','999,999']
      assert.deepEqual(await row.locator('strong').allInnerTexts(),[...amounts,'1','1','1'])
      // Books and equipment are singletons. Stress their number boxes at the same widths as currencies.
      const measurement = await row.evaluate(async (strip,values) => {
        const buttons = Array.from(strip.querySelectorAll('button'))
        buttons.slice(3).forEach((el,index)=>{ el.querySelector('strong')!.textContent = values[index]! })
        await document.fonts.ready
        await Promise.all(Array.from(strip.querySelectorAll('img'),img=>img.decode()))
        const card = strip.closest('section')!
        const within = (child:DOMRect, parent:DOMRect) => child.left>=parent.left && child.right<=parent.right &&
          child.top>=parent.top && child.bottom<=parent.bottom
        const box = strip.getBoundingClientRect()
        const cells = buttons.map(button=>button.getBoundingClientRect())
        const valid = buttons.every((button,j)=>{
          const icon = button.firstElementChild!.getBoundingClientRect()
          const value = button.querySelector('strong')!
          const range = document.createRange()
          range.selectNodeContents(value)
          const cell = cells[j]!
          const number = range.getBoundingClientRect()
          return cell.y===cells[0]!.y && (!j || cells[j-1]!.right<=cell.left) && within(cell,box) &&
            within(icon,cell) && within(number,cell) && number.top>=icon.bottom && range.getClientRects().length===1 &&
            button.scrollWidth<=button.clientWidth && value.scrollWidth<=value.clientWidth &&
            getComputedStyle(value).fontVariantNumeric==='tabular-nums'
        })
        return { valid:valid && getComputedStyle(strip).scrollbarWidth==='none' && within(box,card.getBoundingClientRect()) && card.scrollWidth<=card.clientWidth,
          client:strip.clientWidth,scroll:strip.scrollWidth,height:strip.clientHeight,
          numbers:buttons.map(button=>button.querySelector('strong')!.innerText) }
      },amounts)
      assert.deepEqual(measurement.numbers,[...amounts,...amounts])
      assert(measurement.valid && measurement.scroll<=measurement.client,track+' '+JSON.stringify(measurement))
      measurements.push({track,...measurement})
      if (directory) await page.screenshot({ path:resolve(directory,track+'.png') })
    }
    assert.equal(new Set(measurements.map(m=>[m.client,m.height].join('/'))).size,1)
    return measurements
  })
}
