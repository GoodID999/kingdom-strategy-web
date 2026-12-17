<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, watchEffect } from 'vue'
import type { QuestState } from '@kingdom/shared'
import gold from '../../../../../docs/ui-references/modals/reward-gold.svg'
import renown from '../../../../../docs/ui-references/modals/reward-prestige.svg'
import fieldRefresh from '../../../../../docs/ui-references/modals/reward-refresh.svg'
import { hudCopy, questCopy as t } from '../../i18n/zh-TW'
import KsActionFeedback from '../ui/KsActionFeedback.vue'
import KsModal from '../ui/KsModal.vue'
import KsButton from '../ui/KsButton.vue'

const props = defineProps<{
  quests: QuestState[], busy: boolean, locked: boolean, retry: boolean, error: string, countdown?: string
}>()
defineEmits<{ close: [], activate: [], resend: [] }>()
const icons = { gold, renown, fieldRefresh }
const current = computed(() => props.quests.find(q => q.status === 'claimable' || q.status === 'active') ?? props.quests.at(-1)!)
const focus = ref(current.value.id)
const selected = computed(() => props.quests.find(q => q.id === focus.value) ?? current.value)
const count = computed(() => props.quests.filter(q => q.status === 'claimed').length)
const done = computed(() => selected.value.status === 'claimed' || selected.value.status === 'claimable')
const tooltip = ref<keyof typeof icons>()
const rewards = computed(() => (Object.keys(icons) as (keyof typeof icons)[]).filter(k => selected.value.reward[k]))
watch(() => current.value.id, id => { focus.value = id })
const nav = useTemplateRef<HTMLElement>('list')
watchEffect(() => {
  const selected = nav.value?.querySelector?.('[data-quest="' + focus.value + '"]')
  selected?.scrollIntoView?.({ block: 'nearest' })
}, { flush: 'post' })
watch(focus, () => { tooltip.value = undefined })
</script>

<template>
  <KsModal :model-value="true" size="command" :title="hudCopy.destinations.quests" @update:model-value="$emit('close')">
    <div class="quest-head">{{ t.main }} <span class="ks-numeric">{{ count }}/{{ quests.length }}</span></div>
    <div class="quest-panel" @keydown.esc="tooltip = undefined">
      <nav ref="list" :aria-label="t.main">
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
          <span>{{ done ? '✓' : '◇' }} {{ t.names[selected.objective] }}</span>
          <strong>{{ selected.status === 'active' && countdown ? countdown : done ? '1 / 1' : '0 / 1' }}</strong>
        </div>
        <KsActionFeedback v-if="retry" state="retryable" persistent :message="t.retry" @retry="$emit('resend')" />
        <p v-else-if="error" role="alert">{{ error }}</p>
        <div class="rewards">
          <h3>{{ t.rewards }}</h3>
          <div class="line">
            <button v-for="key in rewards" :key="key" class="reward-item" :aria-expanded="tooltip === key"
              :aria-label="t.tips[key]" @click="tooltip = tooltip === key ? undefined : key">
              <img :src="icons[key]" alt=""><strong class="ks-numeric">{{ selected.reward[key] }}</strong>
              <span v-if="tooltip === key" role="tooltip">{{ t.tips[key] }}</span>
            </button>
            <KsButton v-if="selected.status === 'active' || selected.status === 'claimable'" class="quest-action"
              variant="primary" :disabled="locked" :loading="busy" @click="$emit('activate')">
              {{ done ? t.claim : t.go }}
            </KsButton>
            <span v-else class="receipt">{{ t.status[selected.status] }}</span>
          </div>
        </div>
      </section>
    </div>
  </KsModal>
</template>

<style scoped>
.quest-head { padding: 0 20px 10px; border-bottom: var(--ks-hud-frame); color: var(--ks-gold-bright); margin-bottom: 12px }
.quest-panel { display: grid; grid-template-columns: 276px 1fr; gap: 14px; color: var(--ks-text-secondary) }
nav, section, .rewards, .progress, nav button, .reward-item, .tag {
  background: var(--ks-bg-recessed); border: 1px solid var(--ks-border); border-radius: var(--ks-radius-sm);
}
nav { height: 380px; overflow-y: auto; padding: 9px; scrollbar-color: var(--ks-gold-muted) var(--ks-bg-recessed) }
nav button { display: grid; width: 100%; padding: 10px 16px; gap: 4px; margin-bottom: 7px; text-align: left; color: inherit; background: var(--ks-bg-card); cursor: pointer }
nav button[aria-pressed=true] { background: var(--ks-gold-glow); border-color: var(--ks-gold-primary); color: var(--ks-gold-bright) }
nav .ready small, .done { color: var(--ks-success-text); background: var(--ks-success-bg) }
nav .ready small { background: none }
section { padding: 22px; display: flex; flex-direction: column; gap: 18px; font-size: var(--ks-font-sm) }
.line { display: flex; align-items: center; gap: 10px }
.line > :last-child:not(button.reward-item) { margin-left: auto }
h2, h3, .receipt { color: var(--ks-gold-bright) }
h2 { font-size: calc(var(--ks-font-lg) + 4px) }
.tag { padding: 5px 13px }
.progress { margin-top: 10px; padding: 14px }
.rewards { margin-top: auto; padding: 13px; background: var(--ks-bg-card) }
h3 { padding-bottom: 8px; border-bottom: var(--ks-hud-frame); margin-bottom: 10px; font-size: var(--ks-font-sm) }
.reward-item { display: flex; position: relative; align-items: center; gap: 12px; height: 45px; min-width: 112px; padding: 6px 12px; color: var(--ks-gold-bright); cursor: pointer; font-size: var(--ks-font-lg) }
.reward-item img { width: 32px; height: 32px }
[role=tooltip] { position: absolute; bottom: calc(100% + 8px); left: 0; z-index: var(--ks-z-tooltip); padding: 12px; border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm); background: var(--ks-bg-floating); width: 224px; text-align: left; font-size: var(--ks-font-sm) }
[role=alert] { color: var(--ks-danger-text) }
.quest-action { min-width: 138px }
</style>
