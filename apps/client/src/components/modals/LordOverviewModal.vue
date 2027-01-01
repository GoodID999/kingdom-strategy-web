<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { LordAction, LordOverview } from '@kingdom/shared'
import { GameError, type LordApi } from '../../api/game-client'
import { formatFullNumber as num } from '../../display-format'
import { lordCopy as t } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'
import KsModal from '../ui/KsModal.vue'
import KsTabs from '../ui/KsTabs.vue'
import type { UiState } from '../ui/ui-state'
import LordBadge from './LordBadge.vue'
import LordSalary from './LordSalary.vue'
import LordSkills from './LordSkills.vue'

const props=defineProps<{api:LordApi,now:number,wake?:number}>()
const emit=defineEmits<{close:[],sync:[state:Awaited<ReturnType<LordApi['sync']>>]}>()
const tab=ref('salary')
const data=shallowRef<LordOverview>()
const draftAllocations=ref<Record<string,number>>({})
const state=ref<UiState>('default')
const feedback=ref('')
const confirming=ref(false)
const cancel=useTemplateRef<HTMLElement>('cancel')
const locked=computed(()=>state.value==='submitting' || state.value==='retryable' || confirming.value)
const tabs=computed(()=>[
  {id:'salary',label:t.salaryTab,dot:!!data.value && !data.value.salary.claimedToday},
  {id:'skills',label:t.skillsTab,dot:!!data.value?.freePoints,badge:data.value?.freePoints},
])
const controller=new AbortController()
const {signal}=controller
let pending:LordAction|undefined
let running=false
let anchor=0
const alignedNow=computed(()=>data.value ? Date.parse(data.value.serverNow)+Math.max(0,props.now-anchor) : props.now)

function clearFeedback() {
  feedback.value=''
  state.value='default'
}
watch(tab,clearFeedback)
function close() {
  if (confirming.value) confirming.value=false
  else if (state.value!=='submitting') emit('close')
}
function confirmReset() {
  confirming.value=true
  void nextTick(()=>cancel.value?.focus())
}
function submit(action:LordAction['action']) {
  if (!data.value || running || pending) return
  confirming.value=false
  pending={action,requestId:globalThis.crypto.randomUUID(),expectedRevision:data.value.revision,
    ...(action==='skills/allocate' && {allocations:Object.entries(draftAllocations.value).map(([skillId,delta])=>({skillId,delta}))})}
  void run()
}

function errorText(code:string) {
  if (code==='SALARY_ALREADY_CLAIMED') return t.already
  if (code==='RESET_TICKET_INSUFFICIENT' && data.value) return interpolate(t.noTicket,{price:num(data.value.ticket.unitPrice)})
  if (code==='NO_ALLOCATED_SKILLS') return t.empty
  if (['SKILL_POINTS_INSUFFICIENT','SKILL_LEVEL_MAX','STALE_REVISION'].includes(code)) return t.changed
  return t.rejected
}

// Keep the exact intent until both the receipt and authoritative read have succeeded.
async function run() {
  if (running) return
  running=true
  clearFeedback()
  state.value='submitting'
  let notice=''
  let failure=''
  const order=pending
  try {
    if (order) {
      try {
        const receipt=await props.api.submit(order,signal)
        notice=order.action==='salary/claim' ? t.paid+' +'+num(receipt.amount!)+' '+t.gold :
          order.action==='skills/reset' ? t.refunded+' '+data.value!.allocatedPoints+' '+t.points : t.allocated
      } catch (err) {
        if (!(err instanceof GameError) || err.message==='REQUEST_BUSY') throw err
        failure=err.message
        pending=undefined
      }
    }
    const fresh=await props.api.read(signal)
    if (order) emit('sync',await props.api.sync(signal))
    if (signal.aborted) return
    if (failure || (order && order.action!=='salary/claim') ||
        (data.value && fresh.skills.some((s,i)=>s.level!==data.value!.skills[i]!.level))) draftAllocations.value={}
    pending=undefined
    anchor=props.now
    data.value=fresh
    feedback.value=failure ? errorText(failure) : notice
    state.value=failure ? 'disabled' : notice ? 'success' : 'default'
  } catch {
    if (!signal.aborted) state.value='retryable'
  } finally {
    running=false
  }
}
onMounted(run)
onBeforeUnmount(()=>controller.abort())
watch(()=>props.wake,()=>{ if (!locked.value) void run() })
watch(()=>!!data.value && alignedNow.value>=Date.parse(data.value.nextDailyResetAt),due=>{
  if (due && !locked.value) void run()
})
</script>

<template>
  <KsModal :model-value="true" size="lord" :title="t.title" :prevent-dismiss="state==='retryable'" @update:model-value="close">
    <template #header><span class="lord-title" v-if="data">Lv.{{ data.level }} · {{ data.rankName }}</span></template>
    <div class="lord-overview" :data-state="state" :inert="confirming">
      <KsTabs v-model="tab" :label="t.title" :items="tabs" :state="state==='submitting'?'submitting':locked?'disabled':'default'">
        <template #icon="{id}">{{ id==='salary'?'♙':'✧' }}</template>
        <div v-if="state==='retryable' && (!data || tab==='salary')" class="lord-feedback" data-state="retryable" role="alert">
          ⚠ {{ t.retryable }}<button @click="run">{{ t.retry }}</button>
        </div>
        <p v-else-if="!data">{{ t.loading }}</p>
        <template v-if="data">
          <template v-if="tab==='salary'">
            <div v-if="state==='disabled'" class="lord-feedback" role="alert">{{ feedback }}</div>
            <LordSalary :data="data" :now="alignedNow" :locked="locked" :submitting="state==='submitting'"
              :success="state==='success'?feedback:''" @claim="submit('salary/claim')" />
          </template>
          <LordSkills v-else v-model="draftAllocations" :data="data" :locked="locked" :submitting="state==='submitting'"
            @reset="confirmReset" @allocate="submit('skills/allocate')" @edit="clearFeedback">
            <div v-if="state==='retryable'" class="lord-feedback" data-state="retryable" role="alert">
              ⚠ {{ t.retryable }}<button @click="run">{{ t.retry }}</button>
            </div>
            <div v-else-if="feedback" class="lord-feedback" :data-state="state" role="status">{{ feedback }}</div>
          </LordSkills>
        </template>
      </KsTabs>
    </div>
    <div v-if="confirming && data" class="lord-shade">
      <section role="alertdialog" aria-modal="true" :aria-label="t.resetTitle" class="lord-confirm">
        <h3>⚠ {{ t.resetTitle }}</h3>
        <p>{{ t.resetQuestion }}</p>
        <div>
          <p>{{ t.item }} <b><LordBadge :asset-id="data.ticket.assetId" /> {{ data.ticket.name }} ×1</b></p>
          <p>{{ t.stock }} <b>{{ data.resetTicketCount }} → {{ data.resetTicketCount-1 }}</b></p>
          <p>{{ t.refund }} <b>+{{ data.allocatedPoints }} {{ t.points }} ({{ data.freePoints }} → {{ data.freePoints+data.allocatedPoints }})</b></p>
        </div>
        <footer><button ref="cancel" @click="confirming=false">{{ t.cancel }}</button>
          <button class="danger" @click="submit('skills/reset')">{{ t.resetConfirm }}</button></footer>
      </section>
    </div>
  </KsModal>
</template>

<style>
.lord-title { justify-self:start; background:var(--ks-gold-glow); border:var(--ks-hud-frame); padding:3px 12px;
  border-radius:var(--ks-radius-pill); color:var(--ks-gold-bright); font-size:12px; font-weight:bold }
.ks-modal[data-size=lord],.ks-modal[data-size=lord] * { font-variant-numeric:var(--ks-font-numeric) }
.lord-overview .ks-tabs button[data-state=disabled] { opacity:1; filter:none }
.lord-overview,.lord-overview > div { height:100% }
.lord-overview > div { display:grid; grid-template-rows:48px minmax(0,1fr) }
.lord-overview .ks-tabs { padding:3px 20px 0; background:var(--ks-bg-obsidian) }
.lord-overview .ks-tabs button { height:44px; padding-inline:20px; font:bold 15px var(--ks-font-body) }
.lord-overview .ks-tabs button[aria-selected=true] { border:var(--ks-hud-frame); border-bottom:none; border-radius:6px 6px 0 0;
  box-shadow:inset 0 2px var(--ks-gold-primary); background:var(--ks-bg-panel) }
.lord-overview .ks-tabs__badge { display:grid; place-items:center; min-width:19px; height:19px; padding:0 4px;
  border:var(--ks-hud-rim); background:var(--ks-gold-glow); color:var(--ks-gold-bright) }
.lord-overview .ks-tabs__panel:not([hidden]) { min-height:0; display:flex; flex-direction:column; gap:10px; padding:15px 20px 16px }
.lord-card { background:var(--ks-bg-card); border:var(--ks-hud-separator); border-radius:8px }
.lord-overview .ks-tabs__panel button,.lord-confirm button { border:var(--ks-hud-separator); border-radius:6px; min-width:44px;
  min-height:44px; cursor:pointer; color:var(--ks-text-primary); background:var(--ks-bg-floating); font-size:14px; font-weight:bold }
.lord-overview .ks-tabs__panel .primary:enabled { background:var(--ks-primary-bg); border:var(--ks-hud-rim); box-shadow:var(--ks-shadow) }
.lord-overview button:enabled:hover,.lord-confirm button:hover { filter:brightness(1.18); border-color:var(--ks-gold-bright) }
.lord-overview .ks-tabs__panel button:disabled { cursor:default }
.lord-overview .ks-tabs__panel button:not(.cell):disabled { color:var(--ks-text-muted); background:var(--ks-bg-panel) }
.lord-feedback { padding:7px 12px; border:1px solid var(--ks-danger-border); background:var(--ks-danger-bg); border-radius:6px;
  display:flex; justify-content:space-between; align-items:center; color:var(--ks-danger-text); font-size:14px; font-weight:bold }
.lord-feedback[data-state=success] { border-color:var(--ks-rarity-uncommon); background:var(--ks-success-bg); color:var(--ks-success-text) }
.lord-feedback[data-state=retryable] { padding-block:0; min-height:46px }
.lord-overview .lord-feedback button { border:var(--ks-hud-rim); color:var(--ks-gold-bright); width:76px }
.lord-shade { position:absolute; inset:0; display:grid; place-items:center; background:var(--ks-bg-scrim); z-index:var(--ks-z-modal) }
.lord-confirm { background:var(--ks-bg-panel); padding:18px 20px; width:448px; border:var(--ks-hud-rim); border-radius:8px;
  font-size:14px; box-shadow:var(--ks-hud-shadow); color:var(--ks-text-primary) }
.lord-confirm h3 { margin:0 0 14px; padding-bottom:12px; color:var(--ks-gold-bright); border-bottom:var(--ks-hud-separator) }
.lord-confirm > div { margin:16px 0 20px; border:var(--ks-hud-separator); background:var(--ks-bg-recessed); border-radius:6px; padding:10px 16px }
.lord-confirm p { display:flex; align-items:center; justify-content:space-between; margin:6px 0 }
.lord-confirm b { display:flex; gap:8px; align-items:center; color:var(--ks-gold-bright) }
.lord-confirm .lord-badge { width:48px; height:48px }
.lord-confirm p:last-child b { color:var(--ks-success-text) }
.lord-confirm footer { display:grid; grid-template-columns:1fr 1fr; gap:10px }
.lord-confirm .danger { background:var(--ks-danger-border); border-color:var(--ks-danger-text) }
</style>
