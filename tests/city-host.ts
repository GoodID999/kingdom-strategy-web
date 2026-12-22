import { readFileSync } from 'node:fs'
import { vi } from 'vitest'
import { Assets, ImageSource, Spritesheet, WebGLRenderer } from 'pixi.js'
import { assetUrl } from '../apps/client/src/assets.ts'

export function cityFile(url: string) {
  return readFileSync('apps/client/public' + url.split('?')[0])
}

export function dimensions(bytes: Buffer): [number, number] {
  if (bytes.toString('ascii', 1, 4) === 'PNG') return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  if (bytes.toString('ascii', 8, 16) !== 'WEBPVP8L' || bytes[20] !== 47) throw new Error('Unknown city format')
  const bits = bytes.readUInt32LE(21)
  return [(bits & 16383) + 1, ((bits >>> 14) & 16383) + 1]
}

export function mockCityCanvas() {
  return Object.assign(new EventTarget(), {
    width: 1440, height: 810, style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 810 }),
    getContext: (mode: string) => mode === '2d' ? document.createElement('canvas').getContext('2d') : { getExtension: () => null },
    setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {},
  })
}

// The Vue test host has no GPU. Use real Pixi display objects, texture sources and teardown.
export function installCityHost() {
  const sceneUrl = assetUrl('morningstar.scene.opening')
  const close = vi.fn()
  vi.stubGlobal('fetch', async (url: string) => new Response(
    url === sceneUrl ? cityFile(url).toString() : JSON.stringify(dimensions(cityFile(url))),
  ))
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const [width, height] = JSON.parse(await blob.text())
    return { width, height, close }
  })
  vi.stubGlobal('HTMLElement', class {})
  const tokens = readFileSync('apps/client/src/styles/tokens.css', 'utf8')
  const palette = new Map([...tokens.matchAll(/(--ks-[\w-]+):\s*([^;]+);/g)].map(m => [m[1]!, m[2]!]))
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (key: string) => palette.get(key) ?? '' }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    hidden: false,
    getElementById: () => null,
    createElement: () => ({
      getContext() {
        return {
          canvas: this, save() {}, restore() {}, scale() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
          fill() {}, stroke() {}, fillText() {}, fillRect() {}, drawImage() {}, ellipse() {}, clearRect() {},
          strokeRect() {}, roundRect() {}, measureText: (value: string) => ({ width: value.length * 12 }),
          createRadialGradient: () => ({ addColorStop() {} }),
        }
      },
    }),
  }))
  const sheets = new Map<string, Spritesheet>()
  async function parseSheet(input: { src: string }) {
    const data = JSON.parse(cityFile(input.src).toString())
    const { w: width, h: height } = data.meta.size
    const sheet = new Spritesheet({ texture: new ImageSource({ width, height, autoGenerateMipmaps: false }), data })
    await sheet.parse()
    sheets.set(input.src, sheet)
    return sheet
  }
  vi.spyOn(Assets, 'load').mockImplementation(parseSheet as typeof Assets.load)
  vi.spyOn(Assets, 'unload').mockImplementation(async urls => {
    for (const url of urls as string[]) {
      sheets.get(url)?.destroy(true)
      sheets.delete(url)
    }
  })
  let next: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { next = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { next = undefined })
  vi.spyOn(WebGLRenderer.prototype, 'init').mockResolvedValue(undefined)
  const render = vi.spyOn(WebGLRenderer.prototype, 'render').mockImplementation(() => {})
  const destroy = vi.spyOn(WebGLRenderer.prototype, 'destroy').mockImplementation(() => {})
  return {
    render, destroy, close,
    tick(time: number) { next?.(time) },
    dispose() {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    },
  }
}
