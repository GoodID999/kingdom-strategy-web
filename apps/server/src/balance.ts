import { loadConfig } from '@kingdom/shared/config'

// No fallback across profiles. This runs before the HTTP listener and the first connection.
const release = process.env.NODE_ENV === 'production' || import.meta.url.endsWith('/dist/balance.js')
export const activeConfig = loadConfig(release ? 'release' : 'local-acceptance-placeholder')

export function configFor(version: string) {
  if (activeConfig.configVersion !== version) throw new Error('Unregistered world balance version')
  return activeConfig
}
