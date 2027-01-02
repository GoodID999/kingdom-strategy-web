<script setup lang="ts">
import type { EpicOverview } from '@kingdom/shared'
import { formatFullNumber as num } from '../../display-format'
import { epicCopy as t, commandCopy } from '../../i18n/zh-TW'
import HeroPortrait from './HeroPortrait.vue'
import HeroRole from './HeroRole.vue'
import HudIcon from '../hud/HudIcon.vue'

defineProps<{data?:EpicOverview,state:string,feedback:string}>()
defineEmits<{choose:[id:string],retry:[]}>()
</script>

<template>
  <div v-if="state==='retryable' || !data?.unlocked" class="gate" :data-state="state">
    <div v-if="state==='retryable'" role="alert">{{ t.retry }}<button @click="$emit('retry')">{{ t.again }}</button></div>
    <div v-else-if="data"><span><HudIcon name="lock" /></span>{{ t.locked }}</div>
    <div v-else>{{ commandCopy.loading }}</div>
  </div>
  <div v-else class="epic-wall" :data-state="state">
    <p v-if="feedback" role="alert">{{ feedback }}</p>
    <button v-for="h in data.heroes" :key="h.namedHeroId" :data-id="h.namedHeroId"
      :class="{max:h.affinity===data.maximum,joined:h.recruited}" :disabled="h.recruited || state==='submitting'"
      @click="$emit('choose',h.namedHeroId)">
      <HeroPortrait :hero="h"/>
      <span class="caption">
        <span><strong>{{ h.name }}</strong><HeroRole :role="h.role"/></span>
        <span><i><b :style="{width:h.affinity*100/data.maximum+'%'}"/></i>{{ num(h.affinity) }} / {{ num(data.maximum) }}</span>
      </span>
      <em v-if="h.recruited">{{ t.recruited }}</em>
    </button>
  </div>
</template>

<style scoped>
.gate { height:540px; display:grid; place-items:center }
.gate div { background:var(--ks-bg-recessed); border:var(--ks-hud-frame); box-shadow:var(--ks-shadow); border-radius:8px;
  width:min(100%,440px); padding:40px; display:grid; justify-items:center; gap:20px; font-weight:bold }
.gate span { width:72px; aspect-ratio:1; display:grid; place-items:center; border-radius:50%; background:var(--ks-bg-card); border:var(--ks-hud-frame); color:var(--ks-gold-primary); font-size:28px }
.gate button { color:var(--ks-gold-bright); cursor:pointer; background:var(--ks-bg-panel); border:var(--ks-hud-rim); min-height:44px; padding-inline:16px }
.epic-wall { height:544px; display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); grid-auto-rows:254px; gap:16px; overflow-y:auto; padding:4px 10px 4px 0; scrollbar-gutter:stable; scrollbar-color:var(--ks-gold-muted) var(--ks-bg-recessed) }
.epic-wall:has(p) { grid-template-rows:32px }
.epic-wall p { grid-column:1/-1; height:32px; color:var(--ks-gold-bright) }
.epic-wall button { position:relative; overflow:hidden; padding:0; border:var(--ks-hud-separator); background:var(--ks-bg-obsidian); border-radius:6px; cursor:pointer; color:var(--ks-text-primary); box-shadow:var(--ks-shadow) }
.epic-wall .hero-portrait { position:absolute; inset:0; width:100%; height:100%; border:none; overflow:hidden; display:block }
.caption { position:absolute; inset:auto 0 0; background:linear-gradient(transparent,var(--ks-bg-hud-glass) 42%); padding:32px 12px 10px }
.caption > span { display:flex; align-items:center; gap:8px; justify-content:space-between; font-size:12px }
.caption strong { font-size:17px; text-overflow:ellipsis; white-space:nowrap; overflow:hidden }
.caption .role { border:1px solid color-mix(in srgb,currentColor 44%,transparent) }
.caption > span+span { margin-top:8px }
i { flex:1; height:6px; background:var(--ks-bg-recessed); border-radius:5px; overflow:hidden; border:var(--ks-hud-separator) }
b { display:block; height:100%; background:var(--ks-hero-xp) }
.max b { background:var(--ks-gold-bright) }
.epic-wall button:is(.max,:hover):enabled { color:var(--ks-gold-bright); border:var(--ks-hud-rim); box-shadow:var(--ks-shop-glow) }
.joined { cursor:default }
.joined .hero-portrait { filter:grayscale(.8) brightness(.4) }
.joined .caption { opacity:.65 }
em { position:absolute; top:38%; left:50%; transform:translateX(-50%) rotate(-12deg); border:2px solid var(--ks-gold-primary); border-radius:4px; background:var(--ks-bg-hud-glass); color:var(--ks-gold-primary); font:bold 16px var(--ks-font-display); padding:6px 16px; letter-spacing:2px; white-space:nowrap; box-shadow:var(--ks-shadow) }
@media(max-width:920px) { .epic-wall { grid-template-columns:repeat(2,minmax(0,1fr)) } }
</style>
