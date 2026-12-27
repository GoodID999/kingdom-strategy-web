import type { BuildingSite } from '@kingdom/shared'

// Same miniature for the city and the detail panel until a painted asset exists.
export function paintSite(ctx: CanvasRenderingContext2D, type: BuildingSite['type'], width: number, height: number) {
  const style = getComputedStyle(document.documentElement)
  const color = (key: string) => style.getPropertyValue('--ks-' + key).trim()
  const stone = color('map-stone'), shade = color('map-earth'), edge = color('bg-obsidian')
  const light = color('gold-bright'), blue = color('map-roof'), water = color('map-sea')
  const roof = type === 'barracks' || type === 'stable' ? color('map-leaf') : blue
  ctx.save()
  ctx.scale(width / 160, height / 112)
  function oval(x: number, y: number, radius: number, fill: string) {
    ctx.beginPath()
    ctx.ellipse(x, y, radius, radius * .38, 0, 0, Math.PI * 2)
    ctx.fillStyle = fill
    ctx.fill()
  }
  function polygon(fill: string, ...points: number[]) {
    ctx.beginPath()
    ctx.moveTo(points[0]!, points[1]!)
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!)
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    ctx.strokeStyle = shade
    ctx.stroke()
  }
  const tower = type === 'tower'
  const top = tower ? 33 : 53
  const left = tower ? 49 : 24, right = 160 - left
  oval(80, 87, 64, shade)
  polygon(stone, left, top, 80, top + 7, 80, 102, left, 88)
  polygon(shade, 80, top + 7, right, top, right, 88, 80, 102)
  polygon(roof, left - 7, top, 69, top - 29, 80, top + 10)
  polygon(blue, 69, top - 29, right + 7, top, 80, top + 10)
  polygon(edge, 56, 96, 56, 77, 64, 73, 72, 80, 72, 100)
  for (let x = 88; x < right - 4; x += 12) {
    ctx.fillStyle = light
    ctx.fillRect(x, top + 12, 4, 8)
  }
  if (!tower) {
    ctx.fillStyle = shade
    ctx.fillRect(106, 9, 3, 53)
    polygon(type === 'range' ? water : light, 109, 9, 139, 15, 109, 23)
  }
  ctx.restore()
}
