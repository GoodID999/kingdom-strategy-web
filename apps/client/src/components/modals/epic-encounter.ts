import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import type { EpicOrder, EpicOverview } from '@kingdom/shared'
import { GameError, type EpicApi } from '../../api/game-client'
import { epicCopy as t } from '../../i18n/zh-TW'
import { interpolate } from '../../i18n/interpolate'

export function useEncounter(props:{epicApi?:EpicApi,now:number,wake?:number},tab:Ref<string>,
  sync:(state:Awaited<ReturnType<EpicApi['sync']>>)=>void,joined:(heroId:string)=>void) {
  const data=shallowRef<EpicOverview>()
  const selected=ref('')
  const order=shallowRef<EpicOrder>()
  const loading=ref(false)
  const retrying=ref(false)
  const feedback=ref('')
  const active=computed(()=>tab.value==='epic')
  const chosen=computed(()=>data.value?.heroes.find(h=>h.namedHeroId===selected.value && !h.recruited))
  const blocked=computed(()=>loading.value || retrying.value)
  const full=computed(()=>!!chosen.value && chosen.value.affinity===data.value?.maximum)
  const talkReason=computed(()=>full.value ? t.errors.EPIC_AFFINITY_MAXED :
    chosen.value?.talkedToday ? t.errors.EPIC_TALK_HERO_DONE : !data.value?.remaining ? t.errors.EPIC_TALK_DAILY_CAP : '')
  const persuadeReason=computed(()=>{
    if (!chosen.value || !data.value) return ''
    if (chosen.value.affinity<data.value.threshold) return t.errors.EPIC_PERSUADE_THRESHOLD
    return chosen.value.persuadeCountToday>=data.value.persuadeLimit ? t.errors.EPIC_PERSUADE_DAILY_CAP : ''
  })
  const state=computed(()=>{
    if (retrying.value) return 'retryable'
    if (loading.value) return 'submitting'
    if (!data.value?.unlocked) return 'disabled'
    if (!chosen.value) return 'default'
    return talkReason.value || persuadeReason.value ? 'disabled' : 'selected'
  })
  const controller=new AbortController()
  const {signal}=controller
  let anchor=0
  async function run() {
    if (!props.epicApi || loading.value) return
    loading.value=true
    feedback.value=''
    retrying.value=false
    const pending=order.value
    let receipt:Awaited<ReturnType<EpicApi['submit']>>|undefined
    let failure=''
    try {
      if (pending) {
        try {
          receipt=await props.epicApi.submit(pending,signal)
        } catch (err) {
          if (!(err instanceof GameError) || err.message==='REQUEST_BUSY') throw err
          failure=t.errors[err.message as keyof typeof t.errors] ?? t.changed
          order.value=undefined
        }
      }
      const fresh=await props.epicApi.read(signal)
      if (pending) sync(await props.epicApi.sync(AbortSignal.any([signal,AbortSignal.timeout(6000)])))
      if (signal.aborted) return
      anchor=props.now
      data.value=fresh
      order.value=undefined
      if (receipt?.recruitedHeroId) joined(receipt.recruitedHeroId)
      else if (failure && ![talkReason.value,persuadeReason.value,t.errors.EPIC_GIFT_INSUFFICIENT].includes(failure)) {
        feedback.value=failure
      } else if (receipt && pending?.action==='persuade') {
        feedback.value=interpolate(t.fail,{n:fresh.failureGain})
      }
    } catch {
      if (!signal.aborted) retrying.value=true
    } finally { loading.value=false }
  }
  function submit(action:EpicOrder['action'],itemTypeId?:string) {
    if (blocked.value || !chosen.value || !data.value) return
    order.value={action,itemTypeId,namedHeroId:selected.value,expectedRevision:data.value.revision,
      idempotencyKey:crypto.randomUUID()}
    void run()
  }
  watch(selected,()=>{feedback.value=''})
  watch(tab,()=>{
    selected.value=''
    feedback.value=''
    if (active.value) void run()
  })
  watch(()=>props.wake,()=>{if (active.value && !blocked.value) void run()})
  watch(()=>active.value && !blocked.value && data.value &&
    Date.parse(data.value.serverNow)+props.now-anchor>=Date.parse(data.value.nextDailyResetAt),due=>{if (due) void run()})
  onBeforeUnmount(()=>controller.abort())
  return {data,selected,chosen,active,blocked,state,full,talkReason,persuadeReason,feedback,order,submit,run}
}
