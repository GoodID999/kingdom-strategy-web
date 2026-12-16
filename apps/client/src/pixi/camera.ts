import type { Container } from 'pixi.js'
import type { Rect } from './asset-loader'

interface Point { x: number, y: number }
interface View extends Point { scale: number }
export interface Building { slotId: string, body: { rect: Rect } }
interface Target { building: Building, label: Rect }

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
function contains(box: Rect, point: Point) {
  return point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height
}

export function bindCamera(canvas: HTMLCanvasElement, stage: Container, targets: Target[],
  interact: () => void, hover: (building?: Building) => void, select: (building: Building) => void,
  signal: AbortSignal) {
  const { width, height } = canvas
  const home = { x: 0, y: 0, scale: 1 }
  let view = home
  let goal = home
  let pointer: Point | undefined
  let drag: { id: number, start: Point, origin: View, moved: boolean, hit?: Building } | undefined
  let previous: Building | undefined

  function position(event: MouseEvent) {
    const bounds = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - bounds.left) * width / bounds.width,
      y: (event.clientY - bounds.top) * height / bounds.height,
    }
  }

  function bounded(x: number, y: number, scale: number): View {
    return { x: clamp(x, width * (1 - scale), 0), y: clamp(y, height * (1 - scale), 0), scale }
  }

  function hit(p: Point) {
    const point = { x: (p.x - view.x) / view.scale, y: (p.y - view.y) / view.scale }
    return (targets.findLast(t => contains(t.label, point)) ??
      targets.findLast(t => contains(t.building.body.rect, point)))?.building
  }

  function highlight() {
    const building = pointer && !drag?.moved ? hit(pointer) : undefined
    if (building !== previous) {
      previous = building
      hover(building)
      interact()
    }
    const cursor = drag?.moved ? 'grabbing' : building ? 'pointer' : view.scale > 1 ? 'grab' : 'default'
    if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor
  }

  function cancel() {
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id)
    drag = undefined
    pointer = undefined
    highlight()
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return
    canvas.setPointerCapture(event.pointerId)
    pointer = position(event)
    goal = view
    drag = { id: event.pointerId, start: pointer, origin: view, moved: false, hit: hit(pointer) }
    interact()
    highlight()
  }, { signal })
  canvas.addEventListener('pointermove', event => {
    if (drag && event.pointerId !== drag.id) return
    pointer = position(event)
    if (drag) {
      const dx = pointer.x - drag.start.x
      const dy = pointer.y - drag.start.y
      if (Math.hypot(dx, dy) > 4) drag.moved = true
      if (drag.moved) {
        const { x, y, scale } = drag.origin
        goal = bounded(x + dx, y + dy, scale)
        interact()
      }
    }
    highlight()
  }, { signal })
  canvas.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.id) return
    const { start, moved, hit: pressed } = drag
    drag = undefined
    pointer = position(event)
    canvas.releasePointerCapture(event.pointerId)
    interact()
    highlight()
    if (!moved && pressed && pressed === hit(pointer) && Math.hypot(pointer.x - start.x, pointer.y - start.y) <= 4) {
      select(pressed)
    }
  }, { signal })
  canvas.addEventListener('pointerleave', () => { if (!drag) cancel() }, { signal })
  canvas.addEventListener('lostpointercapture', event => { if (event.pointerId === drag?.id) cancel() }, { signal })
  canvas.addEventListener('pointercancel', cancel, { signal })
  canvas.addEventListener('wheel', event => {
    event.preventDefault()
    if (drag) return
    pointer = position(event)
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1
    const scale = clamp(goal.scale * Math.exp(-event.deltaY * unit * 0.002), 1, 2.5)
    const ratio = scale / goal.scale
    goal = bounded(pointer.x - (pointer.x - goal.x) * ratio, pointer.y - (pointer.y - goal.y) * ratio, scale)
    interact()
  }, { signal, passive: false })
  document.addEventListener('visibilitychange', cancel, { signal })
  signal.addEventListener('abort', cancel, { once: true })

  return {
    cancel,
    reset() {
      cancel()
      goal = home
      interact()
    },
    update() {
      if (view === goal) return
      if (view.scale === goal.scale || Math.abs(goal.scale - view.scale) < 0.001) {
        view = goal
      } else {
        const ease = (a: number, b: number) => a + (b - a) * 0.4
        view = { x: ease(view.x, goal.x), y: ease(view.y, goal.y), scale: ease(view.scale, goal.scale) }
      }
      stage.position.set(view.x, view.y)
      stage.scale.set(view.scale)
      highlight()
    },
  }
}
