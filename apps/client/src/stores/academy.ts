import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Academy, ResearchIntent, TechNode } from '../../../server/src/modules/academy/contract'
import { type AcademyApi, GameError } from '../api/game-client'
import { createHudClock } from '../hud-clock'
import { academyCopy as t } from '../i18n/zh-TW'

type Pending = { key:string,intent:ResearchIntent }
export function useAcademy(props:{api?:AcademyApi,wake?:number},apply:(hud:Awaited<ReturnType<AcademyApi['sync']>>)=>void,
  deadline:(end?:number)=>void,focus:()=>void) {
  const clock = createHudClock()
  const data = shallowRef<Academy>()
  const selected = ref('')
  const tab = ref('economy')
  const failed = ref(false)
  const loading = ref(false)
  const phase = ref<'default'|'selected'|'submitting'|'retryable'|'success'>('default')
  const queue = computed(()=>data.value?.activeQueue)
  const active = computed(()=>data.value?.nodes.find(n=>n.techKey===queue.value?.techKey))
  const tree = computed(()=>data.value?.nodes.filter(n=>n.category===tab.value) ?? [])
  const node = computed(()=>tree.value.find(n=>n.techKey===selected.value))
  const remaining = ref(0)
  const progress = computed(()=>queue.value ? Math.max(0,100-remaining.value/queue.value.totalSeconds*100) : 0)
  const pending = shallowRef<Pending>()
  const disabled = computed(()=>{
    if (queue.value) return t.busy
    if (!node.value || node.value.status==='locked') return t.locked
    if (node.value.costs.some(c=>data.value!.resources[c.resource]<c.amount)) return t.short
    return ''
  })
  const state = computed(()=>failed.value ? 'load-error' : phase.value==='selected' && disabled.value ? 'disabled' : phase.value)
  const submitting = computed(()=>phase.value==='submitting')
  const retryable = computed(()=>phase.value==='retryable')
  const busy = computed(()=>loading.value || !!pending.value)
  let revision = 0
  let interval:number|undefined,timeout:number|undefined
  let closed = false
  let controller:AbortController|undefined

  function choose(n:TechNode) {
    selected.value = n.techKey
    tab.value = n.category
  }
  function select(n:TechNode) {
    choose(n)
    if (!pending.value) phase.value = 'selected'
  }
  function switchTab(category:string) {
    const list = data.value!.nodes.filter(n=>n.category===category)
    select(list.find(n=>n.status==='researching') ?? list.find(n=>n.status==='available') ?? list[0]!)
  }
  async function timed<T>(action:(signal:AbortSignal)=>Promise<T>) {
    const task = controller = new AbortController()
    timeout = window.setTimeout(()=>task.abort(),8000)
    try {
      const result = await action(task.signal)
      task.signal.throwIfAborted()
      return result
    } finally {
      window.clearTimeout(timeout)
      controller = undefined
    }
  }
  function tick() {
    const current = queue.value
    if (!current || closed) return
    remaining.value = Math.max(0,Math.ceil((current.endsAt-clock.now())/1000))
    if (!remaining.value && !busy.value && !failed.value) void load()
  }
  async function load() {
    if (closed || busy.value) return
    loading.value = true
    window.clearInterval(interval)
    try {
      if (!props.api) throw new Error()
      const view = await timed(props.api.read)
      clock.sync(view.data.serverTime)
      const hud = await timed(props.api.sync)
      if (closed) return
      apply(hud)
      failed.value = false
      revision = view.revision
      data.value = view.data
      const first = !node.value
      if (first) choose(active.value ?? view.data.nodes.find(n=>n.status==='available') ?? view.data.nodes[0]!)
      deadline(queue.value?.endsAt)
      if (queue.value) {
        tick()
        interval = window.setInterval(tick,500)
      }
      if (first) focus()
    } catch {
      if (!closed) failed.value = true
    } finally { loading.value = false }
  }
  async function submit(action:'start'|'cancel'|'retry') {
    if (!props.api || closed || loading.value || submitting.value) return
    if (action!=='retry') {
      if (pending.value || (action==='start' ? disabled.value || node.value?.status==='maxed' : !queue.value)) return
      pending.value = { key:crypto.randomUUID(),intent:action==='cancel' ? { action,expectedRevision:revision }
        : { action,expectedRevision:revision,techKey:node.value!.techKey,expectedFromLevel:node.value!.level } }
    }
    if (!pending.value) return
    const { intent,key } = pending.value
    phase.value = 'submitting'
    try {
      await timed(signal=>props.api!.submit(intent,key,signal))
      phase.value = 'success'
    } catch (error) {
      if (closed) return
      if (!(error instanceof GameError)) {
        const target = intent.action==='cancel' ? active.value : data.value?.nodes.find(n=>n.techKey===intent.techKey)
        if (target) choose(target)
        phase.value = 'retryable'
        return
      }
      phase.value = 'selected'
    }
    pending.value = undefined
    await load()
  }
  onMounted(load)
  watch(()=>props.wake,()=>void load())
  onBeforeUnmount(()=>{
    closed = true
    window.clearInterval(interval)
    window.clearTimeout(timeout)
    controller?.abort()
    selected.value = ''
    pending.value = undefined
    data.value = undefined
  })
  return { data,tree,tab,selected,node,queue,active,failed,remaining,progress,loading,state,busy,submitting,
    retryable,disabled,load,select,switchTab,submit }
}
