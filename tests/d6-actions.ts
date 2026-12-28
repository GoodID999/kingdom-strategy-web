import assert from 'node:assert/strict'
import { createAdmissions } from '../apps/server/src/admissions.ts'
import { createRedis } from '../apps/server/src/connections.ts'
import type { D6World } from './d6-fixture.ts'

export async function visitor({uuid,worldId,now,pool}:D6World,url:string) {
  const redis = createRedis(process.env)
  const admissions = createAdmissions(redis,{now})
  const input = {worldId,requestId:uuid(),region:'A',expectedRevision:0 as const}
  const json = {'content-type':'application/json'}
  async function enter() {
    await redis.connect()
    const ticket = await admissions.guest({...input,subjectHash:uuid()},'127.0.0.1',true)
    try {
      const response = await fetch(url+'/api/guests',{method:'POST',headers:{...json,'x-admission':ticket},body:JSON.stringify(input)})
      assert.equal(response.status,200)
      return await response.json()
    } finally { await admissions.revoke(ticket) }
  }
  const created = await enter().finally(()=>redis.disconnect())
  const {playerId,cityId}:{playerId:string,cityId:string} = created.guest
  const sessionId:string = created.sessionId
  const headers = {...json,authorization:'Bearer '+sessionId}
  const revision = async ():Promise<number> =>
    (await pool.query('SELECT revision FROM players WHERE player_id=$1',[playerId])).rows[0].revision
  const session = async () => ({worldId,playerId,sessionId,expectedRevision:await revision()})
  const order = async (body:object) => ({worldId,playerId,expectedRevision:await revision(),requestId:uuid(),...body})
  async function send(path:string, data:object, status=200) {
    const response = await fetch(url+'/api/'+path,{method:'POST',headers,body:JSON.stringify(data)})
    const result = await response.json()
    assert.equal(response.status,status,path+' '+response.status+' '+(result.error ?? ''))
    return result
  }
  const post = async (path:string,body={}) => send(path,await order(body))
  async function wallet() {
    const {rows} = await pool.query(`SELECT asset_key,balance::int FROM asset_balances
      WHERE player_id=$1 AND (bucket='renown' OR (bucket='currency' AND asset_key='gold'))`,[playerId])
    assert.equal(rows.length,2)
    return Object.fromEntries(rows.map(r=>[r.asset_key,r.balance])) as {gold:number,renown:number}
  }
  async function receipt(data:{requestId:string}, result:Record<string,unknown>) {
    const {rows} = await pool.query(`SELECT e.result_snapshot FROM operation_receipts r
      JOIN domain_events e USING(world_id,player_id,event_id) JOIN outbox o USING(world_id,player_id,event_id)
      WHERE r.player_id=$1 AND r.request_id=$2 AND e.request_id=r.request_id AND e.occurred_at=o.occurred_at`,
    [playerId,data.requestId])
    assert.equal(rows.length,1)
    // The live projection and current time/revision travel beside the immutable receipt.
    const actual = Object.fromEntries(Object.entries(result).filter(([key])=>!['snapshot','revision','serverNow'].includes(key)))
    assert.deepEqual(actual,rows[0].result_snapshot)
    return rows[0].result_snapshot
  }
  return {playerId,cityId,headers,revision,session,order,send,post,wallet,receipt}
}
