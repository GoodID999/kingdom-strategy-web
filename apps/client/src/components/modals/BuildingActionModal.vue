<script setup lang="ts">
import { computed, ref, shallowRef, useTemplateRef, watch, watchEffect } from 'vue'
import { cancellationRefund, type HeroState, type BuildingAction, type BuildingSite } from '@kingdom/shared'
import { GameError } from '../../api/game-client'
import { paintSite } from '../../pixi/site-art'
import { resolveBuildingStageAsset } from '../../assets'
import { formatFullNumber as number } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { commandCopy, buildingCopy as t, militaryCopy, hudCopy as hud, zhTW } from '../../i18n/zh-TW'
import { remainingSeconds, resourceKinds, type HudCity, type PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import BuildingPreview from '../BuildingPreview.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import KsButton from '../ui/KsButton.vue'
import KsModal from '../ui/KsModal.vue'
import KsProgressBar from '../ui/KsProgressBar.vue'
import GovernorModal from './GovernorModal.vue'
import EmptySiteModal from './EmptySiteModal.vue'

const props = defineProps<{
  command?: HeroState, site: BuildingSite, city: HudCity, now: number, prepare: PrepareCityAction, pending?: boolean, completed?: boolean
}>()
const emit = defineEmits<{ close: [], select: [slotId: string], cancelled: [] }>()
const name = computed(() => t.names[props.site.type])
const job = computed(() => props.city.queues.construction.find(j => j.slotId === props.site.slotId))
const empty = computed(() => !props.site.current && !job.value)
const target = computed(() => props.site.target)
const level = (n: number) => interpolate(t.level, { level: n })
const preview = computed(() => resolveBuildingStageAsset(props.site.type, props.site.current?.level ?? 1).art?.id)
const miniature = useTemplateRef<HTMLCanvasElement>('miniature')
watchEffect(() => {
  const element = miniature.value
  const ctx = element?.getContext('2d')
  if (!element || !ctx) return
  ctx.clearRect(0, 0, element.width, element.height)
  paintSite(ctx, props.site.type, element.width, element.height)
})
const governing = ref(false)
const confirming = ref(false)
const title = computed(() => confirming.value ? t.confirm : empty.value ? t.empty + ' · ' + name.value : name.value)
const cancellable = computed(() => {
  const work = job.value
  const paid = work?.cost
  return work && work.endsAt > props.now && paid && resourceKinds.every(key => Number.isSafeInteger(paid[key]) && paid[key] >= 0)
})
const busy = ref(false)
const retry = shallowRef<() => Promise<void>>()
const error = ref('')
const locked = computed(() => busy.value || !!retry.value || !!props.pending)
const costs = computed(() => resourceKinds.map(key => {
  const amount = (job.value ? job.value.cost : target.value?.cost)?.[key] ?? 0
  return { key, amount: confirming.value ? cancellationRefund(amount) : amount,
    missing: !job.value && amount > props.city.resources[key].value }
}))
const effects = computed(() => {
  const { current, manpowerCapacity } = props.site
  const next = target.value ?? current
  const rows: { label: string, before: number, after: number }[] = []
  if (!next) return rows
  for (const key of resourceKinds) {
    const resource = zhTW.resources[key]
    if (next.hourly[key]) rows.push({ label: interpolate(t.hourly, { resource }),
      before: current?.hourly[key] ?? 0, after: next.hourly[key] })
    if (next.storage[key]) rows.push({ label: interpolate(t.capacity, { resource }),
      before: current?.storage[key] ?? 0, after: next.storage[key] })
  }
  if (next.populationCap) rows.push({ label: interpolate(t.capacity, { resource: hud.population }),
    before: current?.populationCap ?? 0, after: next.populationCap })
  if (manpowerCapacity || props.site.currentManpowerCapacity) rows.push({ label: t.manpower,
    before: props.site.currentManpowerCapacity ?? 0, after: manpowerCapacity ?? 0 })
  if (props.site.type === 'plaza' && props.city.military) {
    const { freeWeekly, pricing } = props.city.military
    rows.push({ label: militaryCopy.weekly, before: freeWeekly, after: props.site.nextFreeWeekly ?? freeWeekly })
    rows.push({ label: militaryCopy.quota, before: pricing.weeklyLimit, after: pricing.weeklyLimit })
  }
  return rows
})
const checks = computed(() => {
  const rows: { text: string, missing: boolean }[] = []
  const row = target.value
  if (!row || job.value) return rows
  for (const [type, required] of [['town-hall', row.hallRequired], ['plaza', row.plazaRequired]] as const) {
    if (!required) continue
    const current = props.city.sites?.find(s => s.type === type)?.current?.level ?? 0
    const missing = current < required
    rows.push({ missing, text: interpolate(missing ? t.need : t.meets, { name: t.names[type], level: required, current }) })
  }
  const { value, capacity } = props.city.population
  if (row.type !== 'house') {
    for (const [label, required, actual] of [[t.threshold, row.populationRequired, value],
      [t.populationNeeded, row.populationCost, capacity - value]] as const) {
      if (required) rows.push({ missing: actual < required, text: label + ' ' + number(required) })
    }
  }
  if (props.city.queues.construction.length >= props.city.constructionCapacity) rows.push({ missing: true, text: t.full })
  return rows
})
const blocked = computed(() => checks.value.some(row => row.missing) || costs.value.some(c => c.missing))
watch([() => props.site.slotId, () => job.value?.id], () => {
  error.value = ''
  confirming.value = false
  retry.value = undefined
})

function dismiss() {
  if (busy.value) return
  if (!confirming.value || retry.value) return emit('close')
  confirming.value = false
  error.value = ''
}

async function send(operation: () => Promise<void>) {
  if (busy.value) return
  const cancellation = confirming.value
  busy.value = true
  retry.value = undefined
  error.value = ''
  try {
    await operation()
    if (cancellation) emit('cancelled')
    emit('close')
  } catch (reason) {
    if (reason instanceof GameError && !['REQUEST_BUSY', 'SERVICE_UNAVAILABLE', 'INVALID_RESPONSE'].includes(reason.message)) {
      error.value = t.errors[reason.message as keyof typeof t.errors] ?? t.rejected
    } else retry.value = operation
  } finally {
    busy.value = false
  }
}

function cancel() {
  if (locked.value || !confirming.value || !cancellable.value || !job.value) return
  void send(props.prepare(props.city.id, { kind: 'cancel', jobId: job.value.id }))
}

function submit() {
  if (locked.value || job.value || blocked.value || !target.value) return
  const { buildingId, slotId, type } = props.site
  const action: BuildingAction = buildingId ? { kind: 'upgrade', buildingId } : { kind: 'construct', slotId, buildingType: type }
  void send(props.prepare(props.city.id, action))
}
</script>

<template>
  <GovernorModal v-if="governing && command" :command="command" :city="city" :prepare="prepare" :pending="pending"
    @close="governing=false" />
  <KsModal v-else :key="confirming ? 'refund' : 'details'" :title="title" :model-value="true" @update:model-value="dismiss">
    <div class="building-action ks-numeric">
      <template v-if="confirming && job">
        <strong class="refund-job">{{ job.name }}</strong>
        <p class="refund-warning" role="alert">{{ t.refund }}</p>
      </template>
      <template v-else>
        <slot :locked="locked" />
        <EmptySiteModal v-if="empty" :city="city" :selected="site.slotId" :locked="locked" @select="emit('select', $event)" />
        <KsProgressBar v-if="job" :label="job.name" :remaining-seconds="remainingSeconds(job.endsAt, now)"
          :value="100 * (now - job.startedAt) / (job.endsAt - job.startedAt)" />
        <div v-if="completed && !job" class="complete" role="status">
          ✓ {{ interpolate(t.done, { name, level: site.current?.level ?? 1 }) }}
        </div>
        <div class="overview">
          <div class="art">
            <BuildingPreview v-if="preview" :asset-id="preview" :alt="name" />
            <canvas v-else ref="miniature" width="320" height="224" :aria-label="name" />
            <strong>{{ name }} · {{ site.current ? level(site.current.level) : interpolate(t.target, { level: 1 }) }}</strong>
          </div>
          <div class="details">
            <p>{{ t.purposes[site.type] }}</p>
            <div class="stats">
              <span>{{ zhTW.innerCity.level }}</span>
              <span>{{ site.current ? level(site.current.level) : '—' }}</span>
              <span v-if="target">→</span><strong v-if="target">{{ level(target.level) }}</strong>
              <template v-for="row in effects" :key="row.label">
                <span class="stat-label">{{ row.label }}</span><b>{{ number(row.before) }}</b>
                <span v-if="target">→</span><strong v-if="target">{{ number(row.after) }}</strong>
              </template>
            </div>
            <div v-if="target" class="time">
              <span>{{ t.duration }} <b>{{ interpolate(t.minutes, { count: job ? (job.endsAt - job.startedAt) / 60000 : target.minutes }) }}</b></span>
              <span><HudIcon name="population" tone="mist" />{{ t.population }} <b>+{{ job?.populationCost ?? target.populationCost }}</b></span>
            </div>
          </div>
        </div>
      </template>
      <template v-if="target || job">
        <h3>{{ confirming ? t.refundDetails : t.cost }}</h3>
        <ul class="costs">
          <li v-for="c in costs" :key="c.key" :class="{ missing: c.missing }">
            <HudIcon :name="c.key" :asset-id="'ui.icon.resource.' + c.key" />
            {{ zhTW.resources[c.key] }} <b>{{ number(c.amount) }}</b>
          </li>
        </ul>
        <p v-if="confirming" class="refund-note">{{ t.refundNote }}{{ city.foodDebt ? t.foodDebt : '' }}</p>
        <div v-else class="requirements">
          <span v-if="job">{{ job.endsAt <= now ? hud.awaitingSettlement : t.working }}</span>
          <div v-else>
            <p v-if="!checks.length && !blocked">✓ {{ t.ready }}</p>
            <p v-for="row in checks" :key="row.text" :class="{ missing: row.missing }">{{ row.missing ? '!' : '✓' }} {{ row.text }}</p>
          </div>
          <span>{{ t.slots }} {{ city.queues.construction.length }} / {{ city.constructionCapacity }}</span>
        </div>
      </template>
      <p v-else class="complete">{{ t.atMax }}</p>
      <p v-if="job && !cancellable" class="missing" role="alert">{{ job.endsAt <= now ? t.errors.JOB_NOT_ACTIVE : t.rejected }}</p>
      <p v-if="error" class="missing" role="alert">{{ error }}</p>
      <KsActionFeedback v-if="busy" state="submitting" :message="t.loading" />
      <KsActionFeedback v-else-if="retry" state="retryable" :message="t.failure"
        @retry="retry && send(retry)" @dismiss="emit('close')" />
    </div>
    <template #actions>
      <KsButton v-if="site.type==='town-hall' && command && !confirming" class="manage-governor"
        :disabled="locked" @click="governing=true">{{ commandCopy.governor }}</KsButton>
      <template v-if="confirming">
        <KsButton :disabled="locked" @click="dismiss">{{ t.keep }}</KsButton>
        <KsButton variant="danger" class="confirm-work" :loading="busy" :disabled="locked || !cancellable"
          @click="cancel">{{ t.confirm }}</KsButton>
      </template>
      <KsButton v-else-if="job" variant="danger" class="confirm-work" :disabled="locked || !cancellable"
        @click="confirming = true">{{ t.cancel }}</KsButton>
      <KsButton v-else-if="target" variant="primary" class="confirm-work" :loading="busy" :disabled="blocked || locked"
        @click="submit">{{ empty ? t.build + name : t.upgrade }} {{ level(target.level) }}</KsButton>
    </template>
  </KsModal>
</template>

<style scoped>
.building-action, .details { display: grid; gap: var(--ks-space-3); font-size: var(--ks-font-sm) }
.overview { display: grid; grid-template-columns: 32% 1fr; gap: var(--ks-space-3) }
.art, .stats, .time, .costs li, .requirements, .complete {
  background: var(--ks-bg-recessed);
  border: var(--ks-hud-separator);
  border-radius: var(--ks-radius-sm);
  padding: var(--ks-space-2);
}
.art {
  display: grid;
  grid-template-rows: 1fr auto;
  place-items: center;
  background: radial-gradient(ellipse at 50% 40%, var(--ks-bg-floating), var(--ks-bg-recessed) 70%);
  border: var(--ks-hud-frame);
  color: var(--ks-gold-bright);
}
.art .building-preview, .art canvas { width: 94%; height: 112px; object-fit: contain }
.art strong { width: 100%; border-top: var(--ks-hud-frame); padding-top: var(--ks-space-2); text-align: center }
.details { align-content: center; gap: var(--ks-space-2); color: var(--ks-text-secondary) }
.details p, h3 { color: var(--ks-gold-bright); font-size: var(--ks-font-sm) }
.stats { display: grid; grid-template-columns: 1fr auto auto auto; gap: var(--ks-space-2); align-items: center }
.stat-label { grid-column: 1 }
.stats strong, .complete, .requirements { color: var(--ks-success-text) }
.stats strong { background: var(--ks-success-bg); padding: var(--ks-space-1) var(--ks-space-2); text-align: center }
.time, .requirements, .time span, .costs li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ks-space-1);
  font-size: var(--ks-font-xs);
}
.time b, .stats b { color: var(--ks-text-primary) }
.costs { list-style: none; display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--ks-space-1); margin: 0; padding: 0 }
.costs li { white-space: nowrap; padding-inline: var(--ks-space-1) }
.costs b { margin-left: auto }
.refund-job { font-size: var(--ks-font-lg); color: var(--ks-gold-bright) }
.refund-warning { color: var(--ks-danger-text); line-height: 1.6 }
.refund-note { color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
.costs .hud-icon, .time .hud-icon { font-size: 18px }
.requirements, .complete { border: var(--ks-hud-frame); line-height: 1.7 }
.requirements > span:last-child { color: var(--ks-text-secondary) }
.missing { color: var(--ks-danger-text) }
.costs .missing { border-color: var(--ks-danger-border); background: var(--ks-danger-bg) }
.confirm-work { min-width: 184px }
</style>
