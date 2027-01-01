<script setup lang="ts">
import { computed } from 'vue'
import type { LordOverview } from '@kingdom/shared'
import { formatFullNumber as num, formatDuration } from '../../display-format'
import { lordCopy as t } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import SplitDetailModal from '../ui/SplitDetailModal.vue'

const props=defineProps<{data:LordOverview,now:number,locked:boolean,submitting:boolean,success:string}>()
defineEmits<{claim:[]}>()
const rank=computed(()=>props.data.ranks.find(r=>r.name===props.data.rankName)!)
const countdown=computed(()=>formatDuration(Math.ceil((Date.parse(props.data.nextDailyResetAt)-props.now)/1000),()=> '24:00:00'))
const progress=computed(()=>props.data.nextRenown ? Math.min(100,100*props.data.renown/props.data.nextRenown) : 100)
</script>

<template>
  <SplitDetailModal layout="salary">
    <div class="salary-pane">
      <div class="lord-card">
        <div class="row profile">
          <div class="crown">
            <svg width="30" height="30" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linejoin="round">
              <path d="M3 17 5 6l7 5 7-5 2 11zM3 20h18" />
            </svg>
          </div>
          <div><h3><b>Lv.{{ data.level }}</b> {{ rank.name }}</h3>{{ t.castle }} {{ rank.castleCap }}  {{ t.heroes }} {{ rank.heroCap }}</div>
        </div>
        <div class="inset">
          <div class="row">{{ t.renown }}<b>{{ num(data.renown) }} <span v-if="data.nextRenown">/ {{ num(data.nextRenown) }}</span></b></div>
          <div class="track"><i :style="{width:progress+'%'}" /></div>
          <div class="row small">
            <span v-if="data.nextRenown">{{ t.next }} Lv.{{ data.level+1 }} ({{ t.missing }} {{ num(data.nextRenown-data.renown) }})</span>
            <span v-else>{{ t.max }}</span>
            <span>{{ t.cap }} {{ num(data.levels.at(-1)!.renown) }}</span>
          </div>
        </div>
      </div>
      <div class="lord-card salary" :data-state="data.salary.claimedToday ? 'disabled' : submitting ? 'submitting':'default'">
        <div class="row"><strong>⦿ {{ t.salary }}</strong><time>◷ {{ t.countdown }} {{ countdown }}</time></div>
        <div class="row pay">
          <span class="coin"><svg width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.6">
            <circle cx="12" cy="12" r="9" /><path d="M12 6v12m-3-8 3-3 3 3-3 3M9 16h6" />
          </svg></span>
          <div><strong>{{ num(data.salary.amount) }}</strong> {{ t.gold }}
            <p>Lv.{{ data.level }} {{ rank.name }}{{ t.perDay }}</p>
          </div>
          <span :class="{ready:!data.salary.claimedToday}">{{ data.salary.claimedToday ? t.received : t.claimable }}</span>
        </div>
        <div v-if="success" class="lord-feedback" data-state="success" role="status">✓ {{ success }}</div>
        <button class="primary claim" :data-state="data.salary.claimedToday ? 'disabled':submitting?'submitting':'default'"
          :disabled="locked || data.salary.claimedToday" @click="$emit('claim')">
          {{ submitting ? t.claiming : data.salary.claimedToday ? t.claimed : t.claim }}
        </button>
        <p class="rule">{{ t.salaryRule }}</p>
      </div>
    </div>
    <template #detail>
      <section class="ranks">
        <div class="row"><strong>{{ t.rankTable }}</strong>Lv.1–{{ data.levels.length }} · {{ interpolate(t.allRanks,{n:data.ranks.length}) }}</div>
        <table>
          <thead><tr><th>{{ t.rank }}</th><th>{{ t.range }}</th><th>{{ t.salaryRange }}</th><th>{{ t.castle }}</th><th>{{ t.heroes }}</th></tr></thead>
          <tbody>
            <tr v-for="r in data.ranks" :key="r.name" :aria-current="r.name===data.rankName">
              <td>{{ r.name }} <small v-if="r.name===data.rankName">{{ t.current }}</small></td>
              <td>Lv.{{ r.minLevel }}–{{ r.maxLevel }}</td><td>{{ num(r.minSalary) }}–{{ num(r.maxSalary) }}</td>
              <td>{{ r.castleCap }}</td><td>{{ r.heroCap }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </template>
  </SplitDetailModal>
</template>

<style scoped>
.salary-pane { display:grid; grid-template-rows:auto 1fr; gap:14px; font-size:13px }
.lord-card { display:flex; flex-direction:column; padding:16px; gap:14px; color:var(--ks-text-secondary) }
.row { display:flex; align-items:center; justify-content:space-between; gap:12px }
.profile { justify-content:start; height:64px }
.crown,.coin { display:grid; place-items:center; border:var(--ks-hud-rim); border-radius:8px; width:64px; height:64px;
  color:var(--ks-gold-bright); box-shadow:inset 0 0 18px var(--ks-gold-glow) }
h3 { color:var(--ks-gold-bright); font-size:22px; margin:0 0 4px }
h3 b, time,.inset,.rule { background:var(--ks-bg-recessed); border:var(--ks-hud-separator); border-radius:5px; padding:6px 10px }
b { font-size:14px; color:var(--ks-text-primary) }
.inset { padding:12px 14px }
.track { height:10px; border:var(--ks-hud-separator); background:var(--ks-bg-card); border-radius:10px; margin:10px 0 7px; overflow:hidden }
.track i { display:block; height:100%; background:var(--ks-hero-xp); border-radius:inherit }
.small, b span, time { color:var(--ks-text-secondary); font-size:12px }
.salary { gap:10px }
strong { color:var(--ks-text-primary); font-size:16px }
.pay { padding:10px 14px; height:86px; background:linear-gradient(var(--ks-bg-card),var(--ks-gold-glow),var(--ks-bg-recessed));
  border:var(--ks-hud-frame); border-radius:8px }
.coin { width:48px; height:48px; font-size:26px }
.pay div { flex:1; color:var(--ks-gold-primary) }
.pay strong { font-size:30px; color:var(--ks-gold-bright) }
.pay p { color:var(--ks-text-secondary); margin:0; font-size:12px }
.pay span:last-child { padding:4px 8px; border:1px solid currentColor; border-radius:4px }
.ready { color:var(--ks-success-text); background:var(--ks-success-bg) }
.rule { font-size:12px; margin:auto 0 0; padding:8px; border:0; border-left:2px solid var(--ks-gold-primary) }
.ranks { display:grid; grid-template-rows:42px 1fr; border-radius:8px; border:var(--ks-hud-separator); background:var(--ks-bg-recessed); overflow:hidden }
.ranks .row { padding:0 14px; color:var(--ks-text-secondary); font-size:12px }
table { width:100%; border-collapse:collapse; font-size:14px; text-align:center }
td,th { padding:0 10px; border-top:var(--ks-hud-separator) }
th { height:34px; color:var(--ks-text-secondary); font-size:12px; background:var(--ks-bg-panel) }
:is(td,th):nth-child(-n+2) { text-align:left }
:is(td,th):nth-child(3) { text-align:right; padding-right:16px }
tr:nth-child(even),.ranks .row { background:color-mix(in srgb,var(--ks-bg-panel) 60%,transparent) }
tr[aria-current=true] { background:var(--ks-gold-glow); color:var(--ks-gold-bright); font-weight:bold; box-shadow:inset 3px 0 currentColor }
small { border:1px solid currentColor; border-radius:3px; padding:1px 4px; margin-left:4px }
</style>
