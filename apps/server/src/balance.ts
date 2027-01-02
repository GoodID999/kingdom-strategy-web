import { loadConfig, loadEpicPack, loadLordPack } from '@kingdom/shared/config'

// No fallback across profiles. This runs before the HTTP listener and the first connection.
const release = loadConfig('release')
if (release.configVersion!=='p4-release-9de92cd902be212c') throw new Error('Unregistered release')
if (!release.growth) throw new Error('Missing growth pack')
export const epicPack = loadEpicPack()
export const lordPack = loadLordPack()
export function rankFor(level:number) {
  return lordPack.ranks.find(rank=>level>=rank.minLevel && level<=rank.maxLevel)!
}
export function levelFor(renown:bigint) {
  return lordPack.levels.findLast(row=>renown>=BigInt(row.renown))!.level
}
export const activeConfig = Object.freeze({ ...release, growth: release.growth })

export function configFor(version: string) {
  if (activeConfig.configVersion !== version) throw new Error('Unregistered world balance version')
  return activeConfig
}
