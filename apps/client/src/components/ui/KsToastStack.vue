<script setup lang="ts">
import { zhTW as t } from '../../i18n/zh-TW'
import HudIcon from '../hud/HudIcon.vue'
import KsButton from './KsButton.vue'

defineProps<{ items: readonly { id: string | number, message: string, tone?: 'success' | 'warning' | 'danger' | 'info' }[] }>()
defineEmits<{ dismiss: [id: string | number] }>()
</script>

<template>
  <Teleport to="body">
    <div class="ks-toasts" role="status" aria-live="polite" :aria-label="t.ui.notifications">
      <div v-for="item in items" :key="item.id" class="ks-toast" :data-tone="item.tone" :data-state="item.tone === 'success' ? 'success' : undefined">
        <p>{{ item.message }}</p>
        <KsButton variant="ghost" size="sm" :aria-label="t.ui.dismiss" @click="$emit('dismiss', item.id)">
          <HudIcon name="close" tone="mist" />
        </KsButton>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ks-toasts {
  position: fixed;
  z-index: var(--ks-z-toast);
  inset-inline-end: var(--ks-safe-inline);
  inset-block-end: var(--ks-safe-block);
  display: grid;
  gap: var(--ks-space-2);
  inline-size: min(360px, calc(100% - 2 * var(--ks-safe-inline)));
  max-block-size: 50dvh;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.ks-toast {
  --ks-toast-color: var(--ks-info-text);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ks-space-2);
  padding: var(--ks-space-2) var(--ks-space-3);
  border: 1px solid var(--ks-border);
  border-inline-start: 3px solid var(--ks-toast-color);
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-floating);
  box-shadow: var(--ks-shadow);
  font-size: var(--ks-font-sm);
}
p { overflow-wrap: anywhere }
.ks-toasts:has([data-tone="success"]) { inset: 12px auto auto 50%; transform: translateX(-50%); inline-size: 304px }
.ks-toast[data-tone="success"] {
  --ks-toast-color: var(--ks-success-text);
  background: var(--ks-success-bg);
  border: var(--ks-hud-frame);
  animation: success-toast 3s both;
}
.ks-toast[data-tone="success"] p::before { content: "✓"; margin-inline-end: var(--ks-space-3); color: var(--ks-success-text) }
@keyframes success-toast { 0%, 100% { opacity: 0 } 8%, 90% { opacity: 1 } }
.ks-toast[data-tone="warning"] { --ks-toast-color: var(--ks-warning-text) }
.ks-toast[data-tone="danger"] { --ks-toast-color: var(--ks-danger-text) }
</style>

<style>
/* Both the dialog and the notification region are teleported to the body. */
@media (min-width: 1320px) {
  body:has(.ks-modal-scrim, .tutorial) .ks-toasts[role="status"] {
    inset: 50% 12px auto auto;
    transform: translateY(-50%);
    inline-size: min(304px, calc((100vw - 976px) / 2 - 24px));
  }
}
</style>
