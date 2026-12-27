<script setup lang="ts">
import { computed, ref } from 'vue'
import { quoteTreatment, type BuildingSite, type Treatment } from '@kingdom/shared'
import { shelterCopy as t, buildingCopy, militaryCopy as m, zhTW } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import { resolveBuildingStageAsset } from '../../assets'
import BuildingPreview from '../BuildingPreview.vue'
import { remainingSeconds, resourceKinds, type HudCity, type PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsModal from '../ui/KsModal.vue'
import KsButton from '../ui/KsButton.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import KsProgressBar from '../ui/KsProgressBar.vue'
import BuildingActionModal from './BuildingActionModal.vue'
import UnitPortrait from './UnitPortrait.vue'
import QuantityControl from './QuantityControl.vue'
import { duration, useMilitaryOrder } from './military-action'

const props = defineProps<{
  healed?: Treatment[], city: HudCity, site: BuildingSite, now: number, prepare: PrepareCityAction, pending?: boolean, completed?: boolean
}>()
const emit = defineEmits<{ close: [], success: [message: string], cancelled: [] }>()
const upgrade = ref(false)
const preview = computed(() => resolveBuildingStageAsset('shelter', props.site.current?.level ?? 1).art!.id)
const construction = computed(() => props.city.queues.construction.find(j => j.slotId === props.site.slotId))
const stock = computed(() => props.city.shelter!)
const rules = computed(() => stock.value.rules)
const until = computed(() => Date.parse(stock.value.expandedUntil ?? '') || 0)
const remaining = computed(() => remainingSeconds(until.value, props.now))
const limit = computed(() => remaining.value ? rules.value.expanded : rules.value.slots)
const full = computed(() => stock.value.batches.length >= limit.value)
const slots = computed(() => Array.from({ length: Math.max(limit.value, ...stock.value.batches.map(b => b.slot)) },
  (_, i) => stock.value.batches.find(b => b.slot === i+1)))
const released = computed(() => props.healed?.filter(b => props.now < Date.parse(b.finishesAt)+60_000) ?? [])
const left = (batch: Treatment) => remainingSeconds(Date.parse(batch.finishesAt),props.now)
const expandBlock = computed(() => remaining.value + rules.value.hours * 3600 > rules.value.maxHours * 3600
  ? t.errors.EXPANSION_LIMIT : stock.value.orders < 1 ? t.errors.ORDER_REQUIRED : '')
const empty = () => ({ infantry: 0, archer: 0, cavalry: 0, scout: 0 })
const counts = ref(empty())
const quote = computed(() => quoteTreatment(stock.value.units, counts.value))
const short = (key: typeof resourceKinds[number]) => props.city.resources[key].value < quote.value.cost[key]
const block = computed(() => {
  if (!stock.value.units.some(u => u.wounded)) return t.none
  if (full.value) return t.errors.TREATMENT_FULL
  if (!quote.value.minutes) return t.select
  if (stock.value.units.some(u => counts.value[u.id] > u.wounded)) return t.errors.INSUFFICIENT_WOUNDED
  return resourceKinds.some(short) ? m.errors.INSUFFICIENT_RESOURCES : ''
})
const { busy, locked, retry, error, send, resend } = useMilitaryOrder(props, action => {
  if (action.kind === 'heal') counts.value = empty()
  emit('success', action.kind === 'heal' ? t.started : t.expanded)
})
</script>

<template>
  <BuildingActionModal v-if="upgrade" :city="city" :site="site" :now="now" :prepare="prepare"
    :pending="pending" :completed="completed" @cancelled="emit('cancelled')" @close="emit('close')">
    <template #default="tab">
      <KsButton :disabled="tab.locked" @click="upgrade = false">← {{ t.title }}</KsButton>
    </template>
  </BuildingActionModal>
  <KsModal v-else size="command" :title="buildingCopy.names.shelter" :model-value="true"
    @update:model-value="!busy && !retry && emit('close')">
    <div class="shelter ks-numeric">
      <aside>
        <div class="preview tile">
          <BuildingPreview :asset-id="preview" :alt="buildingCopy.names.shelter" />
          <strong>{{ interpolate(buildingCopy.job,{ name: buildingCopy.names.shelter, level: site.current!.level }) }}</strong>
        </div>
        <KsButton class="upgrade" :disabled="locked" @click="upgrade = true">{{ t.upgrade }}</KsButton>
      </aside>
      <section class="ward">
        <div class="row tile">
          <KsProgressBar v-if="construction" :label="construction.name" :remaining-seconds="remainingSeconds(construction.endsAt,now)"
            :value="100 * (now-construction.startedAt)/(construction.endsAt-construction.startedAt)" />
          <strong v-else>{{ t.title }}</strong>
          <strong>{{ t.slots }} {{ stock.batches.length }} / {{ limit }}</strong>
        </div>
        <div class="tile">
          <div class="row">
            <span>{{ interpolate(t.terms,{ slots: rules.expanded, hours: rules.hours, max: rules.maxHours }) }}</span>
            <span v-if="remaining">{{ t.remaining }} {{ duration(remaining) }}</span>
          </div>
          <div class="row">
            <span>{{ interpolate(t.orders, { count: stock.orders }) }}</span>
            <span v-if="expandBlock" class="short">{{ expandBlock }}</span>
            <KsButton class="expand" size="sm" :disabled="locked || !!expandBlock" @click="send({kind:'expand-slots'})">
              {{ remaining ? t.extend : t.expand }}
            </KsButton>
          </div>
        </div>
        <section class="slots">
          <article v-for="(batch,i) in slots" :key="i" class="tile" :data-slot="i+1">
            <template v-if="batch">
              <div class="row"><strong>{{ t.slots }}</strong>{{ left(batch) ? duration(left(batch)) : t.waiting }}</div>
              <div class="units">
                <span v-for="(count,id) in batch.troops" :key="id"><UnitPortrait :unit="id" />{{ count }}</span>
              </div>
              <KsProgressBar compact :label="t.slots" :value="100*(now-Date.parse(batch.startsAt))/(Date.parse(batch.finishesAt)-Date.parse(batch.startsAt))" />
            </template>
            <template v-else-if="released.some(b => b.slot === i+1)">
              <strong class="returned">{{ t.healed }}</strong>
              <div class="units">
                <span v-for="(count,id) in released.find(b => b.slot === i+1)?.troops" :key="id">
                  <UnitPortrait :unit="id" />{{ count }}
                </span>
              </div>
            </template>
            <span v-else class="free">{{ t.free }}</span>
          </article>
        </section>
      </section>
      <section class="wounded">
        <article v-for="unit in stock.units" :key="unit.id" class="tile" :data-picked="!!counts[unit.id]">
          <div class="row">
            <UnitPortrait :unit="unit.id" />
            <div><strong>{{ m.names[unit.id] }}</strong><p>{{ m.tabs[unit.id] }} · {{ t.pool }} {{ unit.wounded }}</p></div>
          </div>
          <QuantityControl v-model="counts[unit.id]" allow-zero :max="unit.wounded" :disabled="locked || !unit.wounded"
            :label="interpolate(t.amount,{name:m.names[unit.id]})" @update:model-value="error = ''" />
        </article>
      </section>
      <div class="row tile costs">
        <strong>{{ t.total }}</strong>
        <span v-for="key in resourceKinds" :key="key" :class="{ short: short(key) }">
          <HudIcon :name="key" /> {{ zhTW.resources[key] }} {{ quote.cost[key] }}
        </span>
        <span>{{ t.manpower }} {{ rules.manpower }}</span>
        <span>{{ m.duration }} {{ duration(quote.minutes * 60) }}</span>
      </div>
      <div class="row actions">
        <KsActionFeedback v-if="retry" persistent state="retryable" :message="buildingCopy.failure" @retry="resend" />
        <span v-else role="status" :class="{short: error || (block && block !== t.select)}">{{ error || block || t.ready }}</span>
        <KsButton class="heal" variant="primary" :loading="busy" :disabled="locked || !!block"
          @click="send({kind:'heal',troops:{ ...counts }})">{{ t.submit }}</KsButton>
      </div>
    </div>
  </KsModal>
</template>

<style scoped>
.shelter, aside, .ward, .tile { display: grid; gap: var(--ks-space-2) }
.shelter { grid-template-columns: 205px 1fr; font-size: var(--ks-font-sm); color: var(--ks-text-secondary) }
.tile { padding: 10px 14px; background: var(--ks-bg-recessed); border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm) }
.row, .units, .units span, .costs span { display: flex; align-items: center; gap: var(--ks-space-1) }
.row { justify-content: space-between }
strong { color: var(--ks-gold-bright) }
.preview .building-preview { width: 100%; height: 160px }
.preview { width: 205px; height: 192px; padding: 0; gap: 0; text-align: center; overflow: hidden; background: radial-gradient(ellipse, var(--ks-gold-glow), var(--ks-bg-recessed)) }
.ward > .row > :first-child { flex: 1; margin-right: var(--ks-space-4) }
.slots, .wounded { display: grid; gap: var(--ks-space-2); grid-template-columns: repeat(3,minmax(0,1fr)) }
.slots { min-height: 92px }
.slots article { padding: 7px 9px; background: var(--ks-bg-card) }
.units { flex-wrap: wrap; font-size: var(--ks-font-xs) }
.units .portrait { width: 26px }
.returned { color: var(--ks-success-text) }
.free { place-self: center; color: var(--ks-text-muted) }
.wounded, .costs, .actions { grid-column: 1 / -1 }
.wounded { grid-template-columns: repeat(4,minmax(0,1fr)); max-height: 245px; overflow-y: auto }
.wounded .row { justify-content: start; gap: var(--ks-space-3) }
.wounded p { margin-top: 4px; font-size: var(--ks-font-xs) }
.wounded [data-picked=true] { border-color: var(--ks-gold-primary); background: var(--ks-gold-glow) }
.short { color: var(--ks-danger-text) }
.costs .hud-icon { font-size: 21px }
.heal { min-width: 156px }
</style>
