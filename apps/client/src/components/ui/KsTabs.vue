<script setup lang="ts">
import { computed, useId, useTemplateRef } from 'vue'
import { formatCompactNumber } from '../../display-format'
import { zhTW as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'
import type { UiState } from './ui-state'

const props = withDefaults(defineProps<{
  label: string
  items: readonly { id: string, label: string, badge?: number, dot?:boolean }[]
  state?: UiState
}>(), { state: 'default' })
const model = defineModel<string>({ required: true })
const prefix = useId()
const list = useTemplateRef<HTMLElement>('list')
const selected = computed(() => props.items.find(item => item.id === model.value) ?? props.items[0])
const locked = computed(() => props.state === 'disabled' || props.state === 'submitting')

function navigate(event: KeyboardEvent, index: number) {
  if (locked.value) return
  const count = props.items.length
  const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 }[event.key]
  if (next === undefined) return
  const item = props.items[next]
  if (!item) return
  event.preventDefault()
  model.value = item.id
  list.value?.querySelectorAll('button')[next]?.focus()
}
</script>

<template>
  <div :data-state="state">
    <div ref="list" class="ks-tabs" role="tablist" :aria-label="label" :aria-busy="state === 'submitting' || undefined">
      <button
        v-for="(item, index) in items"
        :id="prefix + '-tab-' + index"
        :key="item.id"
        type="button"
        role="tab"
        :aria-selected="selected?.id === item.id"
        :data-state="selected?.id === item.id ? (state === 'default' ? 'selected' : state) : (locked ? state : 'default')"
        :aria-controls="prefix + '-panel-' + index"
        :tabindex="selected?.id === item.id ? 0 : -1"
        :disabled="locked"
        @click="!locked && (model = item.id)"
        @keydown="navigate($event, index)"
      >
        <HudIcon v-if="state === 'disabled' && selected?.id === item.id" name="lock" tone="mist" />
        <template v-if="state === 'submitting' && selected?.id === item.id">
          <span class="ks-spinner" aria-hidden="true" />
          <span class="ks-visually-hidden">{{ t.ui.states.submitting }}</span>
        </template>
        <slot name="icon" :id="item.id" />{{ item.label }}
        <i v-if="item.dot" class="tab-dot" />
        <span v-if="item.badge !== undefined && item.badge > 0" class="ks-tabs__badge ks-numeric">{{ formatCompactNumber(item.badge) }}</span>
      </button>
    </div>
    <section
      v-for="(item, index) in items"
      :id="prefix + '-panel-' + index"
      :key="item.id"
      role="tabpanel"
      :aria-labelledby="prefix + '-tab-' + index"
      :hidden="selected?.id !== item.id"
      tabindex="0"
      class="ks-tabs__panel"
    >
      <slot v-if="selected?.id === item.id" :id="item.id" />
    </section>
  </div>
</template>

<style scoped>
.ks-tabs {
  display: flex;
  overflow-x: auto;
  gap: var(--ks-space-2);
  border-bottom: 1px solid var(--ks-border);
}
button {
  display: flex;
  align-items: center;
  gap: var(--ks-space-2);
  padding: var(--ks-space-2) var(--ks-space-3);
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--ks-text-secondary);
  white-space: nowrap;
  cursor: pointer;
}
button:focus-visible { outline-offset: -3px }
button[aria-selected="true"] {
  background: var(--ks-gold-glow);
  color: var(--ks-gold-bright);
  border-bottom-color: var(--ks-gold-bright);
}
button[data-state="disabled"] { opacity: .4; filter: saturate(0); cursor: not-allowed }
button[data-state="submitting"] { cursor: progress }
button[data-state="success"] { background: var(--ks-success-bg); border-bottom-color: var(--ks-gold-primary) }
button[data-state="retryable"] { background: var(--ks-danger-bg); border-bottom-color: var(--ks-danger-border); color: var(--ks-danger-text) }
.tab-dot { width:7px; height:7px; background:var(--ks-gold-bright); border-radius:50%; box-shadow:var(--ks-hud-highlight) }
.ks-tabs__badge {
  padding-inline: var(--ks-space-2);
  border-radius: 1em;
  background: var(--ks-tab-badge);
  color: var(--ks-text-primary);
  font-size: var(--ks-font-xs);
}
.ks-tabs__panel { padding-block-start: var(--ks-space-3) }
@media (pointer: coarse) { button { min-block-size: 44px } }
</style>
