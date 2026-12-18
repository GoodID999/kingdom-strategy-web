import { Sprite, type Texture } from 'pixi.js'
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
  const item = new Sprite(texture)
  item.position.set(rect.x, rect.y)
  item.setSize(rect.width, rect.height)
  return item
}

export function buildCitySprites(layers: Layers, textures: SceneTextures,
  parts: { building: Building, body: Texture, shadow: Texture }[]) {
  const styles = getComputedStyle(document.documentElement)
  const token = (name: string) => styles.getPropertyValue('--ks-' + name).trim()
  const gold = token('gold-bright')
  const font = token('font-body')
  const targets: { building: Plot, label: Rect, plaque?: Sprite }[] = parts.map(({ building, body, shadow }) => {
    layers.roads.addChild(sprite(shadow, building.shadow.rect))
    const item = layers.buildings.addChild(sprite(body, building.body.rect))
    item.label = building.id
    item.zIndex = building.y

    const name = zhTW.buildings[building.id]
    const level = interpolate(hudCopy.level, { level: building.level })
    const width = 44 + name.length * 12
    const label = { x: building.x - width / 2, y: building.y + 2, width, height: 22 }
    const plaque = textures.paint(1, width * 2, label.height * 2, ctx => {
      ctx.scale(2, 2)
      ctx.beginPath()
      ctx.moveTo(4, 0.5)
      ctx.lineTo(width - 4, 0.5)
      ctx.lineTo(width - 0.5, 4)
      ctx.lineTo(width - 0.5, 18)
      ctx.lineTo(width - 4, 21.5)
      ctx.lineTo(4, 21.5)
      ctx.lineTo(0.5, 18)
      ctx.lineTo(0.5, 4)
      ctx.closePath()
      ctx.fillStyle = token('bg-hud-glass')
      ctx.fill()
      ctx.strokeStyle = token('gold-primary')
      ctx.stroke()
      ctx.textBaseline = 'middle'
      ctx.font = 'bold 12px ' + font
      ctx.fillStyle = token('text-primary')
      ctx.fillText(name, 8, 11.5)
      ctx.fillStyle = gold
      ctx.font = 'bold 11px ' + font
      ctx.fillText(level, width - 32, 11.5)
    })
    return { building, label, plaque: layers.labels.addChild(sprite(plaque, label)) }
  })

  // Additional fixed plots share the opening camera's pixel coordinate system.
  const anchors: Record<string, [number, number]> = {
    plaza: [470, 360], 'house.02': [190, 515], 'house.03': [310, 509],
    'house.04': [315, 599], 'house.05': [435, 602], barracks: [607, 457],
    range: [742, 405], stable: [902, 427], tower: [1030, 321], shelter: [523, 532],
    seminary: [698, 556], arena: [862, 550],
  }
  const marks: Sprite[] = []
  const countdowns: ((at: number) => void)[] = []
  let signature = ''
  function sync(city: HudCity) {
    const sites = city.sites ?? []
    const busy = new Map(city.queues.construction.map(j => [j.slotId, j]))
    const key = sites.map(s => [s.slotId, s.current?.level, busy.get(s.slotId)?.id].join(':')).join()
    if (signature === key) return
    signature = key
    countdowns.length = 0
    targets.splice(parts.length)
    for (const mark of marks.splice(0)) mark.destroy({ texture: true, textureSource: true })
    for (const part of targets) part.plaque!.visible = true
    for (const site of sites) {
      const working = busy.get(site.slotId)
      const built = site.current?.level
      const base = targets.find(t => t.building.slotId === site.slotId)
      const vacant = !built && !working
      const ready = (site.target?.hallRequired ?? 0) <= (sites.find(s => s.type === 'town-hall')?.current?.level ?? 0)
        && (site.target?.plazaRequired ?? 0) <= (sites.find(s => s.type === 'plaza')?.current?.level ?? 0)
      const labelText = buildingCopy.names[site.type] + ' ' + (working ? buildingCopy.working :
        built ? interpolate(hudCopy.level, { level: built }) : site.type === 'house' ? site.slotId.slice(-2) : buildingCopy.site)
      const w = Math.max(82, labelText.length * 12 + (working ? 86 : 14))
      let x: number, y: number
      if (base) {
        if (!working && built === 1) continue
        base.plaque!.visible = false
        x = base.building.body.rect.x + base.building.body.rect.width / 2
        y = base.label.y - 2
      } else {
        const point = anchors[site.type === 'house' ? 'house.' + site.slotId.slice(-2) : site.type]
        if (!point) continue
        x = point[0]
        y = point[1]
        const wide = site.type === 'plaza' || site.type === 'arena'
        const width = wide ? 112 : 64, height = wide ? 84 : 53
        const rect = { x: x - width / 2, y: y - height, width, height }
        const art = textures.paint(1, width * 2, height * 2, ctx => {
          ctx.scale(2, 2)
          const cx = width / 2, cy = height * .72
          if (vacant) ctx.filter = 'grayscale(1)'
          if (site.type === 'house') {
            const house = parts.find(p => p.building.id === 'morningstar.building.house.lv1')!
            ctx.drawImage(house.body.source.resource, 6, 9, 52, 43)
          } else paintSite(ctx, site.type, width, height)
          ctx.filter = 'none'
          if (working) {
            ctx.fillStyle = token('gold-primary')
            for (const px of [cx - 17, cx + 14]) ctx.fillRect(px, cy - 29, 3, 34)
            ctx.fillRect(cx - 20, cy - 25, 40, 3)
            ctx.fillRect(cx - 20, cy - 8, 40, 3)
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
        const body = layers.buildings.addChild(sprite(art, rect))
        body.zIndex = y
        body.alpha = vacant && !ready ? .55 : 1
        marks.push(body)
        targets.push({ building: { slotId: site.slotId, body: { rect } },
          label: { x: x - w / 2, y: y + 2, width: w, height: 22 } })
      }
      // Repaint the same small canvas once per displayed second. Keep the hit area and texture stable.
      const paint = (ctx: CanvasRenderingContext2D, seconds?: number) => {
        ctx.clearRect(0, 0, w, 22)
        ctx.fillStyle = token('bg-hud-glass')
        ctx.fillRect(0, 0, w, 22)
        ctx.strokeStyle = token(working ? 'gold-primary' : 'gold-muted')
        ctx.strokeRect(.5, .5, w - 1, 21)
        ctx.font = 'bold 12px ' + font
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = working ? gold : token(vacant && ready ? 'success-text' : 'text-primary')
        ctx.fillText(labelText, working ? (w - 70) / 2 : w / 2, working ? 9 : 11)
        if (working && seconds !== undefined) {
          const text = formatDuration(seconds, (days, time) => interpolate(zhTW.ui.durationDays, { days, time }))
          ctx.fillText(text, w - 37, 9)
          const duration = working.endsAt - working.startedAt
          const fraction = Math.max(0, 1 - seconds * 1000 / Math.max(1, duration))
          ctx.fillStyle = token('bg-obsidian')
          ctx.fillRect(4, 16, w - 8, 4)
          ctx.fillStyle = gold
          ctx.fillRect(4, 16, (w - 8) * fraction, 4)
        }
      }
      const plate = textures.paint(1, w * 2, 44, ctx => {
        ctx.scale(2, 2)
        paint(ctx)
        if (working) {
          let last = -1
          countdowns.push(at => {
            const seconds = remainingSeconds(working.endsAt, at)
            if (seconds === last) return
            last = seconds
            paint(ctx, seconds)
            plate.source.update()
          })
        }
      })
      const label = { x: x - w / 2, y: y + 2, width: w, height: 22 }
      if (base) base.label = label
      marks.push(layers.labels.addChild(sprite(plate, label)))
    }
  }

  let outline: Sprite | undefined
  function hover(building?: Plot) {
    outline?.destroy({ texture: true, textureSource: true })
    outline = undefined
    if (!building) return
    const { x, y, width, height } = building.body.rect
    const part = parts.find(p => p.building === building)
    if (!part) {
      const halo = textures.paint(2, width, height, ctx => {
        ctx.strokeStyle = gold
        ctx.strokeRect(1, 1, width - 2, height - 2)
      })
      outline = layers.selection.addChild(sprite(halo, building.body.rect))
      return
    }
    const image: ImageBitmap = part.body.source.resource
    const halo = textures.paint(2, width * 2 + 32, height * 2 + 32, ctx => {
      for (let i = 0; i < 12; i++) {
        const angle = i * Math.PI / 6
        ctx.drawImage(image, 16 + 4 * Math.cos(angle), 16 + 4 * Math.sin(angle), width * 2, height * 2)
      }
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = gold
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      ctx.globalCompositeOperation = 'destination-out'
      ctx.drawImage(image, 16, 16, width * 2, height * 2)
      ctx.globalCompositeOperation = 'destination-over'
      ctx.shadowBlur = 10
      ctx.shadowColor = gold
      ctx.drawImage(ctx.canvas, 0, 0)
    })
    outline = layers.selection.addChild(sprite(halo, { x: x - 8, y: y - 8, width: width + 16, height: height + 16 }))
  }

  const forge = parts.find(part => part.building.id === 'morningstar.building.forge.lv1')!.building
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
