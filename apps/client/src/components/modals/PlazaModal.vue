<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { manpowerPrice, type BuildingSite } from '@kingdom/shared'
import { buildingCopy as b, militaryCopy as t, zhTW } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import { formatFullNumber } from '../../display-format'
import { paintSite } from '../../pixi/site-art'
import { remainingSeconds, type HudCity, type PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsModal from '../ui/KsModal.vue'
import KsProgressBar from '../ui/KsProgressBar.vue'
import KsButton from '../ui/KsButton.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import BuildingActionModal from './BuildingActionModal.vue'
import QuantityControl from './QuantityControl.vue'
import { duration, useMilitaryOrder } from './military-action'

const props = defineProps<{
  city: HudCity, site: BuildingSite, gold: number, now: number, prepare: PrepareCityAction,
  pending?: boolean, completed?: boolean
}>()
const emit = defineEmits<{ close: [], purchased: [], cancelled: [] }>()
const panel = ref<'overview' | 'buy' | 'upgrade'>('overview')
const quantity = ref(1)
const stock = computed(() => props.city.military!)
const price = computed(() => stock.value.pricing)
const limit = computed(() => Math.min(price.value.weeklyLimit - stock.value.purchased, stock.value.capacity - stock.value.manpower))
const total = computed(() => manpowerPrice(price.value, stock.value.purchased, quantity.value))
const block = computed(() => {
  if (stock.value.purchased >= price.value.weeklyLimit) return t.errors.WEEKLY_LIMIT
  if (stock.value.manpower >= stock.value.capacity) return t.errors.STOCK_FULL
  if (!quantity.value || quantity.value > limit.value) return t.errors.INVALID_QUANTITY
  return total.value > props.gold ? t.errors.INSUFFICIENT_GOLD : ''
})
const { busy, locked, retry, error, send, resend } = useMilitaryOrder(props, () => {
  panel.value = 'overview'
  quantity.value = 1
  emit('purchased')
})
watch(quantity, () => { error.value = '' })
const art = useTemplateRef<HTMLCanvasElement>('art')
watchEffect(() => {
  const ctx = art.value?.getContext('2d')
  if (ctx) paintSite(ctx, 'plaza', 320, 224)
})
const working = computed(() => props.city.queues.construction.some(j => j.slotId === props.site.slotId))
const name = computed(() => interpolate(b.job, { name: b.names.plaza, level: props.site.current!.level }))
</script>

<template>
  <BuildingActionModal v-if="panel === 'upgrade'" :site="site" :city="city" :now="now" :prepare="prepare"
    :pending="pending" :completed="completed" @cancelled="emit('cancelled')" @close="emit('close')" />
  <KsModal v-else size="plaza" :title="panel === 'overview' ? b.names.plaza : t.buy" :model-value="true"
    @update:model-value="!busy && emit('close')">
    <div class="plaza ks-numeric">
      <template v-if="panel === 'overview'">
        <div class="overview">
          <div class="art tile">
            <canvas ref="art" width="320" height="224" :aria-label="name" />
            <span>{{ completed ? interpolate(b.done, { name: b.names.plaza, level: site.current!.level }) : name }}</span>
            <KsButton class="upgrade" size="sm" :disabled="locked" @click="panel = 'upgrade'">
              {{ working ? b.working : b.upgrade }}
            </KsButton>
          </div>
          <div class="tile">
            <span><HudIcon name="population" /> {{ t.stock }}</span>
            <strong class="stock">{{ stock.manpower }} / {{ stock.capacity }}</strong>
            <KsProgressBar compact :label="t.stock" :value="100 * stock.manpower / stock.capacity" />
          </div>
          <div class="tile split">
            <span>{{ t.weekly }} <b>+{{ stock.freeWeekly }}</b></span>
            <span>{{ t.purchased }} <b>{{ stock.purchased }} / {{ price.weeklyLimit }}</b></span>
          </div>
        </div>
        <div class="tile split tiers">
          <span v-for="(amount, i) in [price.firstGold, price.nextGold]" :key="i">
            {{ interpolate(t.tier, { from: i ? price.firstBand + 1 : 1, to: i ? price.weeklyLimit : price.firstBand }) }}
            <b><HudIcon name="gold" asset-id="ui.resource.gold" /> {{ amount }} {{ t.each }}</b>
          </span>
        </div>
        <div class="tile row">{{ t.reset }} <span>{{ t.left }} {{ duration(remainingSeconds(Date.parse(stock.nextReset), now)) }}</span></div>
        <div class="row actions">
          <span>{{ block || name }}</span>
          <KsButton class="buy" :disabled="locked" @click="panel = 'buy'">{{ t.buy }} →</KsButton>
        </div>
      </template>
      <template v-else>
        <div class="tile split">
          <span>{{ t.stock }} <strong>{{ stock.manpower }} / {{ stock.capacity }}</strong></span>
          <span>{{ t.purchased }} <strong>{{ stock.purchased }} / {{ price.weeklyLimit }}</strong></span>
        </div>
        <div class="tile row">
          {{ t.quantity }}
          <QuantityControl v-model="quantity" :label="t.quantity" :max="Math.max(1, limit)" :disabled="locked || limit <= 0" />
        </div>
        <div class="tile row after">{{ t.after }} <strong>{{ stock.manpower }} → {{ stock.manpower + (limit > 0 ? quantity : 0) }}</strong></div>
        <p v-if="error || block" role="alert">{{ error || block }}</p>
        <div class="row actions">
          <KsButton :disabled="locked" @click="panel = 'overview'; error = ''">{{ t.back }}</KsButton>
          <span class="total" :class="{ danger: total > gold }">{{ t.price }}
            <HudIcon name="gold" asset-id="ui.resource.gold" /> {{ formatFullNumber(total) }} {{ zhTW.resources.gold }}
          </span>
          <KsButton class="confirm-buy" variant="primary" :loading="busy" :disabled="locked || !!block"
            @click="!block && send({ kind: 'purchase-manpower', quantity })">{{ t.confirm }}</KsButton>
        </div>
        <KsActionFeedback v-if="retry" state="retryable" :message="b.failure" @retry="resend" @dismiss="emit('close')" />
      </template>
    </div>
  </KsModal>
</template>

<style scoped>
.plaza, .overview { display: grid; gap: var(--ks-space-3); font-size: var(--ks-font-sm) }
.overview { grid-template-columns: 34% 1fr }
.tile { background: var(--ks-bg-recessed); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm); padding: var(--ks-space-4) }
.art {
  display: grid; place-items: center; grid-row: span 2; gap: var(--ks-space-2); padding: var(--ks-space-2);
  background: radial-gradient(ellipse at 50% 30%, var(--ks-bg-floating), var(--ks-bg-recessed)); border: var(--ks-hud-frame);
}
canvas { width: 136px }
.upgrade { width: 86%; border-color: var(--ks-gold-muted) }
.row, .split { display: flex; justify-content: space-between; align-items: center; gap: var(--ks-space-3) }
.split > span { flex: 1; color: var(--ks-text-secondary) }
.split > span + span { border-left: var(--ks-hud-frame); padding-left: var(--ks-space-4) }
b, strong { display: block; margin-top: var(--ks-space-1); color: var(--ks-gold-bright); font-size: var(--ks-font-md) }
strong, .total { color: var(--ks-gold-bright); font-size: var(--ks-font-lg) }
.stock { font-size: 32px; margin-block: var(--ks-space-2) }
.after { background: var(--ks-success-bg) }
.after strong { color: var(--ks-success-text) }
.actions { padding-top: var(--ks-space-4); border-top: var(--ks-hud-frame); color: var(--ks-gold-bright) }
.actions .ks-button:last-child { min-width: 170px }
.danger, [role=alert] { color: var(--ks-danger-text); background: var(--ks-danger-bg); padding: var(--ks-space-2) }
.tiers > span, .tiers b, .total { display: flex; gap: var(--ks-space-2); align-items: center; justify-content: space-between }
.tiers b { margin: 0 }
.plaza .hud-icon { display: inline-block; vertical-align: middle; font-size: var(--ks-font-lg) }
</style>
