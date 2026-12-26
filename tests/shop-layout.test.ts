import { chromium } from 'playwright-core'
import { expect,it } from 'vitest'
import { withModal } from './modal-layout.ts'
import { shopCopy as t } from '../apps/client/src/i18n/zh-TW.ts'

it('measures the two-row shelf, card focus, left popover, image fallback, independent submission and teardown',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try {
    await withModal(browser,`import {createApp,h,ref} from 'vue'
      import Shop from './components/modals/KsShopModal.vue'
      import './styles/tokens.css'
      import './styles/base.css'
      const open=ref(true)
      const timers=new Set(), intervals=new Set(), listeners=new Set()
      for(const [set,clear,record] of [['setTimeout','clearTimeout',timers],['setInterval','clearInterval',intervals]]){
        const start=window[set],stop=window[clear]
        window[set]=(fn,ms)=>{const id=start(fn,ms);if(ms===8000||ms===1000)record.add(id);return id}
        window[clear]=id=>{record.delete(id);stop(id)}
      }
      const add=document.addEventListener.bind(document),remove=document.removeEventListener.bind(document)
      document.addEventListener=(name,fn,opt)=>{if(['click','focusin','keydown'].includes(name))listeners.add(fn);add(name,fn,opt)}
      document.removeEventListener=(name,fn,opt)=>{listeners.delete(fn);remove(name,fn,opt)}
      let signal,attempts=0
      window.probe=()=>[intervals.size,timers.size,listeners.size,signal?.aborted,attempts]
      const wallet={gold:125999,gem:20}
      const iconAssetId='ui.icon.resource.food'
      const reward={itemId:'food',quantity:1,itemName:'FOOD',usageDesc:'USE',iconAssetId}
      const items=Array.from({length:12},(_,i)=>({skuId:String(i),category:i===10?'gem_bundles':i===11?'healing_expansion':'gold_shop',
        name:'item '+i, currency:i===11?'gem':'gold',unitPrice:100,description:'item',iconAssetId,
        rewards:i===10?[reward,{...reward,itemId:'wood'}]:[reward],rarity:'rare',maxPerPurchase:3,remaining:3,
        limitMax:3,limitType:'daily',resetAtMs:60000,cycleKey:'today'}))
      const api={pending:()=>({}),catalog:async()=>({items,wallets:wallet,serverTimeMs:0}),
        purchase:(intent,s)=>{signal=s;attempts++;return new Promise((_,reject)=>s.addEventListener('abort',reject))}}
      createApp({render:()=>open.value?h(Shop,{api,wallet,onClose:()=>open.value=false}):null}).mount('#app')`,async page=>{
      const probe = ()=>page.evaluate(()=>(window as unknown as {probe:()=>unknown[]}).probe())
      const cards = page.locator('.shop-card')
      const tabs = page.locator('.shop nav button')
      const drawer = page.locator('.shop-drawer')
      const buy = drawer.locator('.buy')
      await cards.first().waitFor()
      expect(await page.locator('.shop-wallet').innerText()).toContain('12.5萬')
      const layout = ()=>cards.evaluateAll(items=>items.map(c=>{
        const { x,y,width,height }=c.getBoundingClientRect()
        return [x,y,width,height]
      }))
      const initial = await layout()
      expect(initial).toEqual(Array.from({length:10},(_,i)=>[257+262*Math.floor(i/2),120+304*(i%2),248,290]))
      await cards.first().click()
      expect(await layout()).toEqual(initial)
      expect(await cards.first().getAttribute('data-state')).toBe('selected')
      expect(await drawer.boundingBox()).toEqual({x:1019,y:104,width:340,height:660})
      expect(await page.locator('.track').evaluate(n=>getComputedStyle(n).opacity)).toBe('1')
      for (const [target,size] of [[cards.first().locator('.shop-art'),112],[drawer.locator('.shop-art'),82]] as const) {
        const box = await target.boundingBox()
        await target.locator('img').evaluateAll(images=>images.forEach(img=>img.dispatchEvent(new Event('error'))))
        await target.locator('svg').waitFor()
        expect(await target.boundingBox()).toEqual(box)
        expect(box).toMatchObject({width:size,height:size})
      }
      await drawer.locator('.hero-art').click()
      await page.getByRole('tooltip').waitFor()
      await cards.nth(1).click()
      expect(await page.getByRole('tooltip').count()).toBe(0)
      await drawer.getByText(t.max).click()
      expect(await drawer.locator('output').innerText()).toBe('3')
      await buy.click()
      expect(await buy.isDisabled()).toBe(true)
      expect(await drawer.getAttribute('data-state')).toBe('submitting')
      await tabs.nth(1).click()
      await cards.first().click()
      await drawer.locator('.reward').first().click()
      const tip = await page.getByRole('tooltip').boundingBox()
      expect(tip!.x).toBeLessThan(1019)
      expect(await buy.isEnabled()).toBe(true)
      await tabs.last().click()
      await cards.first().click()
      expect(await buy.innerText()).toBe(t.gem)
      expect(await buy.isDisabled()).toBe(true)
      expect(await drawer.getAttribute('data-state')).toBe('disabled')
      expect(await drawer.innerHTML()).not.toMatch(/requestId|idempotencyKey|INSUFFICIENT/)
      expect(await probe()).toEqual([1,1,3,false,1])
      await page.keyboard.press('Escape')
      await drawer.waitFor({state:'detached'})
      expect(await probe()).toEqual([0,0,0,true,1])
    })
  } finally { await browser.close() }
},30000)
