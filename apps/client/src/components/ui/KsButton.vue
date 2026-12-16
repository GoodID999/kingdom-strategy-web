<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { zhTW as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'
import type { UiState } from './ui-state'

const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  loading?: boolean
  state?: UiState
  disabledReason?: string
  type?: 'button' | 'submit' | 'reset'
}>(), { variant: 'secondary', size: 'md', type: 'button' })
const emit = defineEmits<{ click: [event: MouseEvent] }>()
const state = computed(() => props.loading ? 'submitting' : props.disabled ? 'disabled' : props.state ?? 'default')
const busy = computed(() => state.value === 'submitting')
const blocked = computed(() => busy.value || state.value === 'disabled')
let activating = false

function activate(event: MouseEvent) {
  if (blocked.value || activating) {
    event.preventDefault()
    return
  }
  activating = true
  try {
    emit('click', event)
  } finally {
    void nextTick(() => { activating = false })
  }
}
</script>

<template>
  <button
    class="ks-button"
    :type="type"
    :data-variant="variant"
    :data-size="size"
    :data-state="state"
    :disabled="blocked"
    :aria-busy="busy || undefined"
    @click="activate"
  >
    <span v-if="busy" class="ks-spinner" aria-hidden="true" />
    <span v-if="busy" class="ks-visually-hidden">{{ t.ui.states.submitting }}</span>
    <HudIcon v-if="state === 'disabled'" name="lock" tone="mist" />
    <slot />
    <small v-if="state === 'disabled' && disabledReason" class="ks-button__reason">{{ disabledReason }}</small>
  </button>
</template>

<style scoped>
.ks-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--ks-space-2);
  min-inline-size: 0;
  max-inline-size: 100%;
  min-block-size: 40px;
  padding: var(--ks-space-2) var(--ks-space-4);
  border: 1px solid var(--ks-border);
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-card);
  font-size: var(--ks-font-sm);
  font-weight: 700;
  text-align: center;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: filter var(--ks-transition-fast);
}
.ks-button[data-size="sm"] { min-block-size: 32px; padding: var(--ks-space-1) var(--ks-space-3) }
.ks-button[data-size="lg"] { min-block-size: 48px; padding-inline: var(--ks-space-5) }
.ks-button[data-variant="primary"] {
  background: var(--ks-primary-bg);
  border-color: var(--ks-primary-border);
  color: var(--ks-text-primary);
}
.ks-button[data-variant="danger"] {
  background: var(--ks-danger-bg);
  border-color: var(--ks-danger-border);
  color: var(--ks-danger-text);
}
.ks-button[data-variant="ghost"] { background: transparent; border-color: transparent }
.ks-button:hover:not(:disabled), .ks-button:focus-visible { border-color: var(--ks-gold-bright) }
.ks-button[data-state="selected"] { box-shadow: inset 0 0 0 1px var(--ks-gold-bright) }
.ks-button[data-state="disabled"] { opacity: .4; filter: saturate(0); cursor: not-allowed }
.ks-button[data-state="success"] { background: var(--ks-success-bg); border-color: var(--ks-gold-primary); color: var(--ks-text-primary) }
.ks-button[data-state="retryable"] { background: var(--ks-danger-bg); border-color: var(--ks-danger-border); color: var(--ks-danger-text) }
.ks-button[aria-busy="true"] { cursor: progress }
.ks-button__reason { color: var(--ks-text-primary); font-size: var(--ks-font-xs) }
@media (pointer: coarse) {
  .ks-button, .ks-button[data-size="sm"] { min-block-size: 44px; min-inline-size: 44px }
}
</style>
