<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import type { ShopItem } from '../../../../server/src/modules/shop/contract'
import { truncateDisplayName } from '../../display-format'
import { shopCopy as t, zhTW } from '../../i18n/zh-TW'
import { countdown, shopAmount, type OrderSlot } from '../../stores/shop'
import ShopArt from './ShopArt.vue'
import ShopCurrency from './ShopCurrency.vue'

const props = defineProps<{ item:ShopItem, balance:number, order:OrderSlot, now:number }>()
const emit = defineEmits<{ close:[], buy:[], quantity:[number] }>()
const total = computed(()=>props.order.quantity*props.item.unitPrice)
const maximum = computed(()=>Math.min(props.item.maxPerPurchase,props.item.remaining ?? Infinity,
  Math.floor(props.balance/props.item.unitPrice)))
const retry = computed(()=>props.order.state==='retryable')
const busy = computed(()=>props.order.state==='submitting')
const disabled = computed(()=>props.item.isSoldOut || total.value>props.balance)
const locked = computed(()=>busy.value || retry.value || props.item.isSoldOut)
const drawer = useTemplateRef<HTMLElement>('drawer')
type Reward = ShopItem['rewards'][number]
const popover = ref<{ reward:Reward,top:number }>()
function show(event:MouseEvent,reward:Reward) {
  const target = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const frame = drawer.value!.getBoundingClientRect()
  popover.value = { reward,top:Math.min(frame.height-100,Math.max(8,target.y+target.height/2-frame.y-42)) }
}
function clear() { popover.value=undefined }
onMounted(()=>document.addEventListener('click',clear,true))
onBeforeUnmount(()=>document.removeEventListener('click',clear,true))
</script>

<template>
  <aside ref="drawer" class="shop-drawer" :data-rarity="item.rarity" :data-state="order.state==='default' && disabled ? 'disabled' : order.state">
    <button class="collapse" @click="emit('close')">{{ t.collapse }} ›</button>
    <div class="product">
      <button class="hero-art" :disabled="item.rewards.length>1" :aria-label="item.name" @click="show($event,item.rewards[0]!)">
        <ShopArt :icon="item.iconAssetId" :expansion="item.category==='healing_expansion'" />
      </button>
      <div>
        <h3>{{ truncateDisplayName(item.name) }}</h3>
        <div class="terms">
          <span v-if="item.isSoldOut">{{ t.sold }}</span>
          <span v-else-if="item.limitMax">{{ t.limit[item.limitType] }} <b>{{ item.remaining }}/{{ item.limitMax }}</b></span>
          <strong>{{ countdown(item,now) }}</strong>
        </div>
      </div>
    </div>
    <div class="contents" @scroll="clear">
      <p v-if="item.rewards.length===1">{{ item.description }}</p>
      <button v-for="reward in item.rewards.length>1 ? item.rewards : []" :key="reward.itemId"
        class="reward" @click="show($event,reward)">
        <ShopArt :icon="reward.iconAssetId" :expansion="reward.itemId==='treatmentOrder'" />
        <span class="ks-ellipsis">{{ reward.itemName }}</span>
        <b>×{{ shopAmount(reward.quantity) }}</b>
      </button>
    </div>
    <div class="counter">
      <button :disabled="locked || order.quantity<=1" :aria-label="t.minus" @click="emit('quantity',order.quantity-1)">−</button>
      <output>{{ order.quantity }}</output>
      <button :disabled="locked || order.quantity>=maximum" :aria-label="t.plus" @click="emit('quantity',order.quantity+1)">+</button>
      <button :disabled="locked || order.quantity>=maximum" @click="emit('quantity',maximum)">{{ t.max }}</button>
    </div>
    <div class="balance" :class="{ danger:disabled && !item.isSoldOut }">
      <template v-if="item.isSoldOut">{{ t.sold }}</template>
      <template v-else>
        <ShopCurrency :currency="item.currency" /> {{ shopAmount(balance) }} <span>→</span>
        <b>{{ disabled ? t.insufficient : shopAmount(balance-total) }}</b>
      </template>
    </div>
    <div v-if="retry" class="retry danger" role="status">
      {{ t.uncertain }}
      <button @click="emit('buy')">{{ t.retry }}</button>
      <button :aria-label="zhTW.ui.close" @click="emit('close')">×</button>
    </div>
    <p v-else-if="order.state==='success'" class="success" role="status">{{ t.success }}</p>
    <button class="buy" :data-state="busy ? 'submitting' : disabled || retry ? 'disabled' : 'default'"
      :disabled="locked || disabled" :class="{ danger:disabled && !item.isSoldOut }" @click="emit('buy')">
      <template v-if="busy"><i />{{ t.buying }}</template>
      <template v-else-if="item.isSoldOut">{{ t.sold }}</template>
      <template v-else-if="disabled">{{ t[item.currency] }}</template>
      <template v-else><ShopCurrency :currency="item.currency" /> {{ shopAmount(total) }} {{ t.buy }}</template>
    </button>
    <div v-if="popover" class="bubble" :style="{ top:popover.top+'px' }">
      <div role="tooltip"><b>{{ popover.reward.itemName }}</b>
      <p>{{ popover.reward.usageDesc }}</p></div>
    </div>
  </aside>
</template>

<style scoped>
.shop-drawer {
  position: absolute; right: 0; top: 0; bottom: 0; width: 340px; z-index: var(--ks-shop-layer);
  border-left: var(--ks-hud-frame); box-shadow: var(--ks-shop-shadow); background: var(--ks-bg-panel);
  display: flex; flex-direction: column; gap: 12px; padding: 14px 16px 16px; font-size: 14px;
}
button, output, .balance, .contents, .retry {
  border: var(--ks-hud-separator); background: var(--ks-bg-recessed); border-radius: 6px; padding: 0;
}
button, output, .balance, .retry { display: flex; align-items: center; justify-content: center; font-weight: bold }
button { background: var(--ks-bg-card); min-height: 44px; border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm) }
button:enabled:hover { border-color: var(--ks-gold-bright); background-color: var(--ks-bg-floating) }
.collapse { align-self: end; width: 59px; color: var(--ks-text-secondary); background: var(--ks-bg-recessed); border: var(--ks-hud-separator); margin-bottom: -4px }
.product { display: flex; gap: 12px; margin-bottom: 2px; flex: none }
.hero-art { width: 82px; height: 82px; flex: none; border: 0; box-shadow: inset 0 0 0 1px var(--rarity); border-radius: 6px; background: var(--ks-bg-recessed) }
h3 { font-size: 16px; line-height: 20px; margin: 2px 0 4px }
.terms { display: flex; gap: 8px; flex-wrap: wrap; color: var(--ks-text-secondary); font-size: 12px }
.terms b { color: var(--ks-text-primary) }
.terms strong { color: var(--ks-warning-text) }
.contents { min-height: 0; flex: 1; padding: 12px; margin-bottom: 2px; overflow: auto; scrollbar-width: thin }
.contents p, [role=tooltip] p, h3 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden }
.reward { width: 100%; padding: 7px; gap: 10px; background: var(--ks-bg-panel); border: var(--ks-hud-separator); border-radius: 6px; font-size: 13px }
.reward + .reward { margin-top: 8px }
.reward .shop-art { width: 42px; height: 42px; border-radius: 5px; border: 1px solid var(--ks-rarity-rare); background: var(--ks-bg-recessed) }
.reward b { margin-left: auto; color: var(--ks-gold-bright); font-size: 14px }
.reward:focus { box-shadow: var(--ks-shop-glow); border-color: var(--ks-gold-bright) }
.counter { display: grid; grid-template-columns: 48px 1fr 48px 66px; gap: 8px; font-size: 18px }
.counter button:last-child { color: var(--ks-gold-bright); font-size: 15px }
.counter :disabled { border: var(--ks-hud-separator); opacity: .36 }
.balance { height: 40px; gap: 7px }
.balance b, .success { color: var(--ks-success-text) }
.balance span { color: var(--ks-text-muted) }
.balance .coin, .buy .coin { font-size: 17px; width: 17px; height: 17px }
.balance .coin :deep(.hud-icon), .buy .coin :deep(.hud-icon) { width: 17px }
.buy { height: 48px; font-size: 16px; gap: 8px; background: var(--ks-primary-bg); border: var(--ks-hud-rim); border-radius: 6px; box-shadow: var(--ks-shadow) }
.buy i { width: 16px; height: 16px; border: 2px solid; border-right-color: transparent; border-radius: 50%; animation: spin .8s linear infinite }
@keyframes spin { to { transform: rotate(360deg) } }
.buy:disabled:not(.danger) { color: var(--ks-text-secondary); background: var(--ks-bg-card); border: var(--ks-hud-separator) }
.danger, .balance.danger b { color: var(--ks-danger-text) }
.danger { background: var(--ks-danger-bg); border-color: var(--ks-danger-border) }
.success { text-align: center }
.retry { font-size: 12px; color: var(--ks-text-primary); padding: 2px 0 2px 10px; white-space: nowrap }
.retry button { width: 46px; margin-left: auto; background: var(--ks-primary-bg) }
.retry button:last-child { background: none; border: none; margin: 0; font-size: 18px }
.bubble {
  position: absolute; right: calc(100% - 10px); width: 255px; padding-right: 7px; z-index: var(--ks-z-tooltip);
}
[role=tooltip] {
  padding: 10px 14px; font-size: 13px;
  border: var(--ks-hud-frame); border-radius: var(--ks-radius-md); background: var(--ks-bg-floating);
  box-shadow: var(--ks-shadow); z-index: var(--ks-z-tooltip);
}
[role=tooltip] b { display: block; font-size: 14px; color: var(--ks-gold-bright); margin-bottom: 4px }
[role=tooltip] b::before { content: ""; display: inline-block; border-radius: 50%; background: var(--rarity); width: 8px; height: 8px; margin-right: 8px }
.bubble::after { content: ""; position: absolute; right: 2px; top: 20px; width: 11px; height: 11px; background: var(--ks-bg-floating); border-top: var(--ks-hud-frame); border-right: var(--ks-hud-frame); rotate: 45deg }
@media (max-width: 660px) { .bubble { right: 20px; transform: translateY(-100%) } }
</style>
