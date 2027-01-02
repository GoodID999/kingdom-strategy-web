<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import type { Category, ShopItem } from '../../../../server/src/modules/shop/contract'
import type { ShopApi } from '../../api/game-client'
import { truncateDisplayName } from '../../display-format'
import { hudCopy, shopCopy as t } from '../../i18n/zh-TW'
import { countdown, shopAmount, useShop } from '../../stores/shop'
import KsModal from '../ui/KsModal.vue'
import ShopArt from './ShopArt.vue'
import ShopCurrency from './ShopCurrency.vue'
import ShopDrawer from './ShopDrawer.vue'

const props = defineProps<{ api?:ShopApi, offerId?:string, cityId?:string, wallet:{ gold:number,gem:number } }>()
const emit = defineEmits<{ close:[], purchased:[state:Awaited<ReturnType<ShopApi['sync']>>],error:[error:unknown] }>()
const { catalog,failed,category,selected,slots,items,active,now,load,purchase } =
  useShop(props.api,state=>emit('purchased',state),error=>emit('error',error),props.cityId)
const wallets = computed(()=>catalog.value?.wallets ?? props.wallet)
const categories: Category[] = ['gold_shop','gem_bundles','healing_expansion']
const track = useTemplateRef<HTMLElement>('track')
const page = ref(0)
const pages = computed(()=>Math.ceil(items.value.length/8))
watch(track,el=>{
  if (!el || !props.offerId) return
  const index=items.value.findIndex(i=>i.skuId===props.offerId)
  if (index<0) return
  selected.value=props.offerId
  el.children[index]?.scrollIntoView({block:'nearest',inline:'center'})
},{flush:'post'})
function switchTo(key:Category) {
  category.value=key
  selected.value=''
  page.value=0
  if (track.value) track.value.scrollLeft=0
}
function turn(step:number) {
  track.value?.scrollBy({left:step*4*262,behavior:'smooth'})
}
function scrolled() {
  const el = track.value!
  page.value = el.scrollLeft+el.clientWidth>=el.scrollWidth-1 ? pages.value-1 : Math.round(el.scrollLeft/(4*262))
}
function wheel(event: { deltaX:number,deltaY:number,deltaMode:number }) {
  if (track.value && pages.value>1) track.value.scrollLeft+=
    (Math.abs(event.deltaX)>Math.abs(event.deltaY) ? event.deltaX : event.deltaY)*(event.deltaMode===1 ? 24 : 1)
}
function state(item:ShopItem) {
  if (selected.value===item.skuId) return 'selected'
  const status = slots[item.skuId]!.state
  if (status!=='default') return status
  return item.isSoldOut || item.unitPrice>wallets.value[item.currency] ? 'disabled' : 'default'
}
function changeQuantity(quantity:number) {
  Object.assign(slots[selected.value]!,{ quantity,state:'default' })
}
</script>

<template>
  <KsModal :model-value="true" size="shop" :title="hudCopy.destinations.shop" @update:model-value="emit('close')">
    <template #header>
      <div class="shop-wallet">
        <ShopCurrency currency="gold" /> {{ shopAmount(wallets.gold) }}
        <i /><ShopCurrency currency="gem" /> <b>{{ shopAmount(wallets.gem) }}</b>
      </div>
    </template>
    <div class="shop">
      <nav @click.self="selected=''">
        <button v-for="key in categories" :key="key" :aria-pressed="key===category" @click="switchTo(key)">
          {{ t.labels[key] }}
          <small v-if="key==='gem_bundles' && catalog?.items.some(i=>i.category===key && i.badgeTag==='NEW')">{{ t.fresh }}</small>
        </button>
      </nav>
      <section class="shelf" @click.self="selected=''">
        <div v-if="failed || (catalog && !items.length)" class="shop-message" :class="{ failed }">
          <span>
            <svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path v-if="failed" d="M24 13a11 11 0 1 1-22 0 11 11 0 1 1 22 0M13 7v7m0 3v2" />
              <path v-else d="M3 8 13 3 23 8V18L13 23 3 18ZM3 8 13 13 23 8M13 13V23" />
            </svg>
          </span>
          <strong>{{ failed ? t.failed : t.empty }}</strong>
          <button @click="failed ? load() : switchTo('gold_shop')">{{ failed ? t.reload : t.back }}</button>
        </div>
        <template v-else-if="catalog">
          <div ref="track" class="track" @wheel.prevent="wheel" @scroll="scrolled" @click.self="selected=''">
            <button v-for="item in items" :key="item.skuId" class="shop-card" :data-state="state(item)"
              :data-rarity="item.rarity" :class="{ sold:item.isSoldOut, poor:!item.isSoldOut && item.unitPrice>wallets[item.currency] }"
              :aria-pressed="item.skuId===selected" @click="selected=item.skuId">
              <strong :class="{ long:item.name.length>14 }">{{ truncateDisplayName(item.name) }}</strong>
              <time>{{ countdown(item,now) }}</time>
              <div class="stage">
                <ShopArt :icon="item.iconAssetId" :expansion="item.category==='healing_expansion'" />
                <span v-if="item.badgeTag" class="tag" :class="{ fresh:item.badgeTag==='NEW' }">{{ item.badgeTag==='HOT' ? t.hot : t.fresh }}</span>
                <b v-if="item.isSoldOut">{{ t.sold }}</b>
                <em v-else-if="item.discountPercent">{{ item.discountPercent }}{{ t.discount }}</em>
              </div>
              <span class="limit">
                <template v-if="item.isSoldOut">{{ t.sold }}</template>
                <template v-else-if="item.limitMax">{{ t.limit[item.limitType] }} <b>{{ item.remaining }}/{{ item.limitMax }}</b></template>
              </span>
              <span class="price" :class="item.currency">
                <del v-if="item.originalPrice">{{ shopAmount(item.originalPrice) }}</del>
                <ShopCurrency :currency="item.currency" /> {{ shopAmount(item.unitPrice) }}
              </span>
            </button>
          </div>
          <button v-if="page>0" class="arrow prev" :aria-label="t.previous" @click="turn(-1)">‹</button>
          <button v-if="page<pages-1" class="arrow next" :aria-label="t.next" @click="turn(1)">›</button>
          <div class="dots" aria-hidden="true" @click="selected=''"><i v-for="n in pages" :key="n" :class="{ current:n===page+1 }" /></div>
          <ShopDrawer v-if="active" :key="selected" :item="active" :order="slots[selected]!" :balance="wallets[active.currency]"
            :now="now" @quantity="changeQuantity" @buy="purchase(active)" @close="selected=''" />
        </template>
      </section>
    </div>
  </KsModal>
</template>

<style scoped>
.shop, .shop-wallet { display: flex; font-variant-numeric: var(--ks-font-numeric) }
.shop-wallet { height: 40px; align-items: center; gap: 8px; padding: 0 16px; border: var(--ks-hud-frame); border-radius: 6px;
  background: var(--ks-bg-recessed); color: var(--ks-gold-bright); font-weight: 800 }
.shop-wallet i { height: 20px; border-left: var(--ks-hud-separator); margin: 0 8px }
.shop-wallet b { min-width: 44px; text-align: right }
.shop-wallet b, .gem { color: var(--ks-info-text) }
.shop { font-family: "Microsoft JhengHei UI", var(--ks-font-body); width: 1278px; height: 660px; background: color-mix(in srgb,var(--ks-bg-panel) 40%,var(--ks-bg-obsidian)) }
.shop :deep(button:enabled) { cursor: pointer }
.shop :deep([data-rarity=common]) { --rarity: var(--ks-rarity-common) }
.shop :deep([data-rarity=uncommon]) { --rarity: var(--ks-rarity-uncommon) }
.shop :deep([data-rarity=rare]) { --rarity: var(--ks-rarity-rare) }
.shop :deep([data-rarity=epic]) { --rarity: var(--ks-rarity-epic) }
.shop :deep([data-rarity=legendary]) { --rarity: var(--ks-rarity-legendary) }
button { padding: 0; border: 0; background: none; font-weight: 700 }
nav { width: 156px; padding-top: 14px; background: var(--ks-bg-recessed); border-right: var(--ks-hud-separator) }
nav button { position: relative; width: 100%; height: 56px; text-align: left; color: var(--ks-text-secondary); border-left: 3px solid transparent; padding-left: 18px; font-size: 15px }
nav button[aria-pressed=true] { background: var(--ks-bg-card); border-left-color: var(--ks-gold-bright); color: var(--ks-gold-bright) }
nav button:hover { color: var(--ks-gold-bright) }
nav small { position: absolute; top: 7px; right: 8px; padding: 0 5px; background: var(--ks-danger-border); color: var(--ks-gold-bright); font-size: 10px; border: var(--ks-hud-rim); border-radius: 3px }
.shelf { position: relative; width: 1122px; flex: none }
.track { display: grid; grid-template-rows: repeat(2,290px); grid-auto-columns: 248px; grid-auto-flow: column; gap: 14px;
  padding: 16px 20px; overflow: auto hidden; scrollbar-width: none; overscroll-behavior: contain; touch-action: pan-x }
.shop-card { position: relative; display: grid; grid-template-rows: 37px 17px 159px 29px 46px;
  border: var(--ks-hud-separator); background: linear-gradient(color-mix(in srgb,var(--ks-bg-floating) 65%,var(--ks-bg-card)),var(--ks-bg-panel));
  border-radius: var(--ks-radius-md); overflow: hidden; text-align: center }
.shop-card::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px; background: var(--rarity) }
.shop-card:hover { border-color: var(--ks-gold-primary) }
.shop-card[data-state=selected] {
  border: 2px solid var(--ks-gold-bright); padding: 0; grid-template-rows: 36px 17px 159px 28px 46px;
  background: linear-gradient(color-mix(in srgb,var(--ks-border) 50%,var(--ks-bg-card)),var(--ks-bg-card));
  box-shadow: var(--ks-shop-glow); z-index: var(--ks-shop-focus);
}
.shop-card strong, .price, nav button, .shop-wallet { -webkit-text-stroke: .35px }
.shop-card strong { align-self: end; padding: 0 12px; font-size: 15.5px; line-height: 21px }
.shop-card .long { font-size: 13px; line-height: 15px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden }
time { color: var(--ks-warning-text); font-size: 12px }
.stage { position: relative; display: grid; place-items: center }
.stage .shop-art { width: 112px; height: 112px; border-radius: 50%; background: color-mix(in srgb,var(--rarity) 18%,var(--ks-bg-recessed));
  box-shadow: 0 0 0 14px color-mix(in srgb,var(--ks-bg-recessed) 63%,var(--ks-bg-card)) }
.stage .tag, .stage em, .stage b { position: absolute; border: var(--ks-hud-rim); background: var(--ks-full-bg); color: var(--ks-gold-bright); border-radius: 4px; font-size: 12px; line-height: 18px }
.stage .tag { top: 11px; left: 10px; padding: 0 8px; font-size: 11px }
.stage .fresh { background: var(--ks-success-bg); color: var(--ks-success-text); border-color: currentColor }
.stage em { bottom: 9px; right: 13px; padding: 3px 10px; background: linear-gradient(var(--ks-danger-border),var(--ks-tab-badge)); font-style: normal; transform: skew(-10deg); box-shadow: var(--ks-shadow) }
.stage b { bottom: 15px; background: var(--ks-bg-recessed); border: var(--ks-hud-separator); color: var(--ks-text-secondary); padding: 3px 26px }
.sold .shop-art { opacity: .42 }
.limit { color: var(--ks-text-secondary); font-size: 13px; align-self: center; font-weight: 500 }
.limit b { color: var(--ks-text-primary) }
.price { display: flex; align-items: center; justify-content: center; gap: 8px; background: var(--ks-bg-recessed);
  border-top: var(--ks-hud-separator); font-size: 19px; font-weight: 800 }
.gold { color: var(--ks-gold-bright) }
.price del { color: var(--ks-text-muted); font-size: 12px; font-weight: 500 }
.poor .price { background: var(--ks-danger-bg); border-color: var(--ks-danger-border); color: var(--ks-danger-text) }
.sold :is(.price,.limit) { color: var(--ks-text-muted) }
.arrow { position: absolute; top: 288px; width: 44px; height: 56px; background: var(--ks-bg-recessed); border: var(--ks-hud-frame);
  border-radius: 6px; font-size: 24px; color: var(--ks-gold-bright); z-index: var(--ks-z-hud); box-shadow: var(--ks-shadow) }
.next { right: 12px }
.prev { left: 12px }
.dots { display: flex; gap: 10px; align-items: center; justify-content: center; height: 34px }
.dots i { width: 8px; height: 8px; background: var(--ks-border); border-radius: var(--ks-radius-pill) }
.dots i.current { width: 24px; background: var(--ks-gold-primary) }
.shop-message { position: absolute; inset: 20px; display: grid; justify-items: center; place-content: center; gap: 18px;
  border: var(--ks-hud-separator); background: var(--ks-bg-recessed); border-radius: var(--ks-radius-md); font-size: 18px }
.shop-message span { display: grid; place-items: center; width: 64px; height: 64px; color: var(--ks-text-muted); background: var(--ks-bg-panel); border: var(--ks-hud-separator); border-radius: var(--ks-radius-md) }
.shop-message button { height: 44px; padding: 0 28px; border: var(--ks-hud-rim); border-radius: 6px; background: var(--ks-bg-card); color: var(--ks-gold-bright); font-size: 15px }
.failed, .failed span { color: var(--ks-danger-text); border-color: var(--ks-danger-border); background: linear-gradient(var(--ks-danger-bg),transparent 55%),var(--ks-bg-recessed) }
</style>
