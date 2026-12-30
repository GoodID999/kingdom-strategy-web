import { openConnections } from './connections.ts'
import { createRuntime } from './runtime.ts'
import { SystemGameClock } from './system-game-clock.ts'

const port = Number(process.env.PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid PORT')
const { app } = createRuntime(new SystemGameClock(),openConnections(process.env))
let closing:Promise<void>|undefined
function close() {
  return closing ??= app.close()
}
for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{ void close() })
try {
  console.log(await app.listen({ port,host:'127.0.0.1' }))
} catch (error) {
  await close()
  throw error
}
