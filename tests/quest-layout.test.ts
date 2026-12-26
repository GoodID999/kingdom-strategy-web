import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { checkQuestLayout } from './quest-layout.ts'

it('fits six tabular 10,000 / 125,000 / 999,999 quantities on one row in all three quest tabs',async()=>{
  const browser = await chromium.launch({channel:'chrome',headless:true,ignoreDefaultArgs:['--hide-scrollbars']})
  try {
    expect(await checkQuestLayout(browser)).toHaveLength(3)
  } finally { await browser.close() }
},30000)
