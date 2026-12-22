export function observe() {
  const stats = { frames: 0, created: 0, deleted: 0, peak: 0, maxWidth: 0, maxHeight: 0, maxArea: [0,0],
    atlasUploads: [] as number[][], atlasDeleted: 0, atlasMipmaps: 0,
    hits: 0, misses: 0, peakPages: 0, debounce: [] as number[], visibility: [] as { hidden: boolean,frames: number,at: number }[] }
  Object.assign(window,{ stats })
  document.addEventListener('visibilitychange',()=>stats.visibility.push({
    hidden: document.hidden,frames: stats.frames,at: performance.now() }))
  const atlases = new Set<WebGLTexture>()
  const live = new Set<WebGLTexture>()
  const track = (w: number,h: number) => {
    if (!w || !h) return
    stats.maxWidth = Math.max(w,stats.maxWidth)
    stats.maxHeight = Math.max(h,stats.maxHeight)
    if (w*h>stats.maxArea[0]!*stats.maxArea[1]!) stats.maxArea = [w,h]
  }
  for (const gl of [WebGLRenderingContext.prototype,WebGL2RenderingContext.prototype]) {
    const create = gl.createTexture, remove = gl.deleteTexture, clear = gl.clear
    gl.createTexture = function() {
      const texture = create.call(this)
      if (texture) {
        live.add(texture)
        stats.created++
        stats.peak = Math.max(live.size,stats.peak)
      }
      return texture
    }
    const mipmap = gl.generateMipmap
    gl.generateMipmap = function(target) {
      if (target === this.TEXTURE_2D && atlases.has(this.getParameter(this.TEXTURE_BINDING_2D))) stats.atlasMipmaps++
      mipmap.call(this,target)
    }
    gl.deleteTexture = function(texture) {
      if (texture && atlases.delete(texture)) stats.atlasDeleted++
      if (texture && live.delete(texture)) stats.deleted++
      remove.call(this,texture)
    }
    gl.clear = function(mask) {
      if (mask & this.COLOR_BUFFER_BIT && this.canvas instanceof HTMLCanvasElement && this.canvas.isConnected) stats.frames++
      clear.call(this,mask)
    }
    for (const key of ['texImage2D','texSubImage2D','texStorage2D'] as const) {
      if (!(key in gl)) continue
      const original = Reflect.get(gl,key)
      Reflect.set(gl,key,function(this: WebGLRenderingContext,...params: unknown[]) {
        const src = params.at(-1) as { width?: number,height?: number } | null
        const offset = key==='texSubImage2D' ? 4 : 3
        const w = src?.width || Number(params[offset]), h = src?.height || Number(params[offset+1])
        track(w,h)
        if (w === 1024 && (h === 512 || h === 1024) && this.canvas instanceof HTMLCanvasElement &&
            this.canvas.closest('[data-scene=world]')) {
          const texture = this.getParameter(this.TEXTURE_BINDING_2D)
          if (texture && !atlases.has(texture)) {
            atlases.add(texture)
            stats.atlasUploads.push([w,h])
          }
        }
        return Reflect.apply(original,this,params)
      })
    }
  }
  // Each completed AOI page is promoted once. Reusing the same page object identifies a hit.
  const pages = new WeakSet<object>()
  const set = Map.prototype.set
  Map.prototype.set = function(key,value) {
    if (typeof key==='string' && /^\d+,\d+$/.test(key) && Array.isArray(value?.cells) && typeof value.until==='number') {
      if (pages.has(value)) stats.hits++
      else stats.misses++
      pages.add(value)
      queueMicrotask(()=>{ stats.peakPages = Math.max(stats.peakPages,this.size) })
    }
    return set.call(this,key,value)
  }
  let lastDrag = 0
  document.addEventListener('pointermove', e => {
    if (e.buttons && document.querySelector('[data-scene=world]')) lastDrag = performance.now()
  },true)
  const original = window.fetch
  window.fetch = (url,init) => {
    if (lastDrag && String(url).endsWith('/world/aoi')) {
      stats.debounce.push(performance.now()-lastDrag)
      lastDrag = 0
    }
    return original(url,init)
  }
  return stats
}
