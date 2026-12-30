import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startRealtime, type Catchup } from '../apps/client/src/api/realtime.ts'

const session = {worldId:'alpha',playerId:'player',sessionId:'session'}
const notice = (id:string,revision:number)=>({
  eventId:id,revision,worldId:session.worldId,channel:'personal' as const,occurredAt:'2026-12-30T10:00:00Z',
})
const delta = (events:ReturnType<typeof notice>[],latestEventId='cursor'):Catchup=>({
  mode:'delta',worldId:session.worldId,revision:events.at(-1)?.revision ?? 1,events,latestEventId,
})
const sockets:WebSocket[] = []
function delayedCatchup() {
  let resolve!:(value:Catchup)=>void
  const promise = new Promise<Catchup>(done=>{resolve=done})
  return {resolve,promise}
}
const open = vi.fn<(path:string,protocols:string[])=>WebSocket>(()=>{
  const socket = {close:vi.fn()} as unknown as WebSocket
  sockets.push(socket)
  return socket
})
const fetch = vi.fn<(path:string,signal:AbortSignal)=>Promise<Catchup>>()
type Ports = Parameters<typeof startRealtime>[1]
const apply = vi.fn<Ports['apply']>()
const current = ()=>sockets.at(-1)!
const ready = ()=>current().onopen!(new Event('open'))
const push = (data:unknown)=>current().onmessage!(new MessageEvent('message',{data:JSON.stringify(data)}))
const lose = (code=1006)=>current().onclose!({code} as CloseEvent)
const flush = ()=>vi.advanceTimersByTimeAsync(0)
const start = ()=>startRealtime(session,{open,fetch,apply,revision:()=>1},'2,3')
beforeEach(()=>{
  vi.useFakeTimers()
  vi.spyOn(Math,'random').mockReturnValue(0.5)
  sockets.length = 0
  open.mockClear()
  fetch.mockReset().mockResolvedValue(delta([]))
  apply.mockReset().mockResolvedValue(undefined)
})
afterEach(()=>{
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('buffers live frames behind ordered delta, filters other worlds and applies duplicates and older revisions at most once',async()=>{
  const manager = start()
  ready()
  await flush()
  lose()
  await vi.advanceTimersByTimeAsync(500)
  expect(open.mock.calls[1]).toEqual(['/api/events?worldId=alpha&playerId=player&cx=2&cy=3',['kingdom','session.session']])
  const pending = delayedCatchup()
  fetch.mockReturnValueOnce(pending.promise)
  ready()
  expect(fetch.mock.calls[1]![0]).toContain('afterEventId=cursor')
  push(notice('b',3))
  push(notice('live',4))
  push(notice('older',2))
  push({...notice('foreign',100),worldId:'beta'})
  expect(apply).not.toHaveBeenCalled()
  pending.resolve(delta([notice('a',2),notice('a',2),notice('b',3)],'b'))
  await flush()
  push(notice('live',4))
  push(notice('old',4))
  await flush()
  expect(apply.mock.calls.map(([entries])=>entries.map(e=>e.eventId))).toEqual([['a','b'],['live']])
  lose()
  await vi.advanceTimersByTimeAsync(1000)
  ready()
  expect(fetch.mock.calls.at(-1)![0]).toContain('afterEventId=live')
  manager.stop()
})

it('resyncs on cursor eviction, coalesces subscription changes and advances only after the authoritative refresh',async()=>{
  fetch.mockResolvedValueOnce({mode:'resync_required',worldId:'alpha',revision:9,latestEventId:'anchor'})
  const manager = start()
  ready()
  await flush()
  expect(apply.mock.calls.map(([events,full])=>[events,full])).toEqual([[[],true]])
  manager.subscribe('2,4')
  manager.subscribe('4,5')
  await vi.advanceTimersByTimeAsync(750)
  expect(open).toHaveBeenCalledTimes(2)
  expect(open.mock.calls[1]![0]).toContain('cx=4&cy=5')
  ready()
  expect(fetch.mock.calls.at(-1)![0]).toContain('afterEventId=anchor')
  manager.stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('retries an unapplied delta from the preceding cursor and cancels old work on logout',async()=>{
  const manager = start()
  ready()
  await flush()
  apply.mockRejectedValueOnce(new Error('network'))
  push(notice('uncommitted',2))
  await vi.advanceTimersByTimeAsync(500)
  fetch.mockResolvedValueOnce(delta([notice('uncommitted',2)],'uncommitted'))
  ready()
  await flush()
  expect(fetch.mock.calls[1]![0]).toContain('afterEventId=cursor')
  expect(apply).toHaveBeenCalledTimes(2)
  const socket = current()
  manager.subscribe('4,5')
  manager.stop()
  expect(socket.onopen).toBeNull()
  expect(socket.onmessage).toBeNull()
  expect(socket.onclose).toBeNull()
  expect(socket.onerror).toBeNull()
  expect(fetch.mock.calls.at(-1)![1].aborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('backs off failed upgrades with jitter and caps the delay at 30 seconds',async()=>{
  vi.spyOn(Math,'random').mockReturnValue(0.75)
  const manager = start()
  for (const wait of [550,1100,2200,4400,8800,17600,30000,30000]) {
    const count = sockets.length
    lose()
    await vi.advanceTimersByTimeAsync(wait-1)
    expect(sockets).toHaveLength(count)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(count+1)
  }
  manager.stop()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['INVALID_SESSION','FORBIDDEN'])('stops on %s when probing an opaque browser handshake failure',async error=>{
  fetch.mockRejectedValueOnce(new Error(error))
  start()
  lose()
  await vi.advanceTimersByTimeAsync(60000)
  expect(fetch).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds non-revision notice memory to 1000 IDs and drops delayed data from the previous world',async()=>{
  const manager = start()
  ready()
  const event = (i:number)=>({eventId:String(i),worldId:'alpha',channel:'aoi',occurredAt:'2026-12-30T10:00:00Z'})
  for (let i=0;i<1000;i++) push(event(i))
  await flush()
  push(event(0))
  await flush()
  expect(apply).toHaveBeenCalledOnce()
  push(event(1000))
  await flush()
  push(event(0))
  await flush()
  expect(apply).toHaveBeenCalledTimes(3)
  const pending = delayedCatchup()
  fetch.mockReturnValueOnce(pending.promise)
  lose()
  await vi.advanceTimersByTimeAsync(500)
  ready()
  manager.stop()
  pending.resolve(delta([notice('late',100)]))
  await flush()
  expect(apply).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})
