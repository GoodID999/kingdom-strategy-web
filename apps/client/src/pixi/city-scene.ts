import { Sprite, WebGLRenderer } from 'pixi.js'
import type { HudCity } from '../components/hud/hud-model'
import { SceneTextures, loadScene, type Building } from './asset-loader'
import { bindCamera } from './camera'
import { buildCitySprites } from './city-art'
import { createCityStage, createRenderLoop } from './render-lifecycle'

interface CityEvents {
  now: () => number
  ready: () => void
  select: (slotId: string, building?: Building) => void
  fail: (reason: 'webgl' | 'assets') => void
}

export function mountCity(canvas: HTMLCanvasElement, events: CityEvents, covered: boolean, city: HudCity) {
  const textures = new SceneTextures()
  const { signal } = textures
  const layers = createCityStage()
  let renderer: WebGLRenderer | undefined
  let art: ReturnType<typeof buildCitySprites> | undefined
  let loop: ReturnType<typeof createRenderLoop> | undefined
  let camera: ReturnType<typeof bindCamera> | undefined

  function destroy() {
    if (signal.aborted) return
    loop?.destroy()
    textures.destroy()
    layers.stage.destroy({ children: true })
    renderer?.destroy()
  }

  function fail(reason: 'webgl' | 'assets') {
    if (signal.aborted) return
    destroy()
    events.fail(reason)
  }

  async function start() {
    let reason: 'webgl' | 'assets' = 'assets'
    try {
      const { terrain, buildings, width, height } = await loadScene(signal)
      signal.throwIfAborted()
      reason = 'webgl'
      const options = { alpha: false, stencil: true }
      const context = canvas.getContext('webgl2', options) ?? canvas.getContext('webgl', options)
      if (!context || !('getExtension' in context)) return fail('webgl')
      const gl = new WebGLRenderer()
      try {
        await gl.init({ canvas, width, height, skipExtensionImports: true })
      } catch (error) {
        context.getExtension('WEBGL_lose_context')?.loseContext()
        throw error
      }
      if (signal.aborted) return gl.destroy()
      renderer = gl
      canvas.addEventListener('webglcontextlost', () => fail('webgl'), { signal })

      reason = 'assets'
      const base = await textures.image(0, terrain)
      signal.throwIfAborted()
      const ground = new Sprite({ texture: base, anchor: 0, x: 0, y: 0, zIndex: 0 })
      ground.setSize(width, height)
      layers.terrain.addChild(ground)
      loop = createRenderLoop(time => {
        try {
          camera?.update()
          art?.animate(time, width, height, events.now())
          gl.render(layers.stage)
        } catch {
          fail('webgl')
        }
      }, covered)

      const parts = await Promise.all(buildings.map(async building => {
        const [body, shadow] = await Promise.all([
          textures.image(1, building.body), textures.image(1, building.shadow),
        ])
        return { building, body, shadow }
      }))
      signal.throwIfAborted()
      art = buildCitySprites(layers, textures, parts)
      camera = bindCamera(canvas, layers.stage, art.targets, loop.interact, art.hover,
        plot => events.select(plot.slotId, buildings.find(b => b.slotId === plot.slotId)), signal)
      art.sync(city)
      loop.interact()
      events.ready()
    } catch {
      fail(reason)
    }
  }
  void start()
  return {
    destroy,
    reset() { camera?.reset() },
    sync(next: HudCity) {
      city = next
      if (!art) return
      camera?.cancel()
      art.sync(city)
      loop?.interact()
    },
    cover(value: boolean) {
      covered = value
      if (value) camera?.cancel()
      loop?.cover(value)
    },
  }
}
