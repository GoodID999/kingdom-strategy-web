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
  function steps(x: number, y: number, radius: number, top: string) {
    oval(x, y + 4, radius + 1, edge)
    oval(x, y + 3, radius, shade)
    oval(x, y, radius, light)
    oval(x, y, radius - 2, top)
  }
  const arena = type === 'arena'
  if (type === 'plaza' || arena) {
    steps(80, 77, 74, stone)
    for (let i = 0; i < 24; i++) {
      const a = i * Math.PI / 12
      const x = Math.cos(a), y = Math.sin(a) * .38
      polygon(shade, 80 + 72 * x, 77 + 72 * y, 80 + 58 * x, 77 + 58 * y)
    }
    steps(80, 73, 58, arena ? shade : stone)
    if (!arena) {
      steps(80, 69, 33, water)
      oval(80, 68, 26, blue)
      steps(80, 65, 14, stone)
      polygon(stone, 75, 64, 77, 37, 83, 37, 85, 64)
      steps(80, 36, 19, water)
      polygon(light, 80, 34, 73, 24, 80, 10, 87, 24)
    }
    for (const x of [28, 132]) {
      polygon(stone, x - 4, 65, x - 3, 41, x + 3, 41, x + 4, 65)
      steps(x, 39, 7, stone)
      polygon(light, x, 39, x - 4, 33, x, 26, x + 4, 33)
    }
  } else if (type === 'shelter') {
    const timber = color('tab-badge'), canvas = color('text-primary')
    oval(80, 84, 70, edge)
    polygon(shade, 9, 77, 88, 51, 150, 79, 79, 110)
    polygon(stone, 15, 74, 88, 47, 145, 76, 79, 104)
    polygon(light, 24, 52, 52, 27, 83, 60, 83, 98, 24, 78)
    polygon(shade, 83, 58, 137, 42, 137, 77, 83, 98)
    polygon(timber, 18, 55, 49, 21, 105, 7, 142, 42, 82, 65, 50, 32, 22, 60)
    polygon(canvas, 19, 51, 49, 17, 105, 4, 143, 39, 82, 59, 50, 26, 23, 56)
    polygon(stone, 49, 17, 105, 4, 143, 39, 82, 59)
    polygon(light, 49, 16, 105, 3, 110, 6, 53, 21)
    for (let i = 0; i < 3; i++) {
      const x = 91 + 15 * i, y = 64 - 5 * i
      polygon(edge, x,y, x+10,y-3, x+10,y+11, x,y+14)
      polygon(light, x+2,y+1, x+7,y, x+7,y+8, x+2,y+10)
    }
    polygon(edge, 36, 82, 36, 58, 69, 68, 69, 92)
    polygon(shade, 38, 82, 38, 61, 48, 64, 48, 85)
    polygon(stone, 35, 81, 69, 92, 56, 99, 22, 87)
    polygon(timber, 30, 55, 37, 57, 37, 85, 30, 83)
    polygon(timber, 69, 66, 76, 68, 76, 97, 69, 94)
    polygon(canvas, 30, 50, 78, 65, 69, 73, 21, 58)
    polygon(timber, 48, 30, 61, 34, 61, 49, 54, 53, 48, 45)
    ctx.fillStyle = light
    ctx.fillRect(53, 34, 3, 13)
    ctx.fillRect(49, 39, 11, 3)
  } else {
    const tower = type === 'tower' || type === 'seminary'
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
  }
  ctx.restore()
}
