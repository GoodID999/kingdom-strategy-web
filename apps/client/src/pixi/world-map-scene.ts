import { WebGLRenderer } from 'pixi.js'
import { marching } from './march-motion'
import type { MarchState, WorldCell } from '@kingdom/shared'
import type { HudCity } from '../components/hud/hud-model'
import { SceneTextures, worldFrames, type Rect } from './asset-loader'
import { createRenderLoop, createWorldStage } from './render-lifecycle'
import { createWorldArt } from './world-map-art'
import { midpoint, project, screen, tileAt, tileWidth, unproject } from './projection'
import { camera, key, sameTarget, validPoint, type Point, type Scale, type WorldData } from './world-map-model'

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
  // Only a mounted detail view needs off-screen grove owners and badge exclusions.
  const margin = 2
  const textures = new SceneTextures('world')
  const { signal } = textures
  const layers = createWorldStage()
  let renderer: WebGLRenderer | undefined
  let art: ReturnType<typeof createWorldArt> | undefined
  let loop: ReturnType<typeof createRenderLoop> | undefined
  let scale: Scale = 'near'
  let center: Point = { x: home.x, y: home.y }
  let view: Rect = camera(map, center, scale)
  let goal = view, from = view, started = 0
  let rendered = view
  let awaitingDetail: 'jump' | 'zoom' | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let query: AbortController | undefined
  let selection: WorldCell | undefined
  let focus: Point | undefined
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
      focus = undefined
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
      if (scale !== 'full') result = await data.load(goal, request.signal, refresh, margin)
      else if (pin) result = await data.load({ x: pin.x, y: pin.y, width: 1, height: 1 }, request.signal, refresh)
      else result = []
    } catch (error) {
      if (request.signal.aborted) return
      request.abort()
      awaitingDetail = undefined
      cells = []
      art.rebuild(cells, scale, goal, center)
      reconcile()
      events.state('error')
      events.error(error)
      return
    }
    if (request.signal.aborted) return
    if (awaitingDetail === 'jump') view = goal
    if (awaitingDetail === 'zoom') started = performance.now()
    awaitingDetail = undefined
    rendered = goal
    cells = result.filter(cell => !cell.expires_at || Date.parse(cell.expires_at) > events.now())
    art.rebuild(cells, scale, goal, center)
    if (scale !== 'full') art.highlight(selection ?? focus)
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
    art?.hover()
    awaitingDetail = !instant && mode !== 'full' && (mode !== scale || awaitingDetail) ? 'zoom' : undefined
    scale = mode
    from = view
    goal = camera(map, center, scale)
    started = performance.now()
    // Request the next AOI before the outer grove owners enter the screen.
    // Keep the last complete frame on large jumps until the new pages arrive.
    const offset = project(rendered, midpoint(goal))
    const travel = Math.max(Math.abs(offset.x - screen.width/2), Math.abs(offset.y - screen.height/2)) / tileWidth(rendered)
    const cached = instant && !!drag && travel > .75 && !data.needsRefresh(goal, margin)
    if (instant) {
      if (travel <= 1) view = goal
      else awaitingDetail = 'jump'
    }
    loop?.interact()
    clearTimeout(timer)
    query?.abort()
    const delay = mode === 'full' ? 260 : cached ? 0 : 100
    timer = setTimeout(() => void load().catch(fail), delay)
    if (!drag) events.viewport(goal, scale)
  }
  function locate(point: Point, jump: boolean) {
    if (!validPoint(map, point)) return
    focus = point
    art?.highlight(point)
    move(point, jump ? 'near' : scale === 'full' ? 'region' : scale, jump)
  }
  function position(event: MouseEvent) {
    const bounds = canvas.getBoundingClientRect()
    return { x: (event.clientX - bounds.left) * screen.width / bounds.width,
      y: (event.clientY - bounds.top) * screen.height / bounds.height }
  }
  function pick(p: Point) {
    const at = tileAt(view, p)
    const cell = cells.find(c => c.x === at.x && c.y === at.y)
    if (cell?.city_id || cell?.target_id) return cell
    // Include the upper part of tall sprites and the corners of 32px markers.
    return art?.hit(view, p) ?? cell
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
      const cell = pick(position(event))
      art?.hover(cell?.target_id ? cell : undefined)
      return
    }
    if (event.pointerId !== drag?.id) return
    const p = position(event)
    if (Math.hypot(p.x - drag.point.x, p.y - drag.point.y) > 4) drag.moved = true
    if (!drag.moved) return
    if (scale === 'full') {
      const at = tileAt(view, p)
      if (validPoint(map, at)) {
        center = at
        art?.frame(center)
      }
    } else {
      const start = unproject(goal, drag.point), end = unproject(goal, p)
      move({ x: drag.origin.x + start.x - end.x, y: drag.origin.y + start.y - end.y }, scale, true)
    }
  }, { signal })
  canvas.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId || covered) return
    const { point, moved } = drag
    cancel()
    events.viewport(goal, scale)
    const p = position(event)
    if (moved && scale === 'full') return move(center, 'near')
    if (moved || Math.hypot(p.x - point.x, p.y - point.y) > 4) return
    const at = tileAt(view, p)
    if (scale === 'full') {
      const distance = (city: HudCity) => {
        const pin = project(view, city)
        return Math.hypot(pin.x - p.x, pin.y - p.y)
      }
      const closest = cities.filter(city => city.status === 'on_map').sort((a, b) => distance(a) - distance(b))[0]
      if (closest && distance(closest) <= 16) {
        clearTimeout(timer)
        void load(false, closest).catch(fail)
      } else locate(at, false)
      return
    }
    const target = pick(p)
    if (!target && !validPoint(map, at)) return
    focus = target ?? at
    art?.highlight(focus)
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
      if (view !== goal && !awaitingDetail) {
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
    const [frames, brush] = await Promise.all([worldFrames(signal), textures.roadBrush()])
    if (signal.aborted) return
    const gl = new WebGLRenderer()
    try {
      art = createWorldArt(canvas, layers, textures, map, cities, frames, brush, data.seed)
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
      if (!covered && !document.hidden) tick(performance.now())
      events.select(cell)
    },
    zoom: (mode: Scale) => move(center, mode),
    close() {
      focus = undefined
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
      if (scale !== 'full' && data.needsRefresh(goal, margin)) void load().catch(fail)
    },
    expire(now: number) {
      if (document.hidden || !cells.some(cell => cell.expires_at && Date.parse(cell.expires_at) <= now)) return
      cells = cells.filter(cell => !cell.expires_at || Date.parse(cell.expires_at) > now)
      art?.rebuild(cells, scale, goal, center)
      reconcile()
      void load(true).catch(fail)
    },
  }
}
