<script setup lang="ts">
import { computed, ref } from 'vue'
import type { LordOverview } from '@kingdom/shared'
import { formatFullNumber } from '../../display-format'
import { interpolate } from '../../i18n/interpolate'
import { lordCopy as t } from '../../i18n/zh-TW'
import SplitDetailModal from '../ui/SplitDetailModal.vue'
import LordBadge from './LordBadge.vue'

const props=defineProps<{data:LordOverview,locked:boolean,submitting:boolean}>()
const draft=defineModel<Record<string,number>>({required:true})
const emit=defineEmits<{allocate:[],reset:[],edit:[]}>()
const selected=ref(0)
const total=computed(()=>Object.values(draft.value).reduce((n,v)=>n+v,0))
const available=computed(()=>props.data.freePoints-total.value)
const cells=computed(()=>props.data.skills.map((s,i)=>{
  const delta=draft.value[s.skillId] ?? 0
  const level=s.level+delta
  return {...s,i,delta,preview:level,pct:s.bonusPct+delta*props.data.bonusPerLevel,max:level===s.maxLevel}
}))
const skill=computed(()=>cells.value[selected.value]!)
const resetReason=computed(()=>!props.data.allocatedPoints ? t.empty : !props.data.resetTicketCount ?
  interpolate(t.noTicket,{price:formatFullNumber(props.data.ticket.unitPrice)}) : '')
function change(step:number) {
  if (props.locked) return
  const {delta,level,maxLevel,skillId}=skill.value
  const points=Math.max(0,Math.min(delta+step,delta+available.value,maxLevel-level))
  if (points) draft.value[skillId]=points
  else delete draft.value[skillId]
  emit('edit')
}
</script>

<template>
  <div class="skill-rule">
    <strong>ⓘ {{ t.skillRule }}</strong>
    <span>{{ t.free }} <b>{{ data.freePoints }}</b><em v-if="total"> → {{ available }}</em></span>
    <span>{{ t.spent }} <b>{{ data.allocatedPoints }}</b><em v-if="total"> → {{ data.allocatedPoints+total }}</em> / {{ data.levels.length-1 }}</span>
  </div>
  <slot />
  <SplitDetailModal layout="skills">
    <div class="matrix">
      <i /><b v-for="column in t.columns" :key="column">{{ column }}</b>
      <template v-for="(row,index) in t.rows" :key="row">
        <strong>{{ row }}</strong>
        <button v-for="s in cells.slice(index*5,index*5+5)" :key="s.skillId" class="cell"
          :data-state="s.i===selected?'selected':s.max?'disabled':'default'" :aria-pressed="s.i===selected"
          :class="{learned:s.preview,changed:s.delta}" :disabled="locked" @click="selected=s.i">
          <LordBadge :asset-id="s.assetId" />
          <span v-if="s.delta" class="mark">+{{ s.delta }}</span><span v-else-if="s.max" class="mark">MAX</span>
          <span>{{ s.name }}</span>
          <small>Lv.{{ s.preview }}/{{ s.maxLevel }} <b>+{{ s.pct }}%</b></small>
        </button>
      </template>
    </div>
    <template #detail>
      <aside class="detail lord-card" :data-state="skill.max?'disabled':'selected'">
        <div class="skill-name">
          <LordBadge :asset-id="skill.assetId" />
          <div><h3>{{ skill.name }} <small v-if="skill.max">MAX</small></h3>
            <b>{{ t.rows[Math.floor(selected/5)] }} · {{ t.columns[selected%5] }}</b>
          </div>
        </div>
        <div class="effect">
          <div>{{ t.effect }}
            <b>Lv.{{ skill.level }}<template v-if="skill.level===skill.maxLevel">/{{ skill.maxLevel }}</template> (+{{ skill.bonusPct }}%)
              <em v-if="skill.delta">→ Lv.{{ skill.preview }} (+{{ skill.pct }}%)</em></b>
          </div>
          <small>{{ t.each }} +{{ data.bonusPerLevel }}% <span>{{ t.limit }} Lv.{{ skill.maxLevel }} (+{{ data.bonusPerLevel*skill.maxLevel }}%)</span></small>
        </div>
        <div class="stepper">
          <button :disabled="locked || !skill.delta" @click="change(-1)">−</button>
          <div><b v-if="skill.level===skill.maxLevel">{{ t.max }}</b>
            <template v-else>{{ t.draft }} <em>+{{ skill.delta }}</em></template></div>
          <button :disabled="locked || skill.max || !available" @click="change(1)">+</button>
          <button :disabled="locked || skill.max || !available" @click="change(available)">{{ t.fill }}</button>
        </div>
        <div class="confirm-row">
          <button class="primary allocate" :disabled="locked || !total" @click="$emit('allocate')">
            {{ submitting ? t.busy : t.confirm }}<template v-if="total && !submitting"> ({{ total }})</template>
          </button>
          <button class="clear" :disabled="locked || !total" @click="draft={}; $emit('edit')">{{ t.clear }}</button>
        </div>
        <div class="reset-row">
          <div><LordBadge :asset-id="data.ticket.assetId" />{{ data.ticket.name }}<strong>×{{ data.resetTicketCount }}</strong></div>
          <div><button class="reset" :data-state="resetReason?'disabled':'default'" :disabled="locked || !!resetReason"
            @click="$emit('reset')">⟲ {{ t.reset }}</button>
            <small v-if="resetReason">{{ resetReason }}</small>
          </div>
        </div>
      </aside>
    </template>
  </SplitDetailModal>
</template>

<style scoped>
.skill-rule { display:flex; align-items:center; padding:0 12px; min-height:42px; gap:10px; font-size:12px; border:var(--ks-hud-frame);
  border-radius:6px; background:var(--ks-bg-recessed); color:var(--ks-text-secondary) }
.skill-rule strong { flex:1; font-size:14px; color:var(--ks-gold-bright) }
.skill-rule span { padding:5px 11px; border-radius:var(--ks-radius-pill); border:var(--ks-hud-separator); background:var(--ks-bg-card) }
.skill-rule b,.effect b,.stepper b { color:var(--ks-gold-bright); font-size:14px }
em,.cell.changed small b { font-style:normal; color:var(--ks-success-text); font-weight:bold }
.matrix { display:grid; grid-template-columns:48px repeat(5,minmax(0,1fr)); grid-template-rows:20px repeat(4,minmax(0,1fr));
  background:var(--ks-bg-recessed); gap:6px; padding:11px; border-radius:8px; border:var(--ks-hud-separator);
  text-align:center; font-size:13px; color:var(--ks-text-secondary); line-height:18px }
.matrix strong { display:grid; place-items:center; color:var(--ks-gold-primary); background:var(--ks-bg-obsidian); border:var(--ks-hud-separator);
  border-radius:6px; font-size:14px }
.matrix b:first-of-type { color:var(--ks-gold-primary) }
.matrix .cell { position:relative; display:grid; justify-items:center; align-content:space-evenly; border-radius:7px; background:var(--ks-bg-panel);
  color:var(--ks-text-secondary); font-size:13px; line-height:16px; padding:2px 8px; min-height:0 }
.cell:not(.learned) .lord-badge { color:var(--ks-text-secondary); border:var(--ks-hud-separator) }
.cell small,.effect small,.effect div { display:flex; width:100%; align-items:center; justify-content:space-between }
.cell small { font-size:11px; color:var(--ks-text-muted) }
.cell:not(.learned) small b { color:inherit }
.matrix .cell.learned { background:var(--ks-bg-card); color:var(--ks-text-primary); border:var(--ks-hud-frame) }
.learned small { color:var(--ks-text-secondary) }
.matrix .cell.changed { border-color:var(--ks-success-text) }
.matrix .cell[aria-pressed=true] { background:var(--ks-bg-floating); border:1px solid var(--ks-gold-bright); box-shadow:var(--ks-shop-glow) }
.matrix .cell:disabled { opacity:1 }
.mark, h3 small { border:1px solid currentColor; background:var(--ks-gold-glow); color:var(--ks-gold-bright); font-size:10px; border-radius:3px; padding:0 4px }
.mark { position:absolute; top:4px; right:4px }
.changed .mark { color:var(--ks-success-text); background:var(--ks-success-bg) }
.detail { display:flex; gap:14px; flex-direction:column; padding:15px; color:var(--ks-text-secondary); font-size:14px }
.skill-name { display:flex; align-items:center; gap:12px }
.skill-name .lord-badge { width:64px; height:64px; border:var(--ks-hud-rim); box-shadow:inset 0 0 16px var(--ks-gold-glow) }
.skill-name b { border:var(--ks-hud-frame); color:var(--ks-gold-primary); font-size:12px; background:var(--ks-bg-recessed); padding:3px 8px; border-radius:4px }
h3 { margin:0 0 8px; font-size:18px; color:var(--ks-text-primary) }
.effect,.stepper div { background:var(--ks-bg-recessed); border:var(--ks-hud-separator); border-radius:6px; padding:12px; font-size:12px }
.effect small { margin-top:8px; font-size:11px }
.stepper,.confirm-row { display:grid; grid-template-columns:44px 1fr 44px 58px; gap:8px }
.stepper button:enabled { color:var(--ks-gold-bright); border:var(--ks-hud-rim); font-size:17px }
.stepper div { text-align:center; font-size:14px; height:44px }
.confirm-row { grid-template-columns:1fr 98px }
.reset-row { margin-top:auto; border-top:var(--ks-hud-separator); padding-top:11px }
.reset-row div { display:flex; align-items:center; gap:8px }
.reset-row .lord-badge { width:32px; height:32px }
.reset-row strong { margin-left:auto; color:var(--ks-text-primary) }
.reset-row div+div { margin-top:9px }
.reset { min-width:108px }
.reset-row small { font-size:12px; color:var(--ks-warning-text) }
</style>
