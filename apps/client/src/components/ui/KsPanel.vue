<script setup lang="ts">
import HudIcon from '../hud/HudIcon.vue'
import { zhTW as t } from '../../i18n/zh-TW'
import type { UiState } from './ui-state'

withDefaults(defineProps<{ title?: string, variant?: 'standard' | 'accent', state?: UiState, disabledReason?: string }>(), {
  state: 'default',
})
</script>

<template>
  <section class="ks-panel ks-flow" :class="{ 'ks-framed': variant === 'accent' }" :data-variant="variant"
    :data-state="state" :aria-busy="state === 'submitting' || undefined">
    <span v-if="variant === 'accent'" class="ks-framed__corners" aria-hidden="true"><i v-for="corner in 4" :key="corner" /></span>
    <header v-if="title || $slots.title || $slots.actions" class="ks-panel__header">
      <h2 v-if="title || $slots.title"><slot name="title">{{ title }}</slot></h2>
      <slot name="actions" />
    </header>
    <div v-if="state === 'disabled'" class="ks-panel__reason">
      <HudIcon name="lock" tone="mist" />{{ disabledReason ?? t.ui.states.disabled }}
    </div>
    <slot />
  </section>
</template>

<style scoped>
.ks-panel {
  min-inline-size: 0;
  padding: var(--ks-space-5);
  border: 1px solid var(--ks-border);
  border-radius: var(--ks-radius-md);
  background: var(--ks-bg-panel);
  box-shadow: var(--ks-shadow);
}
.ks-panel[data-variant="accent"] {
  border-color: var(--ks-gold-primary);
  box-shadow: var(--ks-hud-shadow);
}
.ks-panel[data-state="selected"] { border-color: var(--ks-gold-bright) }
.ks-panel[data-state="submitting"]:not(.ks-framed) { position: relative }
.ks-panel[data-state="disabled"] { opacity: .4; filter: saturate(0) }
.ks-panel[data-state="success"] { background: var(--ks-success-bg); border-color: var(--ks-gold-primary) }
.ks-panel[data-state="retryable"] { background: var(--ks-danger-bg); border-color: var(--ks-danger-border) }
.ks-panel__reason { display: flex; align-items: center; gap: var(--ks-space-1) }
.ks-panel__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--ks-space-2);
  margin-block-end: var(--ks-space-4);
}
h2 { font-size: var(--ks-font-lg); overflow-wrap: anywhere }
</style>
