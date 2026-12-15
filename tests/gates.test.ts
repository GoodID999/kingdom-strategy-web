import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { build } from 'vite'
import { expect, it, vi } from 'vitest'
import { designerCopy } from '../apps/client/src/i18n/zh-TW.ts'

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

it('uses the approved guild terminology in client source and the localized dictionary', async () => {
  const src = 'apps/client/src'
  const files = (await readdir(src, { recursive: true })).filter(file => /\.(ts|css|vue)$/.test(file))
  for (const file of files) expect(await readFile(join(src, file), 'utf8'), file).not.toContain('聯盟')
  expect(await readFile(join(src, 'i18n/zh-TW.ts'), 'utf8')).toContain('公會')
})

it('physically removes the debug drawer and all its control copy from client dist even when opted in', async () => {
  const marker = 'kingdom-designer-debug-panel'
  const drawer = await readFile('apps/client/src/components/DesignerDebugDrawer.vue', 'utf8')
  expect(drawer).toContain(marker)
  expect(drawer).toContain('t.nextRecruitment')
  const labels = Object.values(designerCopy).flatMap(value => typeof value === 'string' ? [value] : Object.values(value))
  const excluded = [marker, 'designer-controls', 'DesignerDebugDrawer', 'designer-panel', ...labels]
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('VITE_ENABLE_DESIGNER_DEBUG', 'true')
  try {
    await build({ root: 'apps/client', mode: 'production', logLevel: 'warn' })
    const dist = 'apps/client/dist'
    const files = (await readdir(dist, { recursive: true, withFileTypes: true })).filter(file => file.isFile())
    expect(files.map(file => file.name)).toContain('index.html')
    expect(files.some(file => file.name.endsWith('.js'))).toBe(true)
    let cityPresent = false
    for (const file of files) {
      const content = await readFile(join(file.parentPath, file.name))
      for (const token of excluded) {
        expect(file.name, token).not.toContain(token)
        expect(content.includes(token), file.name + ' · ' + token).toBe(false)
        const literal = token.split(/(\{\w+\})/).filter(part => /\p{Script=Han}/u.test(part))
        for (const part of literal) expect(content.includes(part), file.name + ' · ' + part).toBe(false)
      }
      cityPresent ||= content.includes('morningstar.scene.opening')
    }
    expect(cityPresent).toBe(true)
  } finally {
    vi.unstubAllEnvs()
  }
}, 30000)
