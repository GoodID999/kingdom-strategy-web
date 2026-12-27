import { ColorMatrixFilter, Graphics, Sprite, type Texture } from 'pixi.js'
import 'pixi.js/filters'
import { cityFrame, resolveBuildingStageAsset } from '../assets'
import { cityPlot, wallPlot } from './city-layout'
import { paintSite } from './site-art'
import { interpolate } from '../i18n/interpolate'
import { formatDuration } from '../display-format'
import { remainingSeconds, type HudCity } from '../components/hud/hud-model'
import type { Building as Plot } from './camera'
import { buildingCopy, hudCopy, zhTW } from '../i18n/zh-TW'
import type { Building, SceneTextures, Rect } from './asset-loader'
import type { createCityStage } from './render-lifecycle'

type Layers = ReturnType<typeof createCityStage>

function sprite(texture: Texture, rect: Rect) {
  const item = new Sprite({ texture, anchor: 0 })
  item.position.set(rect.x, rect.y)
  item.setSize(rect.width, rect.height)
  return item
}

function atGround(texture: Texture, id: string, plot: ReturnType<typeof cityPlot>) {
  // Spritesheet already divided the frame by meta.scale. Override defaultAnchor once at the plot.
  const { anchor } = cityFrame(id)!
  return new Sprite({ texture, anchor, x: plot.x, y: plot.y })
}

function drawFrame(ctx: CanvasRenderingContext2D, texture: Texture, x: number, y: number, w: number, h: number) {
  const { frame, source } = texture
  const r = source.resolution
  ctx.drawImage(source.resource, frame.x * r, frame.y * r, frame.width * r, frame.height * r, x, y, w, h)
}

function wallPlan(layer: Layers['roads'], color: string) {
  const outline = layer.addChild(new Graphics())
  const points = [[812, 590], [761, 610], [680, 648], [534, 671], [400, 660], [288, 677],
    [156, 635], [100, 555], [128, 450], [132, 346], [110, 243], [165, 166], [273, 113],
    [397, 97], [488, 118], [588, 105], [712, 138], [756, 193], [780, 335],
    [848, 425], [856, 510], [812, 590]] as const
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1]!, [u, v] = points[i]!
    const steps = Math.ceil(Math.hypot(u - x, v - y) / 10)
    const dx = (u - x) / steps, dy = (v - y) / steps
    for (let j = 0; j < steps; j++) {
      outline.moveTo(x + j * dx, y + j * dy).lineTo(x + (j + .55) * dx, y + (j + .55) * dy)
    }
  }
  outline.stroke({ color, width: 1.5, alpha: .85 })
}

export function buildCitySprites(layers: Layers, textures: SceneTextures,
  buildings: Building[], images: ReadonlyMap<string, Texture>) {
  const styles = getComputedStyle(document.documentElement)
  const token = (name: string) => styles.getPropertyValue('--ks-' + name).trim()
  const gold = token('gold-bright'), font = token('font-body')
  const targets: { building: Plot, bounds: Rect }[] = []
  const countdowns: ((at: number) => void)[] = []
  const temporary: Texture[] = []
  const silhouettes = new Map<string, Sprite>()

  function label(plot: ReturnType<typeof cityPlot>, text: string, color: string, job?: HudCity['queues']['construction'][number]) {
    const w = Math.min(plot.label.width, Math.max(78, text.length * 12 + 16))
    const plate = textures.paint(1, w * 2, 48, ctx => {
      ctx.scale(2, 2)
      const paint = (seconds?: number) => {
        ctx.clearRect(0, 0, w, 24)
        ctx.fillStyle = token('bg-hud-glass')
        ctx.beginPath()
        ctx.roundRect(.5, .5, w - 1, 23, 4)
        ctx.fill()
        ctx.strokeStyle = token(job ? 'gold-primary' : 'gold-muted')
        ctx.stroke()
        ctx.font = 'bold 12px ' + font
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = color
        if (!job || seconds === undefined) return ctx.fillText(text, w / 2, 12, w - 8)
        const clock = formatDuration(seconds, (days, time) => interpolate(zhTW.ui.durationDays, { days, time }))
        ctx.fillText(clock, w / 2, 10, w - 8)
        const fraction = Math.max(0, 1 - seconds * 1000 / Math.max(1, job.endsAt - job.startedAt))
        ctx.fillRect(4, 18, (w - 8) * fraction, 3)
      }
      paint()
      if (job) {
        let last = -1
        countdowns.push(at => {
          const seconds = remainingSeconds(job.endsAt, at)
          if (seconds === last) return
          last = seconds
          paint(seconds)
          plate.source.update()
        })
      }
    })
    temporary.push(plate)
    layers.labels.addChild(sprite(plate, { ...plot.label, x: plot.x - w / 2, width: w }))
  }

  const opening = buildings.map(building => ({
    slotId: building.slotId, type: building.id.split('.')[2] as keyof typeof buildingCopy.names,
    current: { level: building.level }, target: undefined,
  }))
  let signature = ''
  function sync(city: HudCity) {
    const sites = city.sites?.length ? city.sites : opening
    const busy = new Map(city.queues.construction.map(j => [j.slotId, j]))
    const key = sites.map(s => [s.slotId, s.current?.level, busy.get(s.slotId)?.id].join(':')).join()
    if (signature === key) return
    signature = key
    hover()
    silhouettes.clear()
    countdowns.length = 0
    targets.length = 0
    for (const layer of [layers.buildings, layers.roads, layers.labels]) {
      for (const child of layer.removeChildren()) child.destroy()
    }
    for (const texture of temporary.splice(0)) texture.destroy(true)
    const level = (type: string) => sites.find(s => s.type === type)?.current?.level ?? 0
    for (const site of sites) {
      const { slotId, type } = site
      const plot = cityPlot(slotId)
      const working = busy.get(slotId)
      const built = site.current?.level
      const vacant = !built && !working
      const ready = (site.target?.hallRequired ?? 0) <= level('town-hall') &&
        (site.target?.plazaRequired ?? 0) <= level('plaza')
      const part = buildings.find(b => b.slotId === slotId)
      const { width, height } = plot.body
      const art = resolveBuildingStageAsset(type, built ?? 1).art
      let body: Sprite
      let shadow: Sprite | undefined
      if (art && cityFrame(art.id)) {
        body = atGround(images.get(art.id)!, art.id, plot)
        shadow = atGround(images.get(art.id + '.shadow')!, art.id + '.shadow', plot)
        if (vacant) {
          const gray = new ColorMatrixFilter()
          gray.desaturate()
          body.filters = [gray]
          body.once('destroyed', () => gray.destroy())
        }
      } else if (part) {
        shadow = sprite(images.get(part.id + '.shadow')!, part.shadow.rect)
        body = sprite(images.get(part.id)!, part.body.rect)
      } else if (built && art && images.has(art.id)) {
        const front = images.get(art.id)!, ground = images.get(art.id + '.shadow')!
        const ratio = Math.min(.5, width / front.width, height / front.height, width / ground.width)
        body = new Sprite(front)
        body.scale.set(ratio)
        body.position.set(plot.x - body.width / 2, plot.y - body.height)
        shadow = new Sprite(ground)
        shadow.scale.set(ratio)
        shadow.position.set(plot.x - shadow.width / 2, plot.y - shadow.height / 2)
      } else {
        const fallback = textures.paint(1, width * 2, height * 2, ctx => {
          ctx.scale(2, 2)
          if (vacant) ctx.filter = 'grayscale(1)'
          if (type === 'house') {
            drawFrame(ctx, images.get('morningstar.building.house.lv1')!, (width - 53) / 2, height - 44, 53, 44)
          } else paintSite(ctx, type, width, height)
          ctx.filter = 'none'
          const cx = width / 2
          if (working) {
            ctx.fillStyle = token('gold-primary')
            for (const px of [cx - 17, cx + 14]) ctx.fillRect(px, height - 39, 3, 34)
            ctx.fillRect(cx - 20, height - 35, 40, 3)
            ctx.fillRect(cx - 20, height - 18, 40, 3)
          } else if (vacant && ready) {
            ctx.beginPath()
            ctx.moveTo(cx - 6, 1)
            for (const [dx, dy] of [[6, 1], [6, 10], [12, 10], [0, 22], [-12, 10], [-6, 10]] as const) ctx.lineTo(cx + dx, dy)
            ctx.closePath()
            ctx.fillStyle = token('success-text')
            ctx.fill()
            ctx.strokeStyle = token('bg-obsidian')
            ctx.stroke()
          }
        })
        temporary.push(fallback)
        body = sprite(fallback, plot.body)
      }
      body.label = slotId
      body.zIndex = plot.y
      body.alpha = vacant && !ready ? .55 : 1
      layers.buildings.addChild(body)
      if (shadow) {
        shadow.alpha = body.alpha
        shadow.zIndex = 1
        shadow.label = slotId + '.shadow'
        layers.roads.addChild(shadow)
        silhouettes.set(slotId, body)
        if (vacant && ready) {
          const arrow = layers.buildings.addChild(new Graphics({ x: plot.x, y: plot.body.y + 1,
            zIndex: plot.y, eventMode: 'none', label: slotId + '.arrow' }))
          arrow.poly([-6, 0, 6, 0, 6, 9, 12, 9, 0, 21, -12, 9, -6, 9])
            .fill(token('success-text')).stroke({ color: token('bg-obsidian'), width: 1 })
        } else if (working && art && cityFrame(art.id)) {
          const scaffold = layers.buildings.addChild(new Graphics({ zIndex: plot.y, eventMode: 'none' }))
          const left = plot.x - 20, top = plot.y - 39
          for (const dx of [3, 34]) scaffold.rect(left + dx, top, 3, 34)
          for (const dy of [4, 21]) scaffold.rect(left, top + dy, 40, 3)
          scaffold.fill(token('gold-primary'))
        }
      }
      targets.push({ building: part ?? { slotId, body: { rect: plot.body } }, bounds: plot.bounds })
      const text = buildingCopy.names[type] + ' ' + (working ? buildingCopy.working :
        built ? interpolate(hudCopy.level, { level: built }) : type === 'house' ? slotId.slice(-2) : buildingCopy.site)
      label(plot, text, working ? gold : token(vacant && ready ? 'success-text' : 'text-primary'), working)
    }
    if (level('town-hall') >= 3) {
      wallPlan(layers.roads, gold)
      const { x, y } = wallPlot
      const gate = layers.buildings.addChild(new Graphics())
      gate.zIndex = y
      gate.circle(x, y - 16, 14).fill(token('bg-obsidian')).stroke({ color: gold, width: 1.5 })
        .moveTo(x - 7, y - 16).lineTo(x + 7, y - 16).moveTo(x, y - 23).lineTo(x, y - 9)
        .stroke({ color: gold, width: 2 })
      label(wallPlot, zhTW.innerCity.wall, gold)
      targets.push({ building: { slotId: wallPlot.slotId, body: { rect: wallPlot.body } }, bounds: wallPlot.bounds })
    }
  }

  let outline: Sprite | undefined
  function hover(building?: Plot) {
    outline?.destroy({ texture: true, textureSource: true })
    outline = undefined
    if (!building) return
    const body = silhouettes.get(building.slotId)
    if (!body) {
      const { width, height } = building.body.rect
      const halo = textures.paint(2, width, height, ctx => {
        ctx.strokeStyle = gold
        ctx.strokeRect(1, 1, width - 2, height - 2)
      })
      outline = layers.selection.addChild(sprite(halo, building.body.rect))
      return
    }
    const { texture, width, height } = body
    const x = body.x - width * body.anchor.x, y = body.y - height * body.anchor.y
    const w = Math.round(width * 2), h = Math.round(height * 2)
    const halo = textures.paint(2, w + 32, h + 32, ctx => {
      for (let i = 0; i < 12; i++) {
        const angle = i * Math.PI / 6
        drawFrame(ctx, texture, 16 + 4 * Math.cos(angle), 16 + 4 * Math.sin(angle), w, h)
      }
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = gold
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      ctx.globalCompositeOperation = 'destination-out'
      drawFrame(ctx, texture, 16, 16, w, h)
      ctx.globalCompositeOperation = 'destination-over'
      ctx.shadowBlur = 10
      ctx.shadowColor = gold
      ctx.drawImage(ctx.canvas, 0, 0)
    })
    outline = layers.selection.addChild(sprite(halo, { x: x - 8, y: y - 8, width: width + 16, height: height + 16 }))
  }

  const forge = buildings.find(b => b.id === 'morningstar.building.forge.lv1')!
  const flame = forge.body.rect
  const x = forge.x - flame.width * 0.06
  const y = forge.y - flame.height * 0.28
  let ember: Sprite | undefined
  let start: number | undefined
  function animate(now: number, width: number, height: number, gameTime: number) {
    for (const update of countdowns) update(gameTime)
    const { stage } = layers
    const px = stage.x + x * stage.scale.x
    const py = stage.y + y * stage.scale.y
    if (px < 0 || py < 0 || px > width || py > height) return
    start ??= now
    if (now - start < 500) return
    if (!ember) {
      const light = textures.paint(3, 48, 48, ctx => {
        const glow = ctx.createRadialGradient(24, 24, 0, 24, 24, 24)
        glow.addColorStop(0, gold)
        glow.addColorStop(0.5, token('gold-glow'))
        glow.addColorStop(1, 'transparent')
        ctx.fillStyle = glow
        ctx.fillRect(0, 0, 48, 48)
      })
      ember = layers.vfx.addChild(sprite(light, { x: x - 12, y: y - 12, width: 24, height: 24 }))
    }
    ember.alpha = 0.6 + 0.2 * Math.sin(now / 195) + 0.1 * Math.sin(now / 83)
  }
  return { targets, hover, animate, sync }
}
