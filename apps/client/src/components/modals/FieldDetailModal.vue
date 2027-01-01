<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { FieldDetail, HeroState, Mission } from '@kingdom/shared'
import { GameError, type WorldReader } from '../../api/game-client'
import { mapCopy as map, fieldCopy as t, questCopy, zhTW } from '../../i18n/zh-TW'
import { remainingSeconds, resourceKinds, type HudCity, type PrepareCityAction } from '../hud/hud-model'
import HudIcon from '../hud/HudIcon.vue'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import KsModal from '../ui/KsModal.vue'
import KsButton from '../ui/KsButton.vue'
import KsEmptyState from '../ui/KsEmptyState.vue'
import CombatUnitPortrait from './CombatUnitPortrait.vue'
import TeamSelectionList from './TeamSelectionList.vue'
import { unitName } from './combat-display'
import { duration, useMilitaryOrder } from './military-action'

const props = defineProps<{
  targetId: string, expiresAt: string, now: number, clock?: () => number, city: HudCity, cities: readonly HudCity[], command: HeroState,
  prepare: PrepareCityAction, load: WorldReader['field'], pending?: boolean, refresh?: number
}>()
const emit = defineEmits<{ close: [], viewed: [id: string], success: [message: string], invalid: [] }>()
const field = shallowRef<FieldDetail>()
const mode = ref<'detail' | 'dispatch' | 'withdraw' | 'change'>('detail')
const loading = ref(false)
const gone = ref(false)
const teamId = ref('')
const cityId = ref('')
const replaceId = ref('')
const mine = computed(() => !!field.value?.beneficiaryCityId)
const active = computed(() => field.value?.garrisons.some(g => g.boostActive))
const remaining = (iso: string) => remainingSeconds(Date.parse(iso), props.now)
const seconds = computed(() => remaining(field.value?.expiresAt ?? props.expiresAt))
const expired = computed(() => gone.value || !seconds.value)
const title = computed(() => mode.value === 'withdraw' ? t.withdraw : mode.value === 'change' ? t.change :
  mode.value === 'dispatch' ? t.select : map.fields[resource.value])
const resource = computed(() => field.value?.boost?.primaryResource ?? 'gold')
const cityName = (id: string | null) => props.cities.find(c => c.id === id)?.name
const beneficiary = computed(() => field.value?.cities.find(c => c.cityId === cityId.value && c.onMap))
const full = computed(() => !!beneficiary.value && beneficiary.value.used >= beneficiary.value.cap)
const source = computed(() => beneficiary.value?.sources.find(s => s.targetId === replaceId.value && remaining(s.expiresAt)))
const units = computed(() => field.value?.formations ?? [])
const stationed = computed(() => units.value.filter(team => field.value?.garrisons.some(g => g.formationId === team.formationId)))
const teams = computed(() => mode.value === 'withdraw' ? stationed.value.filter(team => team.status === 'garrisoned') :
  units.value.filter(team => team.eligible && team.status === 'idle' &&
    Object.entries(team.troops).some(([id,count]) => id !== 'scout' && count > 0)))
const selected = computed(() => teams.value.find(team => team.formationId === teamId.value))
const mission = ref<Mission>('attack')
const last = computed(() => stationed.value.length === 1)
const { send, resend, busy, retry, locked, error } = useMilitaryOrder(props, action => {
  const message = action.kind === 'withdraw' ? last.value ? active.value ? t.stopped : t.retired : t.withdrawing :
    action.kind === 'beneficiary' ? active.value ? t.replaced : t.activated : t.sent
  emit('close')
  emit('success', message)
}, code => {
  if (code === 'FIELD_UNAVAILABLE') gone.value = true
})
let request: AbortController | undefined
async function fetchField() {
  if (busy.value || retry.value || expired.value) return
  request?.abort()
  const { signal } = request = new AbortController()
  loading.value = true
  field.value = undefined
  mode.value = 'detail'
  error.value = ''
  try {
    const data = await props.load(props.targetId, signal)
    if (signal.aborted) return
    if (data.targetId !== props.targetId || !remaining(data.expiresAt)) {
      gone.value = true
      return
    }
    field.value = data
    cityId.value = data.beneficiaryCityId ?? props.city.id
    if (data.kind === 'gold') emit('viewed', data.targetId)
  } catch (reason) {
    if (reason instanceof GameError && reason.message === 'FIELD_UNAVAILABLE') gone.value = true
  } finally {
    if (!signal.aborted) loading.value = false
  }
}
watch(() => props.refresh, fetchField, { immediate: true })
onBeforeUnmount(() => request?.abort())
function choose(next: typeof mode.value, order?: Mission) {
  if (locked.value || !field.value || expired.value) return
  mode.value = next
  error.value = ''
  replaceId.value = ''
  if (order) mission.value = order
  teamId.value = teams.value[0]?.formationId ?? ''
  cityId.value = next === 'change' && active.value
    ? field.value.cities.find(c => c.onMap && c.cityId !== field.value?.beneficiaryCityId)?.cityId ?? ''
    : field.value.beneficiaryCityId ?? props.city.id
}
const blocked = computed(() => {
  const f = field.value
  if (!f || locked.value || expired.value || loading.value) return true
  if (mode.value === 'dispatch') return !selected.value || !f.missions.includes(mission.value) || mission.value === 'occupy' && !beneficiary.value
  if (mode.value === 'withdraw') return !!f.battleId || !selected.value
  return mode.value !== 'change' || !!f.battleId || !beneficiary.value ||
    active.value && f.beneficiaryCityId === cityId.value || full.value && !source.value
})
function validTarget() {
  if (!field.value || expired.value) return false
  if ((props.clock?.() ?? props.now) >= Date.parse(field.value.expiresAt)) gone.value = true
  return !gone.value
}
function submit() {
  if (blocked.value || !validTarget()) return
  const targetId = props.targetId
  if (mode.value === 'change') {
    send({ kind: 'beneficiary', targetId, beneficiaryCityId: cityId.value, replaceTargetId: source.value?.targetId })
  } else if (mode.value === 'withdraw') {
    send({ kind: 'withdraw', targetId, formationId: teamId.value })
  } else if (selected.value) {
    send({ kind: 'dispatch', cityId: selected.value.cityId, formationId: teamId.value, targetId,
      missionType: mission.value, beneficiaryCityId: mission.value === 'occupy' ? cityId.value : undefined })
  }
}
</script>

<template>
  <KsModal :model-value="true" size="plaza" :title="expired ? t.expired : title"
    @update:model-value="!busy && (!retry || expired) && emit('close')">
    <div class="field-detail ks-numeric" :data-mode="mode">
      <KsEmptyState v-if="expired" :title="active ? t.expiredActive : t.expires" />
      <p v-else-if="loading" role="status">{{ t.loading }}</p>
      <KsEmptyState v-else-if="!field" :title="t.failed">
        <template #actions><KsButton @click="fetchField">{{ zhTW.retry }}</KsButton></template>
      </KsEmptyState>
      <template v-else>
        <div class="row field-head">
          <HudIcon :name="resource" :asset-id="'ui.resource.' + resource" />
          <b>{{ map.fields[resource] }}</b><small>Lv.{{ field.level }}</small>
          <span>({{ field.x }}, {{ field.y }})</span>
          <strong>{{ field.battleId ? t.fighting : mine ? t.held : field.ownerPlayerId ? t.other : t.npc }}</strong>
        </div>
        <template v-if="mode === 'detail'">
          <div v-if="mine" class="box">
            <div class="row">{{ t.beneficiary }} · {{ cityName(field.beneficiaryCityId) }}
              <strong>{{ t.sources }} · {{ beneficiary?.used }} / {{ beneficiary?.cap }}</strong>
            </div>
            <TeamSelectionList v-if="stationed.length" :teams="stationed" :cities="cities" :heroes="command.heroes" stationed disabled />
          </div>
          <template v-else>
            <div v-if="field.intelVisible" class="box">
              <div class="row">{{ questCopy.guards }} <strong>{{ t.style[field.guardStyle] }}</strong></div>
              <div class="guards">
                <div v-for="guard in field.guards" :key="guard.unitId" class="guard-card">
                  <CombatUnitPortrait :unit="guard.unitId" />
                  <span class="guard-name">{{ unitName(guard.unitId) }}</span><b>× {{ guard.count }}</b>
                </div>
              </div>
            </div>
            <p v-else class="row">{{ t.hidden }}</p>
            <div class="row loot">
              {{ field.kind === 'gold' ? questCopy.gold : t.loot }}
              <strong v-if="field.gold"><HudIcon name="gold" asset-id="ui.resource.gold" />{{ field.gold }}</strong>
              <template v-for="key in resourceKinds" :key="key">
                <span v-if="field.resources[key]"><HudIcon :name="key" :asset-id="'ui.resource.' + key" />{{ zhTW.resources[key] }} × {{ field.resources[key] }}</span>
              </template>
            </div>
          </template>
          <div v-if="field.boost" class="box boosts" :class="{ inactive: mine && !active }">
            {{ mine ? active ? t.active : t.inactive : t.preview }}
            <div class="row">
              <span v-for="[key,percent] in [[field.boost.primaryResource,field.boost.primaryPercent],
                [field.boost.secondaryResource,field.boost.secondaryPercent]] as const" :key="key">
                <HudIcon :name="key" :asset-id="'ui.resource.' + key" />{{ zhTW.resources[key] }} <b>+{{ percent }}%</b>
              </span>
            </div>
          </div>
          <p v-if="field.battleId" class="warning">{{ t.errors.RETREAT_FORBIDDEN_IN_COMBAT }}</p>
        </template>
        <TeamSelectionList v-else-if="mode !== 'change'" v-model="teamId" :disabled="locked" :teams="teams"
          :heroes="command.heroes" :cities="cities" :stationed="mode === 'withdraw'" />
        <template v-if="mode === 'change' || mode === 'dispatch' && mission === 'occupy'">
          <div class="box">
            <div class="row">{{ t.beneficiary }} <strong>{{ t.sources }}</strong></div>
            <div class="choices">
              <button v-for="c in field.cities" :key="c.cityId" class="row" :aria-pressed="cityId === c.cityId"
                :disabled="locked || !c.onMap || mode === 'change' && active && field.beneficiaryCityId === c.cityId"
                @click="cityId = c.cityId; replaceId = ''">
                {{ cityName(c.cityId) }} <strong>{{ c.used }} / {{ c.cap }}</strong>
              </button>
            </div>
          </div>
          <template v-if="full && beneficiary">
            <p class="warning">{{ mode === 'change' ? t.full : t.fullDispatch }}</p>
            <div v-if="mode === 'change'" class="choices">
              <button v-for="s in beneficiary.sources" :key="s.targetId" class="row replacement" :disabled="locked || !remaining(s.expiresAt)"
                :aria-pressed="replaceId === s.targetId" @click="replaceId = s.targetId">
                {{ map.fields[s.primaryResource] }} +{{ s.primaryPercent }}% · {{ zhTW.resources[s.secondaryResource] }} +{{ s.secondaryPercent }}%
                <strong>{{ map.remaining }} {{ duration(remaining(s.expiresAt)) }}</strong>
              </button>
            </div>
          </template>
          <p v-if="mode === 'change' && beneficiary" class="row">{{ active ? t.priorActive : t.priorInactive }} {{ source ? t.displaced : '' }}</p>
        </template>
        <template v-if="mode === 'withdraw'">
          <p class="warning">{{ last ? active ? t.lastActive : t.lastInactive : t.remains }}</p>
          <div v-if="beneficiary" class="row">{{ cityName(beneficiary.cityId) }} · {{ t.sources }} <strong>{{ beneficiary.used }} / {{ beneficiary.cap }}
            <template v-if="last && active"> → {{ beneficiary.used - 1 }} / {{ beneficiary.cap }}</template></strong></div>
        </template>
        <div v-if="mode === 'dispatch' && mission === 'garrison'" class="row">{{ t.beneficiary }}<strong>{{ cityName(field.beneficiaryCityId) }}</strong></div>
        <div class="row">{{ map.remaining }}<strong>{{ duration(seconds) }}</strong></div>
        <KsActionFeedback v-if="retry" state="retryable" persistent :message="t.retry" @retry="validTarget() && resend()" />
        <p v-else-if="error" role="alert">{{ error }}</p>
      </template>
    </div>
    <template #actions>
      <KsButton v-if="expired" @click="emit('invalid'); emit('close')">{{ map.back }}</KsButton>
      <template v-else-if="field && mode === 'detail'">
        <KsButton v-if="mine" :disabled="locked || !!field.battleId" @click="choose('withdraw')">{{ t.withdraw }}</KsButton>
        <KsButton v-if="mine" :disabled="locked || !!field.battleId" @click="choose('change')">{{ t.change }}</KsButton>
        <KsButton v-for="kind in field.missions" :key="kind" :disabled="locked" :data-mission="kind"
          :variant="kind === 'attack' && field.boost ? 'secondary' : 'primary'" @click="choose('dispatch', kind)">{{ t[kind] }}</KsButton>
      </template>
      <template v-else-if="field">
        <KsButton :disabled="locked" @click="choose('detail')">{{ t.cancel }}</KsButton>
        <KsButton class="confirm-order" :disabled="blocked" :loading="busy" :variant="mode === 'withdraw' ? 'danger' : 'primary'" @click="submit">
          {{ mode === 'withdraw' ? t.confirmWithdraw : mode === 'change' ? full ? t.replace : t.change : t.confirm }}
        </KsButton>
      </template>
    </template>
  </KsModal>
</template>

<style scoped>
.field-detail, .box, .choices { display: grid; gap: 9px }
.field-detail { padding: 0 4px; font-size: var(--ks-font-sm); color: var(--ks-text-secondary) }
.row, .box, .warning {
  padding: 11px 14px; border: var(--ks-hud-separator); border-radius: var(--ks-radius-sm); background: var(--ks-bg-recessed);
}
.row, span, strong { display: flex; align-items: center; gap: 10px; flex-wrap: wrap }
.box > .row { background: none; border: 0; padding: 0 }
.row strong { margin-left: auto; color: var(--ks-gold-bright) }
.field-head { background: linear-gradient(110deg,var(--ks-gold-glow),var(--ks-bg-recessed) 65%) }
.field-head b { color: var(--ks-text-primary); font-size: var(--ks-font-md) }
small { border: var(--ks-hud-frame); color: var(--ks-gold-bright); padding: 2px 8px }
.hud-icon { font-size: 24px }
.field-head .hud-icon { font-size: 38px }
.guards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px }
.guard-card {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px;
  background: var(--ks-bg-card); padding: 7px; color: var(--ks-text-primary);
}
.guard-card .portrait { width: 40.8px; height: 40.8px }
.guard-name { display: block; overflow-wrap: anywhere }
.guard-card b { white-space: nowrap }
.boosts span { flex: 1; min-width: 180px; background: var(--ks-bg-card); padding: 7px; color: var(--ks-text-primary) }
.boosts b { margin-left: auto }
.boosts { background: var(--ks-success-bg) }
.boosts b { color: var(--ks-success-text); font-size: var(--ks-font-md) }
.loot, .warning, .inactive { background: var(--ks-full-bg); color: var(--ks-gold-bright) }
.inactive b { color: var(--ks-text-secondary) }
.choices { overflow-y: auto; max-height: 145px }
button { color: var(--ks-text-primary) }
[aria-pressed=true] { border: var(--ks-hud-rim); background: var(--ks-gold-glow) }
button:disabled { color: var(--ks-text-muted) }
[role=alert] { color: var(--ks-danger-text) }
</style>
