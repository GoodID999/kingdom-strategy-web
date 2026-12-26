import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { Catalog, Category, ShopItem } from '../../../server/src/modules/shop/contract'
import { GameError, type ShopApi } from '../api/game-client'
import { formatDuration, formatFullNumber } from '../display-format'
import { createHudClock } from '../hud-clock'
import { interpolate } from '../i18n/interpolate'
import { shopCopy as t } from '../i18n/zh-TW'

export function shopAmount(amount: number) {
  if (amount<10000) return formatFullNumber(amount)
  const [unit,suffix] = amount>=1e8 ? [100000000,t.hundredMillion] : [10000,t.tenThousand]
  return String(Math.floor(amount/(unit/10))/10)+suffix
}

export function countdown(item: ShopItem, now: number) {
  if (item.resetAtMs===null) return item.limitType==='permanent' ? t.permanent : ''
  return formatDuration(Math.ceil((item.resetAtMs-now)/1000),(days,time) =>
    interpolate(t.left,{ days,hours:Number(time.slice(0,2)) }))
}

export interface OrderSlot {
  quantity: number
  state: 'default' | 'submitting' | 'retryable' | 'success'
}
export function useShop(api: ShopApi | undefined, apply: (state: Awaited<ReturnType<ShopApi['sync']>>) => void,
  onError: (error: GameError) => void, cityId?:string) {
  const catalog = ref<Catalog>()
  const failed = ref(false)
  const category = ref<Category>('gold_shop')
  const selected = ref('')
  const slots = reactive<Record<string,OrderSlot>>({})
  const items = computed(() => catalog.value?.items.filter(i=>i.category===category.value) ?? [])
  const active = computed(() => items.value.find(i=>i.skuId===selected.value))
  const clock = createHudClock()
  const now = ref(clock.now())
  let timer: number | undefined
  let closed = false
  const controllers = new Map<AbortController,number>()
  async function timed<T>(work:(signal: AbortSignal)=>Promise<T>) {
    const task = new AbortController()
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
  let refresh = 0
  async function load() {
    const generation = ++refresh
    failed.value = false
    try {
      if (!api) throw new Error('Offline')
      const result = await timed(signal=>api.catalog(signal,cityId))
      if (closed || generation!==refresh) return
      const pending = api.pending()
      for (const item of result.items) {
        const sku = item.skuId
        if (slots[sku]?.state==='submitting') continue
        const prior = pending[sku]
        slots[sku] = prior ? { quantity:prior.intent.quantity,state:'retryable' } : { quantity:1,state:'default' }
      }
      clock.sync(result.serverTimeMs)
      now.value = clock.now()
      catalog.value = result
      if (!active.value) selected.value = ''
    } catch (error) {
      if (closed || generation!==refresh) return
      if (error instanceof GameError && error.message==='INVALID_SESSION') onError(error)
      failed.value = true
    }
  }

  async function purchase(item: ShopItem) {
    const { skuId,currency,unitPrice } = item
    const slot = slots[skuId]!
    if (!api || slot.state==='submitting') return
    const cycleKey = api.pending()[skuId]?.intent.expectedCycleKey ?? item.cycleKey
    const quantity = slot.quantity
    slot.state = 'submitting'
    try {
      const receipt = await timed(signal=>api.purchase({ skuId,quantity,expectedCurrency:currency,
        expectedCycleKey:cycleKey,expectedUnitPrice:unitPrice },signal))
      if (closed) return
      const state = await timed(signal=>api.sync(signal,skuId))
      if (closed) return
      apply(state)
      const current = catalog.value?.items.find(i=>i.skuId===skuId)
      if (current && current.cycleKey===cycleKey && current.purchasedCount<=receipt.itemLimit.purchasedCount) {
        Object.assign(current,receipt.itemLimit,{ isSoldOut:receipt.itemLimit.remaining===0 })
      }
      if (catalog.value) catalog.value.wallets = state.wallet
      slot.quantity = 1
      slot.state = 'success'
    } catch (error) {
      if (closed) return
      if (!(error instanceof GameError) || api.pending()[skuId]) {
        slot.state = 'retryable'
        return
      }
      slot.state = 'default'
      if (error.message==='INVALID_SESSION') onError(error)
      await load()
    }
  }

  onMounted(() => {
    timer = window.setInterval(()=>{ now.value=clock.now() },1000)
    void load()
  })
  onBeforeUnmount(() => {
    closed = true
    window.clearInterval(timer)
    for (const [task,timeout] of controllers) {
      window.clearTimeout(timeout)
      task.abort()
    }
    controllers.clear()
  })
  return { catalog,failed,category,selected,slots,items,active,now,load,purchase }
}
