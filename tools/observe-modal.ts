import type { Page } from 'playwright-core'

export async function observeModal(page:Page,path:string) {
  await page.evaluate(path=>{
    const intervals = new Set<number>(),timers = new Set<number>()
    const start = window.setInterval.bind(window),end = window.clearInterval.bind(window)
    const later = window.setTimeout.bind(window),clear = window.clearTimeout.bind(window)
    const controls = new Set<AbortSignal>()
    const request = window.fetch.bind(window)
    window.fetch = async (input,init)=>{
      const signal = init?.signal
      if (signal && String(input).includes(path)) controls.add(signal)
      try { return await request(input,init) }
      finally { if (signal) controls.delete(signal) }
    }
    window.setInterval = ((fn:()=>void,ms:number)=>{
      const id = start(fn,ms)
      intervals.add(id)
      return id
    }) as typeof window.setInterval
    window.clearInterval = ((id:number)=>{ intervals.delete(id);end(id) }) as typeof window.clearInterval
    window.setTimeout = ((fn:()=>void,ms:number,...args:[])=>{
      const id = later(()=>{ timers.delete(id);fn(...args) },ms)
      timers.add(id)
      return id
    }) as typeof window.setTimeout
    window.clearTimeout = ((id:number)=>{timers.delete(id);clear(id)}) as typeof window.clearTimeout
    let cls = 0
    const shifts:object[] = []
    new PerformanceObserver(list=>{
      for (const entry of list.getEntries() as (PerformanceEntry & {hadRecentInput:boolean,value:number})[]) {
        if (!entry.hadRecentInput) {
          cls+=entry.value
          shifts.push({value:entry.value,at:entry.startTime,sources:(entry as unknown as {
            sources:{node?:Element,previousRect:DOMRect,currentRect:DOMRect}[]
          }).sources.map(s=>[s.node?.className,s.previousRect.x,s.previousRect.y,s.currentRect.x,s.currentRect.y])})
        }
      }
    }).observe({type:'layout-shift'})
    Object.assign(window,{ modalStats:()=>({intervals:intervals.size,timers:timers.size,
      requests:[...controls].filter(s=>!s.aborted).length,cls,...(cls && { shifts })}) })
  },path)
}
