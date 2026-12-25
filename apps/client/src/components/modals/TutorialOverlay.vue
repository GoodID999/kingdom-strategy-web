<script setup lang="ts">
import { ref } from 'vue'
import { tutorialCopy as t } from '../../i18n/zh-TW'
import KsPanel from '../ui/KsPanel.vue'
import KsButton from '../ui/KsButton.vue'

defineProps<{ steps: (keyof typeof t.steps)[], locked: boolean }>()
defineEmits<{ dismiss: [completed: boolean] }>()
const page = ref(0)
</script>

<template>
  <KsPanel class="tutorial" :data-step="page + 1" variant="accent" :title="t.title" aria-live="polite">
    <template #actions><span class="ks-numeric">{{ page + 1 }} / {{ steps.length }}</span></template>
    <p>{{ t.steps[steps[page]!] }}</p>
    <footer>
      <KsButton size="sm" :disabled="locked" class="dismiss" @click="$emit('dismiss',false)">{{ t.dismiss }}</KsButton>
      <KsButton v-if="page + 1 < steps.length" size="sm" variant="primary" :disabled="locked" @click="page++">{{ t.next }}</KsButton>
      <KsButton v-else size="sm" variant="primary" :disabled="locked" @click="$emit('dismiss',true)">{{ t.complete }}</KsButton>
    </footer>
  </KsPanel>
</template>

<style scoped>
.tutorial {
  position: absolute; z-index: var(--ks-z-drawer); top: 14px; left: 334px;
  width: 600px; padding: 10px 16px; color: var(--ks-gold-bright); box-shadow: var(--ks-shadow);
  display: grid; grid-template-columns: 1fr auto; column-gap: 14px; align-items: center;
}
.tutorial :deep(.ks-framed__corners) { inset: 5px }
.tutorial.multiple { top: auto; bottom: 94px; left: 50%; transform: translateX(-50%) }
.tutorial :deep(.ks-panel__header) { justify-content: flex-start; gap: 12px; margin: 0; border: 0; padding: 0; font-size: var(--ks-font-xs) }
.tutorial :deep(h2) { font-size: var(--ks-font-md) }
.tutorial p { margin: 4px 0 0; line-height: 1.5; color: var(--ks-text-primary); font-size: var(--ks-font-sm) }
.tutorial footer { margin: 0; display: flex; gap: 8px; grid-area: 1/2/3/3 }
</style>
