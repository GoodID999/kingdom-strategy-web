<script setup lang="ts">
import { ref, watch } from 'vue'
import { zhTW as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'
import KsButton from './KsButton.vue'
import type { UiState } from './ui-state'

const props = withDefaults(defineProps<{ state?: UiState, message?: string, persistent?: boolean }>(), { state: 'default' })
const emit = defineEmits<{ retry: [], dismiss: [] }>()
const visible = ref(true)

watch(() => props.state, (state, _, onCleanup) => {
  visible.value = true
  if (state === 'success') {
    const timer = setTimeout(() => { visible.value = false }, 3_000)
    onCleanup(() => clearTimeout(timer))
  }
}, { immediate: true })

function dismiss() {
  visible.value = false
  emit('dismiss')
}
</script>

<template>
  <div v-if="visible" class="ks-action-feedback ks-flow" :data-state="state">
    <p class="ks-action-feedback__message" role="status">
      <HudIcon v-if="state === 'disabled'" name="lock" tone="mist" />
      <span class="ks-numeric">{{ message ?? t.ui.states[state] }}</span>
      <span v-if="state === 'retryable'">{{ t.ui.retryProtection }}</span>
    </p>
    <div v-if="state === 'retryable'" class="ks-action-feedback__controls">
      <KsButton size="sm" @click="emit('retry')">{{ t.ui.safeRetry }}</KsButton>
      <KsButton v-if="!persistent" size="sm" variant="ghost" :aria-label="t.ui.close" @click="dismiss">
        <HudIcon name="close" tone="mist" />
      </KsButton>
    </div>
  </div>
</template>

<style scoped>
.ks-action-feedback {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ks-space-2);
  padding: var(--ks-space-2) var(--ks-space-3);
  border: 1px solid var(--ks-border);
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-card);
  overflow-wrap: anywhere;
}
.ks-action-feedback__message, .ks-action-feedback__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ks-space-2);
}
.ks-action-feedback[data-state="selected"] { border-color: var(--ks-gold-bright) }
.ks-action-feedback[data-state="disabled"] { opacity: .4; filter: saturate(0) }
.ks-action-feedback[data-state="success"] {
  border-color: var(--ks-gold-primary);
  background: var(--ks-success-bg);
  color: var(--ks-success-text);
  animation: ks-feedback-fade 3s forwards;
}
.ks-action-feedback[data-state="retryable"] { border-color: var(--ks-danger-border); background: var(--ks-danger-bg); color: var(--ks-danger-text) }
@keyframes ks-feedback-fade { 0%, 95% { opacity: 1 } 100% { opacity: 0 } }
@media (prefers-reduced-motion: reduce) { .ks-action-feedback[data-state="success"] { animation: none } }
</style>
