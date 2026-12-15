<script setup lang="ts">
defineProps<{ title: string, description?: string }>()
</script>

<template>
  <div class="ks-empty">
    <span class="ks-empty__mark" aria-hidden="true">◇</span>
    <h3>{{ title }}</h3>
    <p v-if="description">{{ description }}</p>
    <slot name="actions" />
  </div>
</template>

<style scoped>
.ks-empty {
  display: grid;
  justify-items: center;
  gap: var(--ks-space-2);
  padding: var(--ks-space-4);
  border: 1px dashed var(--ks-border);
  border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-recessed);
  text-align: center;
  overflow-wrap: anywhere;
}
.ks-empty__mark { color: var(--ks-gold-primary); line-height: 1 }
h3 { font-size: var(--ks-font-sm) }
p { color: var(--ks-text-secondary); font-size: var(--ks-font-xs) }
</style>
