import { readFile, readdir } from 'node:fs/promises'
import { ESLint } from 'eslint'
import { build } from 'vite'
import { expect, it, vi } from 'vitest'
import { designerTitle } from '../apps/client/src/i18n/zh-TW.ts'

it('rejects direct system time in server source with exactly one file exception', async () => {
  const eslint = new ESLint()
  const sample = "Date.now(); Date['now'](); new Date(); new Date(0);"
  for (const [file, errors] of [['nested/clock.ts', 3], ['nested/system-game-clock.ts', 3], ['system-game-clock.ts', 0]] as const) {
    const [result] = await eslint.lintText(sample, { filePath: 'apps/server/src/' + file })
    expect(result?.messages.map(m => m.ruleId)).toEqual(Array(errors).fill('no-restricted-syntax'))
  }
}, 30000)

it('keeps all client Chinese copy in the zh-TW dictionary', async () => {
  const src = 'apps/client/src/'
  const files = await readdir(src, { recursive: true })
  for (const file of files) {
    if (!/\.(ts|css|vue)$/.test(file) || file.replaceAll('\\', '/') === 'i18n/zh-TW.ts') continue
    expect(await readFile(src + file, 'utf8'), file).not.toMatch(/\p{Script=Han}/u)
  }
  expect(await readFile('apps/client/index.html', 'utf8')).not.toMatch(/\p{Script=Han}/u)
})

it('physically removes the debug panel from a production Vite build even when opted in', async () => {
  const marker = 'kingdom-designer-debug-panel'
  expect(await readFile('apps/client/src/designer-panel.ts', 'utf8')).toContain(marker)
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('VITE_ENABLE_DESIGNER_DEBUG', 'true')
  try {
    const result = await build({
      root: 'apps/client', mode: 'production', logLevel: 'warn', build: { write: false },
    })
    const outputs = Array.isArray(result) ? result : [result]
    const content = outputs.flatMap(output => {
      if (!('output' in output)) throw new Error('Missing build output')
      return output.output.map(item => item.type === 'chunk' ? item.code : item.source)
    }).join('\n')
    expect(content).toContain('morningstar.scene.opening')
    expect(content).not.toContain(marker)
    expect(content).not.toContain(designerTitle)
    expect(content).not.toContain('designer-panel')
  } finally {
    vi.unstubAllEnvs()
  }
}, 30000)
