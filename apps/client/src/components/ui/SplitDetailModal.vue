<script setup lang="ts">
defineProps<{ layout:'salary'|'skills' }>()
</script>

<template>
  <div class="split-detail" :data-layout="layout">
    <slot /><slot name="detail" />
  </div>
</template>
<style scoped>
.split-detail { display:grid; gap:16px; grid-template-columns:minmax(0,46fr) minmax(0,54fr); flex:1; min-height:0 }
.split-detail[data-layout=skills] { grid-template-columns:minmax(0,66fr) minmax(0,34fr) }
</style>
