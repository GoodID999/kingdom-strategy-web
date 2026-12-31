import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { withModal } from './modal-layout.ts'

it('fits opening, high-level, full and compact population text and preserves the exact tooltip at 1440×810', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    await withModal(browser, `import { createApp, h, ref } from 'vue'
      import TopResourceBar from './components/hud/TopResourceBar.vue'
      import { createHudPreview } from './components/hud/hud-model.ts'
      import './styles/tokens.css'
      import './styles/base.css'
      const fixtures = [
        { value: 22, capacity: 36 },
        { value: 22, capacity: 2600 },
        { value: 9999, capacity: 9999 },
        { value: 12543, capacity: 15298 },
      ]
      const index = ref(0)
      const city = createHudPreview(0).cities[0]
      createApp({ render: () => [
        h(TopResourceBar, { city: { ...city, population: fixtures[index.value] }, gold: 9000 }),
        h('button', { onClick: () => index.value = (index.value + 1) % fixtures.length }, 'Next fixture'),
      ] }).mount('#app')`, async page => {
      await page.evaluate(() => document.fonts.ready)
      const population = page.locator('.population strong')
      for (const [visible, title] of [
        ['22/36', '22 / 36'],
        ['22/2,600', '22 / 2,600'],
        ['9,999/9,999', '9,999 / 9,999'],
        ['12.5K/15.2K', '12,543 / 15,298'],
      ]) {
        expect(await population.innerText()).toBe(visible)
        expect(await population.getAttribute('title')).toBe(title)
        const layout = await population.evaluate(amount => {
          const bar = amount.closest('.resources')!
          const { x, y, width, height } = bar.getBoundingClientRect()
          const box = amount.getBoundingClientRect()
          const range = document.createRange()
          range.selectNodeContents(amount)
          const text = range.getBoundingClientRect()
          const style = getComputedStyle(amount)
          return {
            bar: [x, y, width, height],
            lines: range.getClientRects().length,
            whitespace: style.whiteSpace,
            numeric: style.fontVariantNumeric,
            centered: Math.abs(text.left + text.right - box.left - box.right) <= 1,
            fits: text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom &&
              [amount, amount.parentElement!, bar].every(e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight),
          }
        })
        expect(layout).toEqual({
          bar: [952, 16, 472, 52], lines: 1, whitespace: 'nowrap', numeric: 'tabular-nums', centered: true, fits: true,
        })
        await page.getByRole('button', { name: 'Next fixture' }).click()
      }
    })
  } finally {
    await browser.close()
  }
}, 30000)
