import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Overview, Plaza } from '../../../server/src/modules/market/contract'
import { GameError, type MarketApi } from '../api/game-client'
import { createHudClock } from '../hud-clock'
import { formatDuration } from '../display-format'
import { interpolate } from '../i18n/interpolate'
import { zhTW } from '../i18n/zh-TW'

export type HudUpdate = Awaited<ReturnType<MarketApi['sync']>>
export function duration(seconds:number) {
  const value = formatDuration(seconds,(days,time)=>interpolate(zhTW.ui.durationDays,{ days,time }))
  return seconds<3600 ? value.slice(-5) : value
}

export function useMarketFeed<T extends Plaza & Partial<Pick<Overview,'orders'|'myOrders'>>>(props:{ api?:MarketApi,now:number,wake?:number,covered?:boolean },
  read:(api:MarketApi,signal:AbortSignal)=>Promise<{ data:T,revision:number }>,
  apply:(state:HudUpdate)=>void, report:(error:unknown)=>void) {
  const data = shallowRef<T>()
  const revision = ref(0)
  const failed = ref(false)
  const clock = createHudClock()
  const tick = ref(0)
  const remaining = (end:number)=>Math.max(0,Math.ceil((end-tick.value)/1000))
  const controllers = new Map<AbortController,number>()
  let reading:AbortController|undefined
  let closed = false
  let synced = 0
  const next = computed(()=>{
    const view = data.value
    if (!view) return Infinity
    const deadlines = view.caravans.map(c=>c.arrivesAtMs)
    for (const o of view.orders ?? []) deadlines.push(o.expiresAtMs)
    for (const o of view.myOrders ?? []) deadlines.push(o.expiresAtMs)
    return deadlines.reduce((a,b)=>Math.min(a,b),Infinity)
  })
  async function timed<R>(work:(signal:AbortSignal)=>Promise<R>,task=new AbortController()) {
    controllers.set(task,window.setTimeout(()=>task.abort(),8000))
    try {
      const result = await work(task.signal)
      task.signal.throwIfAborted()
      return result
    } finally {
      window.clearTimeout(controllers.get(task))
      controllers.delete(task)
    }
  }
  async function load() {
    if (closed || !props.api || props.covered) return
    reading?.abort()
    const task = reading = new AbortController()
    try {
      const result = await timed(signal=>read(props.api!,signal),task)
      if (closed || task!==reading) return
      if (synced!==result.revision) {
        const hud = await timed(props.api.sync,task)
        if (closed || task!==reading) return
        apply(hud)
        synced = result.revision
      }
      revision.value = result.revision
      failed.value = false
      clock.sync(result.data.serverTimeMs)
      tick.value = clock.now()
      data.value = result.data
    } catch (error) {
      if (closed || task!==reading) return
      if (error instanceof GameError && error.message==='INVALID_SESSION') report(error)
      failed.value = true
    } finally {
      if (reading===task) reading = undefined
    }
  }
  // Reuse the shell heartbeat. Only a crossed server deadline warrants another request.
  watch(()=>props.now,()=>{
    tick.value = clock.now()
    if (!reading && !failed.value && !document.hidden && tick.value>=next.value) void load()
  })
  watch(()=>[props.covered,props.wake,props.api],()=>{
    if (!props.covered) void load()
    else { reading?.abort(); reading=undefined }
  })
  onMounted(load)
  onBeforeUnmount(()=>{
    closed = true
    for (const [task,timer] of controllers) {
      window.clearTimeout(timer)
      task.abort()
    }
    controllers.clear()
  })
  return { data,revision,failed,load,timed,remaining,tick,closed:()=>closed }
}
