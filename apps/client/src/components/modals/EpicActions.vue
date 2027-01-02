<script setup lang="ts">
import type { EpicOrder,EpicOverview } from '@kingdom/shared'
import { formatFullNumber as num } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { epicCopy as t, commandCopy } from '../../i18n/zh-TW'
import EpicGift from './EpicGift.vue'

defineProps<{data:EpicOverview,hero:EpicOverview['heroes'][number],full:boolean,blocked:boolean,state:string,
  talkReason:string,persuadeReason:string,order?:EpicOrder,feedback:string}>()
defineEmits<{submit:[action:EpicOrder['action'],itemTypeId?:string],retry:[],shop:[offerId:string]}>()
</script>

<template>
  <aside class="encounter" :data-state="state">
    <div v-if="state==='retryable'" role="alert" class="retry">{{ t.retry }}<button @click="$emit('retry')">{{ t.again }}</button></div>
    <section class="affinity" :class="{full}">
      <header>{{ t.affinity }}<strong>{{ num(hero.affinity) }} / {{ num(data.maximum) }}</strong></header>
      <div class="meter"><b :style="{width:hero.affinity*100/data.maximum+'%'}"/><i :style="{left:data.threshold*100/data.maximum+'%'}"/></div>
      <p>{{ t.chance }}<b :class="{closed:!hero.persuadeChance}">{{ full ? t.certain : hero.persuadeChance ? Math.floor(hero.persuadeChance)+'%' : t.unavailable }}</b></p>
    </section>
    <section>
      <header>{{ t.visit }}<small>{{ talkReason }}</small></header>
      <button class="talk" :disabled="blocked || !!talkReason" @click="$emit('submit','talk')">
        {{ state==='submitting' && order?.action==='talk' ? t.sending.talk : interpolate(t.talk,{n:data.talkGain}) }}
      </button>
    </section>
    <section>
      <header>{{ t.gifting }}<small v-if="full">{{ t.errors.EPIC_AFFINITY_MAXED }}</small></header>
      <div class="gifts">
        <div v-for="g in hero.gifts" :key="g.itemTypeId" class="gift">
          <EpicGift :asset-id="g.assetId" />
          <div>{{ g.name }}<small :class="{zero:!g.quantity}">{{ commandCopy.bag }} {{ num(g.quantity) }}</small></div>
          <b>+{{ g.affinity }}</b>
          <button v-if="full" disabled>{{ t.errors.EPIC_AFFINITY_MAXED }}</button>
          <button v-else-if="!g.quantity" :disabled="blocked" class="offer" @click="$emit('shop',g.offerId)">{{ t.shop }}</button>
          <button v-else :disabled="blocked" @click="$emit('submit','gift',g.itemTypeId)">
            {{ state==='submitting' && order?.itemTypeId===g.itemTypeId ? t.sending.gift : t.gift }}
          </button>
        </div>
      </div>
    </section>
    <section class="persuasion" :class="{full:full && state==='submitting'}">
      <header>{{ t.persuade }}<span>{{ interpolate(t.today,{n:hero.persuadeCountToday,limit:data.persuadeLimit,gain:data.failureGain}) }}</span></header>
      <small v-if="persuadeReason || feedback" role="status">{{ persuadeReason || feedback }}</small>
      <button class="persuade" :disabled="blocked || !!persuadeReason" @click="$emit('submit','persuade')">
        <template v-if="state==='submitting' && order?.action==='persuade'"><i class="ks-spinner"/>{{ t.sending.persuade }}</template>
        <template v-else>{{ t.persuade }}</template>
      </button>
    </section>
  </aside>
</template>

<style scoped>
.encounter { display:flex; flex-direction:column; gap:10px; min-width:0; font-size:13px }
section,.retry { border:var(--ks-hud-separator); border-radius:6px; background:color-mix(in srgb,var(--ks-bg-recessed) 50%,var(--ks-bg-panel)); padding:9px 14px; display:flex; flex-direction:column; gap:6px; justify-content:space-between }
header,p,.retry { display:flex; align-items:center; justify-content:space-between; min-height:20px; font-weight:bold }
strong { font-size:17px }
small,.offer,.talk,.full { color:var(--ks-gold-bright) }
header span,p,.gift small { font-weight:400; color:var(--ks-text-secondary); font-size:12px; display:block }
p { display:flex; border-top:var(--ks-hud-separator); padding-top:6px }
b { color:var(--ks-success-text) }
p b { font-size:15px }
.closed { color:var(--ks-text-muted); font-size:13px }
.meter { position:relative; border:var(--ks-hud-separator); border-radius:8px; height:10px; overflow:hidden; background:var(--ks-bg-recessed) }
.meter b { display:block; height:100%; background:var(--ks-hero-xp); border-radius:8px }
.meter i { position:absolute; inset-block:0; border-left:1px solid var(--ks-gold-bright) }
.full,.full p b,.talk:enabled,.offer:enabled { border:var(--ks-hud-rim) }
.full { box-shadow:var(--ks-shop-glow) }
.talk:enabled,.offer:enabled { color:var(--ks-gold-bright) }
.full p b { color:var(--ks-gold-bright); padding:0 8px; background:var(--ks-gold-glow); border-radius:4px; font-size:13px }
.full .meter b { background:linear-gradient(90deg,var(--ks-gold-primary),var(--ks-gold-bright)) }
.gifts { display:grid; grid-template-columns:1fr 1fr; gap:10px }
.gift { display:grid; align-items:center; grid-template-columns:40px 1fr auto; gap:6px; background:var(--ks-bg-card); border:var(--ks-hud-separator); border-radius:5px; font-size:12px; padding:7px }
.gift-icon { aspect-ratio:1; background:var(--ks-bg-panel); border:var(--ks-hud-frame); border-radius:4px }
.gift .zero { color:var(--ks-danger-text) }
.gift button { grid-column:1/-1 }
button { display:flex; justify-content:center; align-items:center; gap:6px; background:var(--ks-bg-floating); border:var(--ks-hud-frame); border-radius:4px; cursor:pointer; font-weight:bold; color:inherit; min-height:44px; min-width:44px }
button:enabled:hover { border-color:var(--ks-gold-bright); filter:brightness(1.25) }
button:disabled { cursor:default; background:var(--ks-bg-card); color:var(--ks-text-muted); border:var(--ks-hud-separator) }
.persuasion { flex:1 }
.persuasion small { background:var(--ks-gold-glow); padding:4px 8px; border-radius:4px }
.persuade:enabled,.persuade:has(i) { font-size:16px; background:var(--ks-primary-bg); color:var(--ks-text-primary); border:var(--ks-hud-rim); box-shadow:var(--ks-shop-glow) }
.retry { flex-direction:row; background:var(--ks-danger-bg); border-color:var(--ks-danger-border); padding:0 10px; white-space:nowrap }
.retry button { background:var(--ks-danger-border); padding-inline:12px }
[data-state=retryable] { gap:7px }
[data-state=retryable] section { padding-block:5px; gap:3px }
</style>
