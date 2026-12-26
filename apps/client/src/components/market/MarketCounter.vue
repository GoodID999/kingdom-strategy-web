<script setup lang="ts">
import MarketIcon from './MarketIcon.vue'
import { shopCopy as shop, zhTW } from '../../i18n/zh-TW'
import { formatFullNumber } from '../../display-format'

const props = defineProps<{ label:string,max:number,min?:number,locked:boolean,price?:boolean }>()
const value = defineModel<number>({ required:true })
function change(event:Event) {
  const field = event.target as globalThis.HTMLInputElement
  const parsed = Number(field.value.replaceAll(',',''))
  if (Number.isSafeInteger(parsed) && parsed>=0) value.value = Math.min(parsed,props.max)
  field.value = value.value ? formatFullNumber(value.value) : ''
}
</script>
<template>
  <div class="counter">
    <button :aria-label="shop.minus" :disabled="locked || value<=(min ?? 1)" @click="value--">−</button>
    <label :class="{ price }">
      <input :aria-label="label" :disabled="locked || !max" inputmode="numeric"
        :value="value ? formatFullNumber(value) : ''" @input="change" @focus="($event.target as globalThis.HTMLInputElement).select()"
        @blur="value=Math.min(max,Math.max(value,min ?? 1))">
      <MarketIcon v-if="price" name="gold" />
    </label>
    <button :aria-label="shop.plus" :disabled="locked || value>=max" @click="value++">+</button>
    <span v-if="price">{{ zhTW.resources.gold }}</span>
    <button v-else class="max" :disabled="locked || !max" @click="value=max">{{ shop.max }}</button>
  </div>
</template>
<style scoped>
.counter { display: flex; align-items: center; gap: 6px; font-size: 14px; color: var(--ks-text-secondary) }
.counter button { font-size: 18px; padding: 0; color: var(--ks-text-primary); width: 44px }
label { flex: 1; display: flex; position: relative; min-width: 0 }
input { min-width: 0; width: 100%; height: 44px; background: var(--ks-bg-recessed); border: var(--ks-hud-separator); border-radius: 6px; font-weight: bold; text-align: center; color: var(--ks-text-primary); font-size: 16px }
.price input { padding-right: 30px; color: var(--ks-gold-bright) }
.price .hud-icon { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); font-size: 22px; pointer-events: none }
.counter .max { width: 60px; font-size: 14px; color: var(--ks-gold-bright); border: var(--ks-hud-frame); background: var(--ks-gold-glow) }
</style>
