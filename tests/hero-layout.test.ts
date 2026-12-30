import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { heroStories } from '../apps/client/src/i18n/zh-TW.ts'
import { activeConfig } from '../apps/server/src/balance.ts'
import { withModal } from './modal-layout.ts'

const templates = [...new Set(activeConfig.rules.candidates.map(row=>row.template))]

it('gives each ordinary template an epithet and a finished Traditional Chinese biography', () => {
  expect(Object.keys(heroStories).sort()).toEqual([...templates].sort())
  for (const { epithet,biography } of Object.values(heroStories)) {
    expect(epithet).toMatch(/^[\p{Script=Han}]{3,5}$/u)
    expect(biography.length).toBeGreaterThan(32)
    expect(biography).not.toMatch(/這裡是|簡介區|第[一二三四]行|待補|placeholder/i)
  }
})

it('fits the hero card, four lines, six-digit XP and the recruitment footer at 1440×810',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,ignoreDefaultArgs:['--hide-scrollbars']})
  try {
    await withModal(browser,`import { createApp } from 'vue'
      import HeroModal from './components/modals/HeroModal.vue'
      import './styles/tokens.css'
      import './styles/base.css'
      const templates = ${JSON.stringify(templates)}
      const profile = { talents:{attack:1180,defense:780,internal:820},growth:1.18,growthMilli:1180,
        nextTalentBonus:{attack:2,defense:1,internal:2},allocatedStats:{attack:0,defense:0,internal:0},freePoints:0,level:1, xp:250000, nextLevelXp:500000, name:'H1', attack:15, defense:13, administration:11,
        command:99919, capacity:99999, skills:[{source:'innate',family:'attack',tier:1},...Array(9).fill(null)] }
      const slots = templates.map((template,i)=>({...profile,template,role:template.split('_')[1].toLowerCase(),
        name:'H'+(i+1), candidateId:String(i),gold:8000,qualified:true}))
      const city={id:'a',name:'A'}
      const command={governorXpPerHour:12,statResetScrolls:0,maxLevel:60,invitations:0,leaderlessCapacity:8,
        roster:{snapshotId:'daily',dayKey:'2026-12-17',bracketId:'ORD_L1',nextReset:'2026-12-17T16:00:00Z',slots},
        heroes:[slots[2],{...slots[0],xp:0,nextLevelXp:120},{...slots[1],level:60,xp:1485260,nextLevelXp:null}]
          .map((h,i)=>({...h,heroId:String(i),equipment:Array(8).fill(null)})),formations:[]}
      createApp(HeroModal,{city,cities:[city],now:0,command,gold:9000,prepare:()=>{throw Error('read only')}}).mount('#app')`,async page=>{
      await page.evaluate(()=>document.fonts.ready)
      for(const tab of [0,1]) {
        await page.getByRole('tab').nth(tab).click({timeout:4000})
        const card = page.locator('.heroes .identity')
        if(tab) {
          const rows=page.locator('.candidate')
          for(const [i,template] of templates.entries()){
            await rows.nth(i).click()
            const story=heroStories[template]!
            expect(await rows.nth(i).locator('.candidate-name span').innerText()).toBe(story.epithet)
            expect(await card.locator('.epithet').innerText()).toBe(story.epithet)
            expect(await card.locator('.biography').innerText()).toBe(story.biography)
          }
          await rows.nth(2).click()
        }
        expect(await card.locator('.epithet').innerText()).toBe('賞金獵人')
        expect(await card.locator('.hero-xp b').innerText()).toBe('250000/500000')
        expect(await card.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')
        expect(await card.locator('small').innerText()).not.toContain('XP')
        expect(await page.locator('.skill').count()).toBe(10)
        const result=await card.evaluate(el=>{
          const rect=(selector:string)=>document.querySelector(selector)!.getBoundingClientRect()
          const portrait=rect('.identity .hero-portrait'), number=rect('.hero-xp b'), track=rect('.hero-xp')
          const bio=el.querySelector('.biography')!
          const bottom=rect('.skills').bottom
          const original=bio.textContent
          // Use the actual copy and set the line length for a full four-line measurement.
          const words=Array.from(original!)
          const wrap=Math.ceil(words.length/4)
          bio.textContent=Array.from({length:4},(_,i)=>words.slice(i*wrap,(i+1)*wrap).join('')).join('\n')
          const text=bio as HTMLElement
          text.style.whiteSpace='pre-line'
          const range=document.createRange()
          range.selectNodeContents(bio)
          const lines=new Set(Array.from(range.getClientRects()).map(r=>r.y)).size
          const fits=Array.from(document.querySelectorAll('.ks-modal,.ks-modal__body,.heroes,.detail,.hero-xp,.biography,.panels,.skills,.slots,footer,.candidate,.candidate-name span'))
            .every(item=>item.clientHeight>=item.scrollHeight && item.clientWidth>=item.scrollWidth && item.getBoundingClientRect().bottom<=innerHeight)
          return {lines,fits,portrait:[portrait.width,portrait.height],aligned:portrait.bottom===rect('.biography').bottom,
            stable:bottom===rect('.skills').bottom, numeric:getComputedStyle(el.querySelector('.hero-xp')!).fontVariantNumeric,
            numbers:rect('.hero-xp span').right<=number.left && number.right<track.right && number.top>=track.top && number.bottom<=track.bottom}
        })
        expect(result).toEqual({lines:4,fits:true,portrait:[182,182],aligned:true,stable:true,numeric:'tabular-nums',numbers:true})
        if (!tab) for(const [index,value,percent] of [[1,'0/120','0'],[2,'MAX','100']] as const){
          await page.locator('.hero-row').nth(index).click()
          expect(await card.locator('.hero-xp b').innerText()).toBe(value)
          expect(await card.getByRole('progressbar').getAttribute('aria-valuenow')).toBe(percent)
        }
      }
    })
  } finally { await browser.close() }
},30000)
