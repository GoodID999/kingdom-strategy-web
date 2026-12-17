<script setup lang="ts">
import KsButton from '../ui/KsButton.vue'
import { militaryCopy as t } from '../../i18n/zh-TW'

const props = defineProps<{ allowZero?: boolean, label: string, max: number, disabled?: boolean }>()
const quantity = defineModel<number>({ required: true })
function change(event: Event) {
  const input = event.target
  if (!(input instanceof globalThis.HTMLInputElement)) return
  const value = input.valueAsNumber
  quantity.value = Number.isSafeInteger(value) && value >= 1 ? Math.min(value, props.max) : 0
  input.value = quantity.value ? String(quantity.value) : ''
}
</script>

<template>
  <div class="quantity ks-numeric">
    <KsButton :aria-label="t.decrease" :disabled="disabled || quantity <= (allowZero ? 0 : 1)" @click="quantity--">−</KsButton>
    <input type="number" :min="allowZero ? 0 : 1" step="1" :max="max" :aria-label="label" :disabled="disabled"
      :value="allowZero ? quantity : quantity || ''" @input="change" @blur="quantity ||= allowZero ? 0 : 1">
    <KsButton :aria-label="t.increase" :disabled="disabled || quantity >= max" @click="quantity++">+</KsButton>
  </div>
</template>

<style scoped>
.quantity { display: flex; gap: var(--ks-space-2); justify-content: center }
.quantity .ks-button { min-width: 40px; padding: 0; border-color: var(--ks-gold-muted) }
input {
  width: 82px; min-height: 40px; text-align: center; appearance: textfield;
  border: var(--ks-hud-frame); border-radius: var(--ks-radius-sm);
  background: var(--ks-bg-recessed); color: var(--ks-gold-bright); font-size: var(--ks-font-lg);
}
input::-webkit-inner-spin-button { appearance: none }
</style>
