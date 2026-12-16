import { Sprite, type Texture } from 'pixi.js'
import { interpolate } from '../i18n/interpolate'
import { hudCopy, zhTW } from '../i18n/zh-TW'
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
  const targets = parts.map(({ building, body, shadow }) => {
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
    layers.labels.addChild(sprite(plaque, label))
    return { building, label }
  })

  let outline: Sprite | undefined
  function hover(building?: Building) {
    outline?.destroy({ texture: true, textureSource: true })
    outline = undefined
    if (!building) return
    const { x, y, width, height } = building.body.rect
    const image: ImageBitmap = parts.find(part => part.building === building)!.body.source.resource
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
  function animate(now: number, width: number, height: number) {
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
  return { targets, hover, animate }
}
