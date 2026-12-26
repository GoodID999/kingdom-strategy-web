<script setup lang="ts">
import { computed, ref, shallowReactive, watch } from 'vue'
import { leavesUntaxedTail, listingFee, minimumFill, saleAmounts, type Intent, type Order, type Resource, type Sort } from '../../../../server/src/modules/market/contract'
import { GameError, type MarketApi } from '../../api/game-client'
import { formatCompactNumber as amount, truncateDisplayName as short } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { marketCopy as t, shopCopy as shop, zhTW as z } from '../../i18n/zh-TW'
import { duration, useMarketFeed, type HudUpdate } from '../../stores/market'
import KsTabs from '../ui/KsTabs.vue'
import KsModal from '../ui/KsModal.vue'
import MarketIcon from './MarketIcon.vue'
import MarketCounter from './MarketCounter.vue'

const props = defineProps<{ api:MarketApi,initial:'buy'|'cancel',now:number,wake?:number }>()
const emit = defineEmits<{ close:[],sync:[state:HudUpdate],error:[reason:unknown] }>()
const resources = ['wood','stone','iron','food'] as const
type Tab = Intent['action']
type Pending = { key:string,intent:Intent,phase:'submitting'|'retryable',order?:Order }
const tab = ref<Tab>(props.initial)
const filter = ref<Resource>()
const sort = ref<Sort>('price_asc')
const selected = ref('')
const selling = ref<Resource>('wood')
const quantity = ref(1)
const toSell = ref(0)
const price = ref(0)
const pending = shallowReactive<Partial<Record<Tab,Pending>>>({})
const current = computed(()=>pending[tab.value])
const message = ref('')
const blocked = ref('')
const { data:view,revision,failed,load,timed,remaining,tick,closed } = useMarketFeed(props,
  (api,signal)=>api.overview(signal,sort.value,filter.value),
  state=>emit('sync',state),reason=>emit('error',reason))
const tabs = computed(()=>[
  { id:'buy',label:t.tabs.buy },{ id:'list',label:t.tabs.list },
  { id:'cancel',label:t.tabs.cancel,badge:view.value?.inTransitCount },
])
const order = computed(()=>pending.buy?.order ?? view.value?.orders.find(o=>o.orderId===selected.value))
const stock = computed(()=>view.value?.stock[selling.value] ?? 0)
const band = computed(()=>view.value?.prices[selling.value])
const subtotal = computed(()=>BigInt(order.value?.unitPrice ?? 0)*BigInt(quantity.value))
const cost = computed(()=>BigInt(price.value)*BigInt(toSell.value))
const minimum = computed(()=>order.value ? minimumFill(order.value.unitPrice,order.value.remainingQty) : 1)
const tax = computed(()=>saleAmounts(subtotal.value,view.value?.cityTaxRatePct ?? 0).tax)
const proceeds = computed(()=>saleAmounts(cost.value,view.value?.cityTaxRatePct ?? 0).net)
const fee = computed(()=>listingFee(cost.value,view.value?.listingFeeRatePct ?? 0))
const pay = subtotal
const low = computed(()=>pay.value>BigInt(view.value?.gold ?? 0) || blocked.value==='INSUFFICIENT_GOLD')
const busy = computed(()=>!view.value?.caravanAvailable || ['NO_AVAILABLE_CARAVAN','CARAVAN_BUSY'].includes(blocked.value))
const full = computed(()=>view.value && view.value.listingSlotUsed>=view.value.listingSlotMax || blocked.value==='LISTING_SLOT_FULL')
const shortage = computed(()=>stock.value<toSell.value || !toSell.value || blocked.value==='INSUFFICIENT_RESOURCE')
const disabled = computed(()=>{
  if (tab.value==='buy' && order.value) {
    if (order.value.isMine) return t.own
    if (quantity.value<minimum.value) return t.minimum
    if (leavesUntaxedTail(order.value.unitPrice,order.value.remainingQty-quantity.value,view.value?.cityTaxRatePct ?? 0)) return t.sweep
    if (low.value) return shop.gold
    if (busy.value) return t.noCaravan
  }
  if (tab.value==='list') {
    if (full.value) return t.full
    if (shortage.value) return t.shortage
    if (toSell.value<minimumFill(price.value)) return t.minimum
    if (fee.value>BigInt(view.value?.gold ?? 0) || blocked.value==='INSUFFICIENT_GOLD') return shop.gold
  }
  return ''
})
const invalid = computed(()=>tab.value==='buy' ? !quantity.value || quantity.value>(order.value?.remainingQty ?? 0)
  : tab.value==='list' && (!band.value || price.value<band.value.min || price.value>band.value.max))
const state = computed(()=>current.value?.phase ?? (message.value ? 'success' : disabled.value || (invalid.value && (tab.value==='list' || !!order.value))
  ? 'disabled' : tab.value==='list' || tab.value==='buy' && order.value ? 'selected' : 'default'))
function choose(resource:Resource) {
  if (!view.value || pending.list) return
  selling.value = resource
  price.value = view.value.prices[resource].base
  toSell.value = Math.min(minimumFill(price.value),stock.value)
}
watch(view,data=>{
  if (!data) return
  if (!price.value) choose(selling.value)
  if (!pending.buy && !order.value) selected.value = ''
  if (!pending.buy && order.value) quantity.value = Math.min(quantity.value,order.value.remainingQty)
})
watch([quantity,price,toSell,selected,tab,selling],()=>{ blocked.value=''; message.value='' },{flush:'sync'})
function browse(resource?:Resource,flip=false) {
  if (pending.buy) { tab.value='buy'; return }
  selected.value = ''
  tab.value = 'buy'
  filter.value = resource
  if (flip) sort.value = sort.value==='price_asc' ? 'price_desc':'price_asc'
  void load()
}
function select(row:Order) {
  if (pending.buy) return
  selected.value = selected.value===row.orderId ? '' : row.orderId
  quantity.value = minimumFill(row.unitPrice,row.remainingQty)
}
function create(row?:Order) {
  if (current.value || !view.value || !band.value || disabled.value || invalid.value) return
  const expectedRevision = revision.value
  let intent:Intent
  if (tab.value==='list') intent = { action:'list',expectedRevision,resourceType:selling.value,quantity:toSell.value,unitPrice:price.value }
  else if (tab.value==='buy' && order.value) intent = { action:'buy',expectedRevision,orderId:order.value.orderId,
    quantity:quantity.value,expectedUnitPrice:order.value.unitPrice,expectedTaxRatePct:view.value.cityTaxRatePct }
  else if (row) intent = { action:'cancel',expectedRevision,orderId:row.orderId }
  else return
  void send({ intent,key:globalThis.crypto.randomUUID(),phase:'submitting',order:row ?? order.value })
}
async function send(job:Pending) {
  const { intent,key } = job
  const action = intent.action
  if (pending[action]?.phase==='submitting') return
  pending[action] = { ...job,phase:'submitting' }
  message.value = ''
  blocked.value = ''
  try {
    await timed(signal=>props.api.submit(intent,key,signal))
  } catch (e) {
    if (closed()) return
    if (!(e instanceof GameError)) { pending[action] = { ...job,phase:'retryable' }; return }
    delete pending[action]
    if (e.message==='INVALID_SESSION') return emit('error',e)
    if (['MARKET_ORDER_EXPIRED','MARKET_ORDER_SOLD_OUT','STALE_REVISION'].includes(e.message)) selected.value=''
    else if (tab.value===action) blocked.value=e.message
    await load()
    return
  }
  if (closed()) return
  if (action==='buy') selected.value=''
  await load()
  if (closed()) return
  delete pending[action]
  if (action==='list') toSell.value=Math.min(minimumFill(price.value),stock.value)
  message.value=t.success[action]
}
function dismiss() {
  delete pending[tab.value]
  if (tab.value==='buy') selected.value=''
  void load()
}
</script>

<template>
  <KsModal :model-value="true" size="market" :title="t.title" @update:model-value="emit('close')">
    <template #header>
      <div class="market-wallet ks-numeric">
        <span v-if="message" role="status">{{ message }}</span>
        <b><MarketIcon name="gold" />{{ view ? amount(view.gold) : '—' }}</b>
        <b><MarketIcon name="caravan" />{{ t.caravan }} <strong>{{ view ? view.caravanAvailable+'/'+view.caravanMax : '—' }}</strong></b>
      </div>
    </template>
    <div class="market-body ks-numeric" :data-state="state">
      <KsTabs :model-value="tab" :label="t.title" :items="tabs" @update:model-value="tab=$event as Tab">
        <div v-if="tab==='buy'" class="market-tools">
          <button :aria-pressed="!filter" :disabled="!!pending.buy" @click="browse()">{{ t.all }}</button>
          <button v-for="r in resources" :key="r" :aria-pressed="filter===r" :disabled="!!pending.buy" @click="browse(r)">
            <MarketIcon :name="r" />{{ z.resources[r] }}
          </button>
          <strong v-if="view" class="rate">{{ t.tax }} {{ view.cityTaxRatePct }}%</strong>
          <button class="sort" :disabled="!!pending.buy" @click="browse(filter,true)">{{ t.price }} {{ sort==='price_asc' ? '↑':'↓' }}</button>
        </div>
        <div v-if="failed || !view" class="empty" :data-state="failed ? 'load-error' : 'default'">
          <template v-if="failed"><MarketIcon name="warning" />{{ t.failed }}<button @click="load">{{ shop.retry }}</button></template>
          <span v-else class="ks-spinner" />
        </div>
        <template v-else>
          <div v-if="tab==='buy' && !view.orders.length && !order" class="empty" data-state="empty">
            <MarketIcon name="empty" />{{ t.empty }}<button @click="browse()">{{ t.reset }}</button>
          </div>
          <div v-else-if="tab==='cancel'" class="queue">
            <h3>{{ t.transit }}<b>{{ view.inTransitCount }}/{{ view.caravanMax }}</b></h3>
            <div class="journeys">
              <div v-for="c in view.caravans" :key="c.caravanId" class="journey">
                <div><i><MarketIcon :name="c.resourceType" /></i><strong>{{ z.resources[c.resourceType] }}<span class="gain">+{{ amount(c.quantity) }}</span></strong></div>
                <b>{{ c.originLabel }} → {{ c.destLabel }}</b>
                <progress :value="Math.max(0,tick-c.departedAtMs)" :max="c.arrivesAtMs-c.departedAtMs" />
                <time>{{ duration(remaining(c.arrivesAtMs)) }}</time>
              </div>
              <div v-if="!view.caravans.length" class="empty" data-state="empty">{{ t.empty }}<button @click="browse()">{{ t.reset }}</button></div>
            </div>
            <h3>{{ t.mine }}<b>{{ view.listingSlotUsed }}/{{ view.listingSlotMax }}</b></h3>
            <div v-if="view.myOrders.length" class="mine columns">
              <span>{{ t.item }}</span><span>{{ t.quantity }}</span><span>{{ t.price }}</span><span>{{ t.remaining }}</span><span>{{ t.action }}</span>
            </div>
            <div class="my-orders">
              <div v-for="o in view.myOrders" :key="o.orderId" class="mine listing">
                <strong><i><MarketIcon :name="o.resourceType" /></i>{{ z.resources[o.resourceType] }}</strong>
                <b>{{ amount(o.remainingQty) }}</b><b><MarketIcon name="gold" />{{ amount(o.unitPrice) }}</b>
                <time><MarketIcon name="clock" />{{ duration(remaining(o.expiresAtMs)) }}</time>
                <button class="withdraw" :disabled="!!current" @click="create(o)">{{ current?.phase==='submitting' && current.order?.orderId===o.orderId ? z.ui.states.submitting : t.cancel }}</button>
              </div>
              <div v-if="!view.myOrders.length" class="empty" data-state="empty">{{ t.empty }}<button @click="browse()">{{ t.reset }}</button></div>
            </div>
            <div v-if="current?.phase==='retryable'" class="retry" role="alert">
              {{ shop.uncertain }}<button @click="send(current!)">{{ shop.retry }}</button><button :aria-label="z.ui.dismiss" @click="dismiss">×</button>
            </div>
          </div>
          <div v-else class="trade" :class="{ split:tab==='buy' && order, sell:tab==='list' }">
            <div v-if="tab==='buy'" class="offers">
              <div class="row columns"><span>{{ t.resource }}</span><span>{{ t.price }}</span><span>{{ t.buyable }}</span><span>{{ t.time }}</span></div>
              <div class="order-list">
                <button v-for="o in view.orders" :key="o.orderId" class="row listing" :aria-pressed="selected===o.orderId"
                  :disabled="!!pending.buy" @click="select(o)">
                  <strong><i><MarketIcon :name="o.resourceType" /></i>{{ z.resources[o.resourceType] }}</strong>
                  <b><MarketIcon name="gold" />{{ amount(o.unitPrice) }}</b>
                  <b>{{ amount(o.remainingQty) }}</b><time><MarketIcon name="clock" />{{ duration(o.etaSeconds) }}</time>
                </button>
              </div>
            </div>
            <div v-else class="inventory">
              <h3>{{ t.select }}<span>{{ t.stock }}</span></h3>
              <button v-for="r in resources" :key="r" class="listing" :aria-pressed="selling===r" :disabled="!!pending.list" @click="choose(r)">
                <i><MarketIcon :name="r" /></i>{{ z.resources[r] }}<b>{{ amount(view.stock[r]) }}</b>
              </button>
            </div>
            <aside v-if="tab==='list' || order">
              <template v-if="tab==='buy' && order">
                <div class="headline">
                  <i><MarketIcon :name="order.resourceType" /></i>
                  <strong>{{ z.resources[order.resourceType] }}<b><MarketIcon name="gold" />{{ amount(order.unitPrice) }}</b></strong>
                  <time><MarketIcon name="clock" />{{ duration(order.etaSeconds) }}</time>
                </div>
                <div class="seller">
                  <div>{{ t.seller }}<b class="ks-ellipsis">{{ short(order.sellerName) }}</b></div>
                  <div>{{ t.guild }}<b><MarketIcon v-if="order.sellerGuildName" name="guild" /><span class="ks-ellipsis">{{ short(order.sellerGuildName ?? '—') }}</span></b></div>
                </div>
                <section><h3>{{ t.minimum }} · {{ t.tail }}<span>{{ t.limit }} {{ amount(order.remainingQty) }}</span></h3>
                  <MarketCounter v-model="quantity" :label="t.quantity" :min="minimum" :max="order.remainingQty" :locked="!!current || order.isMine || minimum===order.remainingQty" />
                </section>
                <div class="estimate">
                  <div>{{ t.gain }}<b class="gain"><MarketIcon :name="order.resourceType" />+{{ amount(quantity) }}</b></div>
                  <div v-if="tax">{{ t.taxCost }}<b><MarketIcon name="gold" />{{ amount(tax) }}</b></div>
                  <div class="total">{{ t.pay }}<b :class="{ red:low }"><MarketIcon name="gold" />{{ amount(pay) }}</b></div>
                  <div>{{ t.balance }}<b v-if="low" class="red">{{ shop.insufficient }}</b><b v-else>{{ amount(view.gold) }} → {{ amount(BigInt(view.gold)-pay) }}</b></div>
                  <div>{{ t.caravan }}<b :class="{red:busy}">{{ view.caravanAvailable }}/{{ view.caravanMax }}<template v-if="!busy"> → {{ view.caravanAvailable-1 }}/{{ view.caravanMax }}</template></b></div>
                </div>
              </template>
              <template v-else-if="band">
                <h3>{{ t.options }}<span>{{ t.minimum }} · {{ t.tail }}</span></h3>
                <div class="headline">
                  <i><MarketIcon :name="selling" /></i>
                  <strong>{{ z.resources[selling] }}<small :class="{ red:shortage }">{{ t.stock }}&ensp;{{ amount(stock) }}</small></strong>
                  <strong class="rate">{{ t.fee }} {{ view.listingFeeRatePct }}%</strong>
                </div>
                <div class="settings">
                  <section><h3>{{ t.sell }}<span>{{ t.max }} {{ amount(stock) }}</span></h3>
                    <MarketCounter v-model="toSell" :label="t.sell" :max="stock" :locked="!!current" />
                  </section>
                  <section><h3>{{ t.price }}<span>{{ interpolate(t.band,{min:band.min,max:band.max}) }}</span></h3>
                    <MarketCounter v-model="price" price :label="t.price" :min="band.min" :max="band.max" :locked="!!current" />
                  </section>
                </div>
                <div class="estimate">
                  <div>{{ t.deduct }}<b :class="{red:shortage}"><MarketIcon :name="selling" />{{ amount(stock) }}<template v-if="!shortage"> → {{ amount(stock-toSell) }}</template></b></div>
                  <div v-if="fee">{{ t.nonRefundable }}<b><MarketIcon name="gold" />{{ amount(fee) }}</b></div>
                  <div class="total">{{ t.net }}（{{ t.tax }} {{ view.cityTaxRatePct }}%）<b class="gain"><MarketIcon name="gold" />+{{ amount(proceeds) }}</b></div>
                  <div>{{ t.slots }}<b :class="{red:full}">{{ view.listingSlotUsed }}/{{ view.listingSlotMax }}<template v-if="!full"> → {{ view.listingSlotUsed+1 }}/{{ view.listingSlotMax }}</template></b></div>
                </div>
              </template>
              <footer>
                <div v-if="current?.phase==='retryable'" class="retry" role="alert">
                  {{ shop.uncertain }}<button @click="send(current!)">{{ shop.retry }}</button><button :aria-label="z.ui.dismiss" @click="dismiss">×</button>
                </div>
                <button class="confirm" :disabled="!!current || !!disabled || invalid" @click="create()">
                  {{ current?.phase==='submitting' ? z.ui.states.submitting : disabled || (tab==='buy' ? t.buy : t.list) }}
                </button>
              </footer>
            </aside>
          </div>
        </template>
      </KsTabs>
    </div>
  </KsModal>
</template>

<style src="./market.css"></style>
