<script setup lang="ts">
import { nextTick } from 'vue'

const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  loading?: boolean
  type?: 'button' | 'submit' | 'reset'
}>(), { variant: 'secondary', size: 'md', type: 'button' })
const emit = defineEmits<{ click: [event: MouseEvent] }>()
let activating = false

function activate(event: MouseEvent) {
  if (props.disabled || props.loading || activating) {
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
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
    @click="activate"
  >
    <span v-if="loading" class="ks-button__spinner" aria-hidden="true" />
    <slot />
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
  color: var(--ks-text-on-gold);
}
.ks-button[data-variant="danger"] {
  background: var(--ks-danger-bg);
  border-color: var(--ks-danger-border);
  color: var(--ks-danger-text);
}
.ks-button[data-variant="ghost"] { background: transparent; border-color: transparent }
.ks-button:hover:not(:disabled) { filter: brightness(1.18) }
.ks-button:disabled { opacity: .62; cursor: not-allowed }
.ks-button[aria-busy="true"] { cursor: progress }
.ks-button__spinner {
  flex: none;
  inline-size: 1em;
  block-size: 1em;
  border: 2px solid currentColor;
  border-inline-end-color: transparent;
  border-radius: 50%;
  animation: ks-spin .8s linear infinite;
}
@keyframes ks-spin { to { transform: rotate(1turn) } }
@media (prefers-reduced-motion: reduce) { .ks-button__spinner { animation: none } }
@media (pointer: coarse) {
  .ks-button, .ks-button[data-size="sm"] { min-block-size: 44px; min-inline-size: 44px }
}
</style>
