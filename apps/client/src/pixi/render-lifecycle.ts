import { Container } from 'pixi.js'

function createLayers() {
  const stage = new Container({ sortableChildren: true })
  function layer(label: string, zIndex: number) {
    return stage.addChild(new Container({ label, zIndex, sortableChildren: ['buildings', 'entities', 'shadows'].includes(label) }))
  }
  return { stage, layer }
}

export function createWorldStage() {
  const { stage, layer } = createLayers()
  return {
    stage, terrain: layer('terrain', 0), roads: layer('roads', 1), shadows: layer('shadows', 2),
    entities: layer('entities', 3), selection: layer('selection', 4), vfx: layer('vfx', 5), labels: layer('labels', 6),
  }
}

export function createCityStage() {
  const { stage, layer } = createLayers()
  return {
    stage,
    terrain: layer('terrain', 0),
    roads: layer('roads', 1),
    buildings: layer('buildings', 2),
    selection: layer('selection', 3),
    vfx: layer('vfx', 4),
    labels: layer('labels', 5),
  }
}

// The renderer has no Application ticker. Only this loop submits frames.
export function createRenderLoop(draw: (time: number) => void, initiallyCovered: boolean, animating = () => false) {
  let covered = initiallyCovered
  let stopped = false
  let frame: number | undefined
  let activeUntil = 0
  let last = -Infinity

  function tick(time: number) {
    frame = undefined
    if (stopped || covered || document.hidden) return
    const interval = 1000 / (time < activeUntil || animating() ? 60 : 10)
    const elapsed = time - last
    if (elapsed >= interval - 0.5) {
      last = elapsed >= 2 * interval ? time : last + interval
      draw(time)
    }
    if (!stopped && !covered && !document.hidden) frame = requestAnimationFrame(tick)
  }

  function sync() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    last = -Infinity
    frame = stopped || covered || document.hidden ? undefined : requestAnimationFrame(tick)
  }

  document.addEventListener('visibilitychange', sync)
  sync()
  return {
    interact() {
      activeUntil = performance.now() + 350
    },
    cover(value: boolean) {
      if (covered === value) return
      covered = value
      sync()
    },
    destroy() {
      stopped = true
      document.removeEventListener('visibilitychange', sync)
      sync()
    },
  }
}
