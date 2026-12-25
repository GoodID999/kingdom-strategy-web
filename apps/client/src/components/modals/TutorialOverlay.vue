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
  <KsPanel class="tutorial" variant="accent" :title="t.title" aria-live="polite">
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
  position: absolute; z-index: var(--ks-z-drawer); top: 112px; left: 50%; transform: translateX(-50%);
  width: 390px; padding: var(--ks-space-4); color: var(--ks-gold-bright); box-shadow: var(--ks-shadow);
}
.tutorial p { margin-block: var(--ks-space-3); line-height: 1.65; color: var(--ks-text-primary); font-size: var(--ks-font-sm) }
footer { display: flex; justify-content: space-between }
</style>
