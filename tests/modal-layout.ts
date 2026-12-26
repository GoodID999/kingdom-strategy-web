import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { build } from 'vite'

// Isolated presentation fixture. No guest session, application API or release data changes.
export async function withModal<T>(browser: Browser, source: string, check: (page: Page) => Promise<T>) {
  const entry = resolve('apps/client/src/main.ts')
  const bundle = await build({
    root: 'apps/client', logLevel: 'warn', define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, lib: { entry, name: 'ModalLayout', formats: ['iife'] } },
    plugins: [{
      name: 'modal-layout-fixture', enforce: 'pre',
      load(id) {
        if (resolve(id)!==entry) return
        return source
      },
    }],
  })
  const result = Array.isArray(bundle) ? bundle[0] : bundle
  assert(result && 'output' in result)
  const page = await browser.newPage({ viewport:{width:1440,height:810},locale:'zh-TW' })
  try {
    const errors: Error[] = []
    page.on('pageerror',error=>errors.push(error))
    await page.setContent('<!doctype html><html lang="zh-Hant"><body><div id="app"></div></body></html>')
    for (const item of result.output) {
      if (item.type==='asset' && item.fileName.endsWith('.css')) await page.addStyleTag({content:String(item.source)})
    }
    for (const item of result.output) if (item.type==='chunk') await page.addScriptTag({content:item.code})
    if (errors[0]) throw errors[0]
    const resultValue = await check(page)
    if (errors[0]) throw errors[0]
    return resultValue
  } finally { await page.close() }
}
