<script setup lang="ts">
defineProps<{ title?: string, variant?: 'standard' | 'accent' }>()
</script>

<template>
  <section class="ks-panel" :data-variant="variant">
    <header v-if="title || $slots.title || $slots.actions" class="ks-panel__header">
      <h2 v-if="title || $slots.title"><slot name="title">{{ title }}</slot></h2>
      <slot name="actions" />
    </header>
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
  border-color: transparent;
  background: linear-gradient(var(--ks-bg-panel), var(--ks-bg-panel)) padding-box, var(--ks-border-gold) border-box;
}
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
