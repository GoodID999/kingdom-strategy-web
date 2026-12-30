interface Session {
  sessionId:string
  playerId:string
  worldId:string
}
type Notice = {
  worldId:string
  eventId:string
  channel:'personal'|'guild'|'aoi'
  occurredAt:string
  revision?:number
}
export type Catchup = {
  worldId:string
  revision:number
  latestEventId:string|null
} & ({mode:'delta',events:Notice[]} | {mode:'resync_required'})

interface Ports {
  open:(path:string,protocols:string[])=>WebSocket
  fetch:(path:string,signal:AbortSignal)=>Promise<Catchup>
  apply:(events:Notice[],full:boolean,signal:AbortSignal)=>Promise<void>
  revision:()=>number
}

// A connection owns its listeners, unfinished requests and inbox. The cursor
// advances only after the projected state has been accepted by the store.
export function startRealtime(session:Session,ports:Ports,initialChunk?:string) {
  const {worldId,playerId,sessionId} = session
  let chunk = initialChunk
  let lastEventId:string|null = null
  let revision = ports.revision()
  const seen = new Set<string>()
  let stopped = false
  let failures = 0
  let retry:ReturnType<typeof setTimeout>|undefined
  let rebind:ReturnType<typeof setTimeout>|undefined
  let detach: (()=>void)|undefined

  function stop() {
    stopped = true
    clearTimeout(rebind)
    clearTimeout(retry)
    detach?.()
    detach = undefined
    seen.clear()
    lastEventId = null
  }

  function connect(probe=false) {
    if (stopped) return
    const scope = new URLSearchParams({worldId,playerId})
    const probePath = 'realtime/sync?'+scope
    if (chunk) {
      const [cx,cy] = chunk.split(',')
      scope.set('cx',cx!)
      scope.set('cy',cy!)
    }
    const path = 'realtime/sync?'+scope
    const controller = new AbortController()
    const {signal} = controller
    let socket:WebSocket|undefined
    let stable:ReturnType<typeof setTimeout>|undefined
    let timeout:ReturnType<typeof setTimeout>|undefined
    const inbox:Notice[] = []
    let busy = true
    let opened = false
    detach = ()=>{
      controller.abort()
      clearTimeout(stable)
      clearTimeout(timeout)
      inbox.length = 0
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
        socket.close()
      }
    }
    function disconnected(error?:unknown) {
      if (signal.aborted) return
      if (error instanceof Error && ['INVALID_SESSION','FORBIDDEN'].includes(error.message)) return stop()
      detach?.()
      const delay = Math.min(30000,500*2**Math.min(6,failures++)*(0.8+Math.random()*0.4))
      retry = setTimeout(()=>connect(!opened),delay)
    }
    async function commit(batch:Notice[],full=false,cursor?:string|null) {
      const accepted:Notice[] = []
      const ids = new Set<string>()
      let next = Math.max(revision,ports.revision())
      let latest = lastEventId
      for (const event of batch) {
        if (event.worldId!==worldId || !event.eventId || seen.has(event.eventId) || ids.has(event.eventId)) continue
        if (!['personal','guild','aoi'].includes(event.channel)) throw new Error('INVALID_RESPONSE')
        ids.add(event.eventId)
        if (event.channel==='personal') {
          if (!Number.isSafeInteger(event.revision)) throw new Error('INVALID_RESPONSE')
          if (event.revision!<=next) {
            if (event.revision===next) latest ??= event.eventId
            continue
          }
          next = event.revision!
        }
        accepted.push(event)
        latest = event.eventId
      }
      if (full || accepted.length) await ports.apply(accepted,full,signal)
      signal.throwIfAborted()
      if (cursor) ids.add(cursor)
      for (const id of ids) {
        seen.add(id)
        if (seen.size>1000) seen.delete(seen.values().next().value!)
      }
      revision = Math.max(next,ports.revision())
      lastEventId = cursor===undefined ? latest : cursor
    }
    async function drain() {
      busy = true
      while (inbox.length && !signal.aborted) await commit(inbox.splice(0))
      busy = false
    }
    async function recover() {
      const result = await ports.fetch(path+(lastEventId ? '&afterEventId='+encodeURIComponent(lastEventId) : ''),signal)
      signal.throwIfAborted()
      if (result.worldId!==worldId || !Number.isSafeInteger(result.revision)) throw new Error('INVALID_RESPONSE')
      const batch = result.mode==='delta' ? result.events : []
      await commit(batch,result.mode==='resync_required' ||
        result.revision>Math.max(ports.revision(),...batch.map(e=>e.revision ?? 0)),result.latestEventId)
      signal.throwIfAborted()
      stable = setTimeout(()=>{ failures=0 },10000)
      await drain()
    }
    async function dial() {
      // Browsers hide an HTTP upgrade failure behind code 1006. Resolve the
      // session over HTTP before attempting another rejected handshake.
      if (probe) await ports.fetch(probePath,signal)
      signal.throwIfAborted()
      socket = ports.open('/api/events?'+scope,['kingdom','session.'+sessionId])
      timeout = setTimeout(()=>disconnected(),10000)
      socket.onopen = ()=>{
        opened = true
        clearTimeout(timeout)
        void recover().catch(disconnected)
      }
      socket.onmessage = event=>{
        try {
          if (inbox.length>=1000) return disconnected()
          inbox.push(JSON.parse(String(event.data)))
          if (!busy) void drain().catch(disconnected)
        } catch { disconnected() }
      }
      socket.onclose = event=>{
        if ([4401,4403].includes(event.code)) stop()
        else disconnected()
      }
      socket.onerror = ()=>disconnected()
    }
    void dial().catch(disconnected)
  }
  connect()
  return {
    stop,
    subscribe(next:string) {
      if (stopped || next===chunk) return
      chunk = next
      clearTimeout(rebind)
      rebind = setTimeout(()=>{
        if (stopped) return
        detach?.()
        clearTimeout(retry)
        connect()
      },750)
    },
  }
}
