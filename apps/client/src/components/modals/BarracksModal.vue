<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { trainingLimit, type UnitId } from '@kingdom/shared'
import { buildingCopy as b, militaryCopy as t, hudCopy, zhTW } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import { formatFullNumber } from '../../display-format'
import { remainingSeconds, resourceKinds, type HudCity, type PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsModal from '../ui/KsModal.vue'
import KsProgressBar from '../ui/KsProgressBar.vue'
import KsButton from '../ui/KsButton.vue'
import KsTabs from '../ui/KsTabs.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import QuantityControl from './QuantityControl.vue'
import UnitPortrait from './UnitPortrait.vue'
import { duration, useMilitaryOrder } from './military-action'

const props = defineProps<{
  city: HudCity, initial: UnitId, now: number, prepare: PrepareCityAction, pending?: boolean
}>()
const emit = defineEmits<{ close: [], upgrade: [slotId: string] }>()
const selected = ref<string>(props.initial)
const quantity = ref(1)
const stock = computed(() => props.city.military!)
const tabs = computed(() => stock.value.units.map(u => ({ id: u.id, label: t.tabs[u.id],
  badge: stock.value.batches.filter(j => j.unitId === u.id).length })))
const unit = computed(() => stock.value.units.find(u => u.id === selected.value)!)
const site = computed(() => props.city.sites?.find(s => s.type === unit.value.facility))
const queue = computed(() => stock.value.batches.filter(j => j.facility === unit.value.facility))
const active = computed(() => queue.value.find(j => j.status === 'training'))
const waiting = computed(() => queue.value.filter(j => j.status === 'queued'))
const manpower = computed(() => quantity.value * unit.value.populationCost)
const costs = computed(() => resourceKinds.map(key => {
  const value = unit.value.trainCost[key] * quantity.value
  return { key, value, short: value > props.city.resources[key].value }
}))
const block = computed(() => {
  if (!site.value?.current) return t.errors.FACILITY_REQUIRED
  if (queue.value.length >= trainingLimit) return t.errors.QUEUE_FULL
  if (!quantity.value) return t.errors.INVALID_QUANTITY
  if (manpower.value > stock.value.manpower) return t.errors.INSUFFICIENT_MANPOWER
  return costs.value.some(c => c.short) ? t.errors.INSUFFICIENT_RESOURCES : ''
})
const { locked, busy, retry, error, send, resend } = useMilitaryOrder(props, () => { quantity.value = 1 })
watch(selected, () => { quantity.value = 1; error.value = '' })
watch(quantity, () => { error.value = '' })
const count = (n: number) => interpolate(t.count, { count: n })
</script>

<template>
  <KsModal size="barracks" :title="hudCopy.destinations.barracks" :model-value="true" @update:model-value="!busy && emit('close')">
    <KsTabs v-model="selected" :items="tabs" :label="hudCopy.destinations.barracks" :state="locked ? 'disabled' : 'default'">
      <div class="barracks ks-numeric">
        <section class="queue inset">
          <header>
            <span>⚐ {{ b.names[unit.facility] }} {{ site?.current ? interpolate(b.level, { level: site.current.level }) : t.locked }}</span>
            <KsButton v-if="site?.current" size="sm" :disabled="locked" @click="emit('upgrade', site.slotId)">{{ b.upgrade }}</KsButton>
          </header>
          <div v-if="active" class="batch active">
            <UnitPortrait :unit="active.unitId" />
            <div>
              <header>{{ t.training }} <time>{{ t.left }} {{ duration(remainingSeconds(Date.parse(active.finishesAt), now)) }}</time></header>
              {{ t.names[active.unitId] }} {{ count(active.quantity) }}
              <KsProgressBar compact :label="t.training" :value="100 * (now - Date.parse(active.startsAt)) / active.durationMs" />
            </div>
          </div>
          <div v-else class="batch active vacant">{{ t.training }} · {{ t.vacant }}</div>
          <header>{{ t.waiting }} <span>{{ waiting.length }} / {{ trainingLimit - 1 }}</span></header>
          <div v-for="n in trainingLimit - 1" :key="n" class="batch" :class="{ vacant: !waiting[n-1] }">
            <small>{{ String(n).padStart(2, '0') }}</small>
            <template v-if="waiting[n-1]">
              <UnitPortrait :unit="unit.id" />
              <div>
                <header>{{ t.names[unit.id] }} {{ count(waiting[n-1]!.quantity) }}
                  <time>{{ t.duration }} {{ duration(waiting[n-1]!.durationMs / 1000) }}</time>
                </header>
                <KsProgressBar compact :label="t.waiting" :value="0" />
              </div>
            </template>
            <span v-else>{{ t.vacant }}</span>
          </div>
        </section>
        <section class="orders">
          <div class="unit">
            <UnitPortrait :unit="unit.id" />
            <div>
              <h3>{{ t.names[unit.id] }}</h3>
              {{ t.tabs[unit.id] }} · {{ t.standby }} {{ count(unit.standby) }}
            </div>
            <div>{{ t.unitTime }} <b>{{ duration(unit.trainMinutes * 60) }}</b></div>
            <div>{{ t.unitCost }} <b>{{ unit.populationCost }}</b></div>
          </div>
          <p v-if="!site?.current" class="need">
            {{ interpolate(b.target, { level: 1 }) }} {{ b.names[unit.facility] }}
            <span v-if="site?.target"> · {{ b.names['town-hall'] }} {{ interpolate(b.level, { level: site.target.hallRequired }) }} · {{ b.names.plaza }} {{ interpolate(b.level, { level: site.target.plazaRequired }) }}</span>
          </p>
          <div class="inset requirements">
            <header>{{ t.order }}</header>
            <div class="totals">
              <div>{{ t.duration }}<b>{{ duration(quantity * unit.trainMinutes * 60) }}</b></div>
              <div>{{ t.required }}<b :class="{ short: manpower > stock.manpower }">{{ manpower }} <small>（{{ count(quantity) }} × {{ unit.populationCost }}）</small></b></div>
              <div>{{ t.available }}<b>{{ stock.manpower }}</b></div>
            </div>
            <header>{{ t.material }}</header>
            <div class="costs">
              <span v-for="c in costs" :key="c.key" :class="{ short: c.short }">
                <HudIcon :name="c.key" :asset-id="'ui.resource.' + c.key" />{{ zhTW.resources[c.key] }}
                <strong>{{ formatFullNumber(c.value) }}</strong>
              </span>
            </div>
            <div class="submit">
              <div>{{ t.amount }}<QuantityControl v-model="quantity" :label="t.amount" :max="Math.max(stock.capacity, stock.manpower, 1)" :disabled="locked || !site?.current" /></div>
              <div class="confirmation">
                <p v-if="error || block" class="short" role="alert">{{ error || block }}</p>
                <KsButton variant="primary" class="confirm-train" :loading="busy" :disabled="locked || !!block"
                  @click="!block && send({ kind: 'enqueue', unitId: unit.id, quantity })">
                  {{ interpolate(t.train, { count: quantity }) }}
                </KsButton>
              </div>
            </div>
            <KsActionFeedback v-if="retry" state="retryable" :message="b.failure" @retry="resend" @dismiss="emit('close')" />
          </div>
        </section>
      </div>
    </KsTabs>
  </KsModal>
</template>

<style scoped>
.barracks { display: grid; grid-template-columns: 33% 1fr; gap: var(--ks-space-3); font-size: var(--ks-font-sm) }
.inset, .costs span { background: var(--ks-bg-recessed); border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm) }
.queue, .requirements { display: grid; padding: var(--ks-space-3); gap: var(--ks-space-2) }
.queue { grid-template-rows: 32px 84px 30px repeat(4, 62px) }
header, .batch, .unit, .costs span, .submit { display: flex; align-items: center; gap: var(--ks-space-2) }
header { justify-content: space-between; color: var(--ks-gold-bright) }
.batch, .unit, .totals { padding: var(--ks-space-2); border-radius: var(--ks-radius-sm); background: var(--ks-bg-card); border: var(--ks-hud-frame) }
.batch { font-size: var(--ks-font-xs) }
.batch > div { flex: 1 }
.batch header { flex-wrap: wrap; gap: 0; margin-bottom: var(--ks-space-1) }
.batch small { color: var(--ks-gold-primary) }
.batch .ks-progress { margin-top: var(--ks-space-2) }
.active { background: var(--ks-success-bg); font-size: var(--ks-font-sm) }
.active .portrait { width: 54px }
.vacant { color: var(--ks-text-secondary); background: var(--ks-bg-panel); border: var(--ks-hud-separator) }
.orders { display: grid; gap: var(--ks-space-3); grid-template-rows: auto 1fr }
.orders:has(.need) { grid-template-rows: auto auto 1fr }
.unit { background: var(--ks-full-bg); border: var(--ks-hud-rim); gap: var(--ks-space-4) }
.unit .portrait { width: 76px }
.unit div:nth-child(3) { margin-left: auto }
.unit div:last-child { padding-inline: var(--ks-space-4); border-left: var(--ks-hud-frame) }
.unit h3 { font-size: var(--ks-font-lg); margin-bottom: var(--ks-space-2) }
.need { color: var(--ks-warning-text) }
.requirements { padding: var(--ks-space-4); gap: var(--ks-space-3) }
.totals, .costs { display: grid; gap: var(--ks-space-2); grid-template-columns: 1fr 1.35fr 1fr }
.totals { padding: var(--ks-space-4); align-items: center }
.totals > div + div { padding-left: var(--ks-space-4); border-left: var(--ks-hud-frame) }
b { display: block; margin-top: var(--ks-space-2); color: var(--ks-gold-bright); font-size: var(--ks-font-lg) }
small { font-size: var(--ks-font-xs); color: var(--ks-text-secondary) }
.costs { grid-template-columns: repeat(4, 1fr) }
.costs span { padding: var(--ks-space-2); background: var(--ks-bg-panel); flex-wrap: wrap }
.hud-icon { font-size: var(--ks-font-lg) }
strong { margin-left: auto; color: var(--ks-gold-bright) }
.short, .short strong { color: var(--ks-danger-text) }
.costs .short { border-color: var(--ks-danger-border); background: var(--ks-danger-bg) }
.submit { border-top: var(--ks-hud-frame); padding-top: var(--ks-space-3); align-items: end; justify-content: end; gap: var(--ks-space-5) }
.submit > div { text-align: center; display: grid; gap: var(--ks-space-2) }
.confirm-train { min-width: 174px }
</style>
