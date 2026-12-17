import { loadConfig } from '@kingdom/shared/config'

// No fallback across profiles. This runs before the HTTP listener and the first connection.
export const activeConfig = loadConfig('release')

export function configFor(version: string) {
  if (activeConfig.configVersion !== version) throw new Error('Unregistered world balance version')
  return activeConfig
}
