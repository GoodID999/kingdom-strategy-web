import { WebGLRenderer } from 'pixi.js'
import { marching } from './march-motion'
import type { MarchState, WorldCell } from '@kingdom/shared'
import type { HudCity } from '../components/hud/hud-model'
import { SceneTextures, type Rect } from './asset-loader'
import { createRenderLoop, createWorldStage } from './render-lifecycle'
import { createWorldArt } from './world-map-art'
import { camera, key, sameTarget, screen, validPoint, type Point, type Scale, type WorldData } from './world-map-model'

interface Events {
  now: () => number
  viewport: (view: Rect, scale: Scale) => void
  select: (cell?: WorldCell) => void
  state: (value: 'ready' | 'loading' | 'webgl' | 'error') => void
  changed: () => void
  error: (reason: unknown) => void
}

export function mountWorld(canvas: HTMLCanvasElement, data: WorldData, cities: readonly HudCity[],
  home: Point, events: Events, covered: boolean) {
  const { map } = data
  const textures = new SceneTextures('world')
  const { signal } = textures
  const layers = createWorldStage()
  let renderer: WebGLRenderer | undefined
  let art: ReturnType<typeof createWorldArt> | undefined
  let loop: ReturnType<typeof createRenderLoop> | undefined
  let scale: Scale = 'near'
  let center: Point = { x: home.x, y: home.y }
  let view = camera(map, center, scale)
  let goal = view, from = view, started = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let query: AbortController | undefined
  let selection: WorldCell | undefined
  let marches: readonly MarchState[] = []
  let cells: WorldCell[] = []
  let drag: { id: number, point: Point, origin: Point, moved: boolean } | undefined

  function destroy() {
    if (signal.aborted) return
    clearTimeout(timer)
    query?.abort()
    loop?.destroy()
    layers.stage.destroy({ children: true })
    renderer?.destroy()
    textures.destroy()
    data.clear()
  }
  function fail() {
    if (signal.aborted) return
    destroy()
    events.state('webgl')
  }
  function reconcile() {
    const previous = selection
    if (!previous) return
    const current = cells.find(cell => key(cell) === key(previous))
    if (sameTarget(previous, current)) {
      selection = current
    } else {
      selection = undefined
      art?.highlight()
      events.changed()
    }
    events.select(selection)
  }

  async function load(refresh = false, city?: HudCity) {
    if (!art || signal.aborted) return
    query?.abort()
    const request = new AbortController()
    query = request
    let result: WorldCell[]
    try {
      const pin = city ?? selection
      if (scale !== 'full') result = await data.load(goal, request.signal, refresh)
      else if (pin) result = await data.load({ x: pin.x, y: pin.y, width: 1, height: 1 }, request.signal, refresh)
      else result = []
    } catch (error) {
      if (request.signal.aborted) return
      request.abort()
      cells = []
      art.rebuild(cells, scale)
      reconcile()
      events.state('error')
      events.error(error)
      return
    }
    if (request.signal.aborted) return
    cells = result.filter(cell => !cell.expires_at || Date.parse(cell.expires_at) > events.now())
    art.rebuild(cells, scale)
    if (city) {
      selection = cells.find(cell => cell.city_id === city.id && cell.x === city.x && cell.y === city.y)
      if (!selection) events.changed()
      art.highlight(selection)
    }
    reconcile()
    events.state('ready')
  }

  function move(point: Point, mode: Scale, instant = false) {
    center = { x: Math.min(map.width - 1, Math.max(0, point.x)), y: Math.min(map.height - 1, Math.max(0, point.y)) }
    scale = mode
    from = view
    goal = camera(map, center, scale)
    started = performance.now()
    if (instant) view = goal
    loop?.interact()
    clearTimeout(timer)
    query?.abort()
    timer = setTimeout(() => void load().catch(fail), 100)
    if (!drag) events.viewport(goal, scale)
  }
  function locate(point: Point, jump: boolean) {
    if (!validPoint(map, point)) return
    art?.highlight(point)
    move(point, jump ? 'near' : scale === 'full' ? 'region' : scale, jump)
  }
  function position(event: MouseEvent) {
    const bounds = canvas.getBoundingClientRect()
    return { x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height }
  }
  function cancel() {
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id)
    drag = undefined
  }
  canvas.addEventListener('pointerdown', event => {
    art?.hover()
    if (event.button !== 0 || drag || covered) return
    canvas.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, point: position(event), origin: center, moved: false }
  }, { signal })
  canvas.addEventListener('pointermove', event => {
    if (!drag && !covered && scale !== 'full') {
      const p = position(event)
      const x = Math.floor(view.x + p.x * view.width), y = Math.floor(view.y + p.y * view.height)
      art?.hover(cells.find(c => c.x === x && c.y === y && c.target_id))
      return
    }
    if (event.pointerId !== drag?.id || scale === 'full') return
    const p = position(event)
    const dx = p.x - drag.point.x, dy = p.y - drag.point.y
    if (Math.hypot(dx * screen.width, dy * screen.height) > 4) drag.moved = true
    if (drag.moved) move({ x: drag.origin.x - dx * goal.width, y: drag.origin.y - dy * goal.height }, scale, true)
  }, { signal })
  canvas.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId || covered) return
    const { point, moved } = drag
    cancel()
    events.viewport(goal, scale)
    const p = position(event)
    if (moved || Math.hypot((p.x - point.x) * screen.width, (p.y - point.y) * screen.height) > 4) return
    const at = { x: Math.floor(view.x + p.x * view.width), y: Math.floor(view.y + p.y * view.height) }
    if (!validPoint(map, at)) return
    if (scale === 'full') {
      const distance = (city: HudCity) => Math.hypot(
        city.x + 0.5 - (view.x + p.x * view.width), city.y + 0.5 - (view.y + p.y * view.height))
      const closest = cities.filter(city => city.status === 'on_map').sort((a, b) => distance(a) - distance(b))[0]
      if (closest && distance(closest) <= Math.max(0.72, map.height / 36)) {
        clearTimeout(timer)
        void load(false, closest).catch(fail)
      } else locate(at, false)
      return
    }
    const target = cells.find(cell => key(cell) === key(at))
    art?.highlight(at)
    if (target?.city_id || target?.target_id && Date.parse(target.expires_at!) > events.now()) {
      selection = target
      events.select(target)
    }
  }, { signal })
  canvas.addEventListener('pointerleave', () => art?.hover(), { signal })
  canvas.addEventListener('pointercancel', cancel, { signal })
  canvas.addEventListener('lostpointercapture', cancel, { signal })
  document.addEventListener('visibilitychange', cancel, { signal })
  canvas.addEventListener('wheel', event => {
    event.preventDefault()
    if (drag || covered) return
    const modes: Scale[] = ['near', 'region', 'full']
    const mode = modes[modes.indexOf(scale) + Math.sign(event.deltaY)]
    if (mode) move(center, mode)
  }, { signal, passive: false })

  function tick(time: number) {
    try {
      if (view !== goal) {
        const progress = Math.min(1, Math.max(0, time - started) / 260)
        const ease = (a: number, b: number) => b + (a - b) * (1 - progress) ** 3
        view = progress === 1 ? goal : { x: ease(from.x, goal.x), y: ease(from.y, goal.y),
          width: ease(from.width, goal.width), height: ease(from.height, goal.height) }
      }
      const now = events.now()
      art!.paint(view, now)
      renderer!.render(layers.stage)
    } catch {
      fail()
    }
  }

  async function start() {
    const options = { alpha: false, stencil: true }
    const context = canvas.getContext('webgl2', options) ?? canvas.getContext('webgl', options)
    if (!context || !('getExtension' in context)) return fail()
    const gl = new WebGLRenderer()
    try {
      art = createWorldArt(canvas, layers, textures, map, cities)
      art.setMarches(marches)
      await gl.init({ canvas, ...screen, background: art.background, skipExtensionImports: true })
    } catch {
      context.getExtension('WEBGL_lose_context')?.loseContext()
      return fail()
    }
    if (signal.aborted) return gl.destroy()
    renderer = gl
    canvas.addEventListener('webglcontextlost', fail, { signal })
    loop = createRenderLoop(tick, covered, () => marches.some(m => marching(m) && events.now() < Date.parse(m.arrivesAt)))
    await load()
  }
  void start().catch(fail)
  return {
    destroy, locate,
    setMarches(rows: readonly MarchState[]) {
      const outbound = rows.find(m => m.status === 'marching_outbound' && !marches.some(old => old.marchId === m.marchId))
      marches = rows
      art?.setMarches(rows)
      if (outbound && renderer && !document.hidden) {
        move({ x: (outbound.originX + outbound.targetX) / 2, y: (outbound.originY + outbound.targetY) / 2 },
          Math.abs(outbound.targetY-outbound.originY) <= 4 && Math.abs(outbound.targetX-outbound.originX) <= 7 ? 'near' : 'region')
      }
    },
    async inspect(point: Point & { targetId: string }) {
      locate(point, true)
      clearTimeout(timer)
      await load(true)
      if (signal.aborted || query?.signal.aborted) return
      const cell = cells.find(c => c.target_id === point.targetId && c.x === point.x && c.y === point.y)
      if (!cell) return events.changed()
      selection = cell
      art?.highlight(cell)
      tick(performance.now())
      events.select(cell)
    },
    zoom: (mode: Scale) => move(center, mode),
    close() {
      selection = undefined
      art?.highlight()
    },
    cover(value: boolean) {
      covered = value
      if (covered) { cancel(); art?.hover() }
      loop?.cover(value)
    },
    refresh() { void load(true).catch(fail) },
    wake() {
      if (scale !== 'full' && data.needsRefresh(goal)) void load().catch(fail)
    },
    expire(now: number) {
      if (document.hidden || !cells.some(cell => cell.expires_at && Date.parse(cell.expires_at) <= now)) return
      cells = cells.filter(cell => !cell.expires_at || Date.parse(cell.expires_at) > now)
      art?.rebuild(cells, scale)
      reconcile()
      void load(true).catch(fail)
    },
  }
}
