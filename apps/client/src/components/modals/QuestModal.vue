<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, watchEffect } from 'vue'
import type { ExtraQuest, QuestState } from '@kingdom/shared'
import QuestRewards from './QuestRewards.vue'
import KsTabs from '../ui/KsTabs.vue'
import DailyCountdown from './DailyCountdown.vue'
import { zhTW, hudCopy, questCopy as t } from '../../i18n/zh-TW'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import KsModal from '../ui/KsModal.vue'
import KsButton from '../ui/KsButton.vue'

const props = defineProps<{
  extra?: ExtraQuest[], serverTimeMs?: number, resetAtMs?: number
  quests: QuestState[], busy: boolean, locked: boolean, retry: boolean, error: string, countdown?: string
}>()
const tab = ref('main')
const rows = computed(() => props.extra?.filter(r => r.track === tab.value) ?? [])
const choice = ref('')
const active = computed(() => rows.value.find(r => r.id === choice.value) ?? rows.value.find(r => r.status === 'claimable') ?? rows.value[0])
const title = (id: string) => t.extra[id as keyof typeof t.extra]
defineEmits<{ claim: [quest: ExtraQuest], close: [], activate: [], resend: [] }>()
const current = computed(() => props.quests.find(q => q.status === 'claimable' || q.status === 'active') ?? props.quests.at(-1)!)
const focus = ref(current.value.id)
const selected = computed(() => props.quests.find(q => q.id === focus.value) ?? current.value)
const count = computed(() => props.quests.filter(q => q.status === 'claimed').length)
const done = computed(() => selected.value.status === 'claimed' || selected.value.status === 'claimable')
watch(() => current.value.id, id => { focus.value = id })
const nav = useTemplateRef<HTMLElement>('list')
watchEffect(() => {
  const selected = nav.value?.querySelector?.('[data-quest="' + focus.value + '"]')
  selected?.scrollIntoView?.({ block: 'nearest' })
}, { flush: 'post' })
</script>

<template>
  <KsModal :model-value="true" size="quest" :title="hudCopy.destinations.quests" @update:model-value="$emit('close')">
    <KsTabs v-model="tab" :items="t.tabs" :label="hudCopy.destinations.quests" :state="locked ? 'disabled' : 'default'">
    <template v-if="tab === 'main'">
    <div class="quest-panel">
      <nav ref="list" :aria-label="t.main">
        <div class="quest-head">{{ t.main }} <span class="ks-numeric">{{ count }}/{{ quests.length }}</span></div>
        <button v-for="q in quests" :key="q.id" :data-quest="q.id" :aria-pressed="q.id === selected.id"
          :class="{ ready: q.status === 'claimable' }" @click="focus = q.id">
          <strong>{{ t.names[q.objective] }}</strong>
          <small>{{ t.status[q.status] }}</small>
        </button>
      </nav>
      <section>
        <div class="line"><h2>{{ t.names[selected.objective] }}</h2>
          <span class="tag" :class="{ done }">{{ busy && selected.id === current.id ? t.checking : t.status[selected.status] }}</span>
        </div>
        <p>{{ t.instructions[selected.objective] }}</p>
        <div class="progress line ks-numeric" :class="{ done }">
          <span>{{ done ? '✓' : '◇' }} {{ t.progress }}</span>
          <strong>{{ selected.status === 'active' && countdown ? countdown : done ? '1 / 1' : '0 / 1' }}</strong>
        </div>
        <KsActionFeedback v-if="retry" state="retryable" persistent :message="t.retry" @retry="$emit('resend')" />
        <p v-else-if="error" role="alert">{{ error }}</p>
        <QuestRewards :key="selected.id" :reward="selected.reward">
            <KsButton v-if="selected.status === 'active' || selected.status === 'claimable'" class="quest-action"
              variant="primary" :disabled="locked" :loading="busy" @click="$emit('activate')">
              {{ done ? t.claim : t.go }}
            </KsButton>
            <span v-else class="receipt">{{ t.status[selected.status] }}</span>
        </QuestRewards>
      </section>
    </div>
    </template>
    <template v-else-if="active">
      <div class="quest-panel">
        <nav :aria-label="hudCopy.destinations.quests">
          <div class="quest-head">{{ tab === 'side' ? t.side : t.daily }}
            <DailyCountdown v-if="tab === 'daily' && resetAtMs && serverTimeMs !== undefined"
              :reset-at-ms="resetAtMs" :server-time-ms="serverTimeMs" />
          </div>
          <button v-for="row in rows" :key="row.id" :data-quest="row.id" :data-quality="row.quality" :class="{ ready: row.status === 'claimable' }"
            :aria-pressed="active.id === row.id" @click="choice = row.id">
            <strong>{{ title(row.id) }}<span v-if="row.quality">{{ zhTW.ui.rarity[row.quality] }}</span></strong>
            <small class="ks-numeric">{{ t.status[row.status] }} · {{ row.progress }} / {{ row.target }}</small>
          </button>
        </nav>
        <section class="extra-detail">
          <div class="line"><h2>{{ title(active.id) }}</h2><span class="tag" :class="{ done: active.status === 'claimable' }">{{ t.status[active.status] }}</span></div>
          <p>{{ active.status === 'locked' ? t.unlock : t.goals[active.id as keyof typeof t.goals] }}</p>
          <div class="progress line ks-numeric" :class="{ done: active.progress >= active.target }">
            {{ t.progress }} <strong>{{ active.progress }} / {{ active.target }}</strong>
          </div>
          <KsActionFeedback v-if="retry" state="retryable" persistent :message="t.retry" @retry="$emit('resend')" />
          <p v-else-if="error" role="alert">{{ error }}</p>
          <QuestRewards :key="active.id" :reward="active.reward">
              <KsButton class="quest-action" variant="primary" :disabled="locked || active.status !== 'claimable'"
                :loading="busy" @click="$emit('claim',active)">{{ active.status === 'claimed' ? t.status.claimed : t.claim }}</KsButton>
          </QuestRewards>
        </section>
      </div>
    </template>
    </KsTabs>
  </KsModal>
</template>

<style scoped>
.extra-detail { gap: 12px; padding: 16px }
.extra-detail .progress { margin: 0; padding: 10px }
.quest-head { display: flex; align-items: center; justify-content: space-between; position: sticky; top: 0; z-index: 1; background: var(--ks-bg-recessed); padding: 10px 6px; border-bottom: var(--ks-hud-frame); color: var(--ks-gold-bright); margin-bottom: 6px }
.quest-panel { display: grid; grid-template-columns: 266px minmax(0,1fr); gap: 14px; color: var(--ks-text-secondary); font-size: var(--ks-font-sm) }
nav, section, .progress, nav button, .tag {
  background: var(--ks-bg-recessed); border: 1px solid var(--ks-border); border-radius: var(--ks-radius-sm);
}
nav { height: 342px; overflow-y: auto; padding: 0 8px; scroll-padding-top: 50px; scrollbar-width: thin; scrollbar-color: var(--ks-gold-muted) var(--ks-bg-recessed) }
nav button { display: grid; width: 100%; padding: 5px 12px; gap: 2px; margin-bottom: 5px; min-height: 52px; font-size: var(--ks-font-sm); text-align: left; color: inherit; background: var(--ks-bg-card); cursor: pointer }
nav button[aria-pressed=true] { background: var(--ks-gold-glow); border-color: var(--ks-gold-primary); color: var(--ks-gold-bright) }
nav button[data-quality=common] { --quality: var(--ks-rarity-common) }
nav button[data-quality=uncommon] { --quality: var(--ks-rarity-uncommon) }
nav button[data-quality] { border-left: 4px solid var(--quality) }
nav strong { display: flex; align-items: center; justify-content: space-between }
nav strong span { font-size: var(--ks-font-xs); padding: 0 6px; border-radius: var(--ks-radius-sm); border: 1px solid var(--quality); color: color-mix(in srgb,var(--quality) 55%,var(--ks-text-primary)); background: color-mix(in srgb,var(--quality) 14%,transparent) }
nav button:not([data-quality])[aria-pressed=true] { box-shadow: inset 3px 0 var(--ks-gold-primary) }
nav .ready small, .done { color: var(--ks-success-text); background: var(--ks-success-bg) }
nav .ready small { background: none }
section { padding: 16px; display: flex; flex-direction: column; gap: 18px; font-size: var(--ks-font-sm) }
.line { display: flex; align-items: center; gap: 10px }
.line > :last-child { margin-left: auto }
h2, .receipt { color: var(--ks-gold-bright) }
.receipt { margin-left: auto }
h2 { font-size: calc(var(--ks-font-lg) + 4px) }
.tag { padding: 5px 13px }
.progress { margin-top: 10px; padding: 14px }
[role=alert] { color: var(--ks-danger-text) }
.quest-action { min-width: 118px; margin-left: auto }
.quest-action:not(:disabled) { background: var(--ks-success-bg); border-color: var(--ks-rarity-uncommon); color: var(--ks-success-text) }
.tag.done { border-color: var(--ks-rarity-uncommon) }
</style>
