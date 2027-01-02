import manifest from '@kingdom/shared/asset-manifest.json'
import type { UnitId } from '@kingdom/shared'
import type { fieldCopy } from './i18n/zh-TW'

export const unitIcons = {
  infantry: 'ui.icon.unit.infantry',
  infantry_spearman: 'ui.icon.unit.infantry-spearman',
  infantry_swordsman: 'ui.icon.unit.infantry-swordsman',
  archer: 'ui.icon.unit.archer',
  archer_crossbow: 'ui.icon.unit.archer-crossbow',
  scout: 'ui.icon.unit.scout',
  cavalry: 'ui.icon.unit.cavalry',
  cavalry_templar: 'ui.icon.unit.cavalry-templar',
  magic_monk: 'ui.icon.unit.magic-monk',
  magic_apostle: 'ui.icon.unit.magic-apostle',
  siege_catapult: 'ui.icon.unit.siege-catapult',
} as const satisfies Record<UnitId | keyof typeof fieldCopy.unit, `ui.icon.unit.${string}`>

interface IconFrame {
  x: number
  y: number
  size: number
  width: number
  height: number
}

interface AssetFile {
  path: string
  bytes: number
  sha256: string
  width?: number
  height?: number
}

interface ManifestAsset extends AssetFile {
  id: string
  anchor?: { x: number, y: number }
  frame?: IconFrame
  scene?: string
  artTier?: string
  alphaMode?: string
  variants?: AssetFile[]
}

function validFile(file: AssetFile) {
  return Number.isSafeInteger(file.bytes) && file.bytes > 0 && /^[a-f0-9]{64}$/.test(file.sha256)
}

function validUnitIcon(asset: ManifestAsset) {
  const unit = asset.id.slice('ui.icon.unit.'.length).replaceAll('-', '_')
  return Object.hasOwn(unitIcons, unit) && unitIcons[unit as keyof typeof unitIcons] === asset.id &&
    asset.scene === 'ui-units' && asset.artTier === 'production' && asset.alphaMode === 'straight' &&
    asset.width === 256 && asset.height === 256 && asset.anchor?.x === 0.5 && asset.anchor.y === 0.5 &&
    asset.frame === undefined && asset.variants === undefined && asset.path === '/assets/ui-units/unit-' + unit + '-256.webp'
}

function validTerrain({ path, scene, artTier, width, height }: ManifestAsset) {
  return scene === 'morningstar-city' && artTier === 'production' &&
    path === '/assets/production/morningstar-castle/morningstar-terrain-opening.webp' &&
    typeof width === 'number' && typeof height === 'number' &&
    Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
    width >= 1440 && width <= 2048 && width * 9 === height * 16
}

export function fileUrl(file: AssetFile) {
  return file.path + '?hash=' + file.sha256.slice(0, 12)
}

function hudVariant(asset: ManifestAsset) {
  const small = asset.variants?.[0]
  const prefix = '/assets/ui-hud/' + asset.id.replaceAll('.', '-') + '-'
  if (!asset.id.startsWith('ui.icon.') || asset.scene !== 'ui-hud' || asset.artTier !== 'production' ||
      asset.alphaMode !== 'straight' || asset.frame !== undefined ||
      asset.path !== prefix + '128.webp' || asset.width !== 128 || asset.height !== 128 ||
      asset.variants?.length !== 1 || !small || !validFile(small) || small.path !== prefix + '64.webp' ||
      small.width !== 64 || small.height !== 64) throw new Error('Invalid HUD icon: ' + asset.id)
  return fileUrl(small)
}

function validIconFrame({ x, y, size, width, height }: IconFrame) {
  return [x, y, size, width, height].every(Number.isSafeInteger) &&
    x >= 0 && y >= 0 && size > 0 && width <= 2048 && height <= 2048 &&
    x + size <= width && y + size <= height
}

type CityCatalog = typeof manifest.innerCity
type CityPage = CityCatalog['atlases'][keyof CityCatalog['atlases']]
type CityFrame = CityCatalog['frames'][keyof CityCatalog['frames']]
interface AssetPath {
  url: string
  small?: string
  painted: boolean
  frame?: IconFrame
  cityFrame?: CityFrame & { page: CityPage }
}

function addCityFrames({ atlases, frames }: CityCatalog, paths: Map<string, AssetPath>) {
  const pages = new Map<string, CityPage>(Object.entries(atlases))
  const unused = new Set(pages.keys())
  for (const [key, page] of pages) {
    const base = '/assets/production/morningstar-castle/' + key + '-atlas'
    if (!/^morningstar-[a-z0-9-]+$/.test(key) || page.scene !== 'morningstar-city' || page.artTier !== 'production' ||
        page.mipmap !== false || page.scale !== 2 || ![1, 2].includes(page.json.scale) ||
        page.path !== base + '.png' || page.json.path !== base + '.json' ||
        !validFile(page) || !validFile(page.json) || page.width * page.height * 4 !== page.vramMiB * 1024 ** 2 ||
        ![page.width, page.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2048)) {
      throw new Error('Invalid city atlas: ' + key)
    }
  }
  for (const [id, entry] of Object.entries(frames)) {
    const { atlas, x, y, width, height, anchor } = entry
    const page = pages.get(atlas)
    const pair = id.endsWith('.shadow') ? id.slice(0, -7) : id + '.shadow'
    if (!page || paths.has(id) || !/^morningstar\.building\.[a-z0-9-]+\.lv[123](?:\.shadow)?$/.test(id) ||
        !Object.hasOwn(frames, pair) || ![x, y, width, height].every(Number.isSafeInteger) ||
        x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > page.width || y + height > page.height ||
        ![anchor.x, anchor.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      throw new Error('Invalid city frame: ' + id)
    }
    unused.delete(atlas)
    paths.set(id, { url: fileUrl(page), painted: false, cityFrame: { ...entry, page } })
  }
  if (!pages.size || unused.size) throw new Error('Missing city atlas frames')
}

export function validateManifest(data: Omit<typeof manifest, 'assets' | 'worldMap'> & { assets: readonly ManifestAsset[] }) {
  if (data.schemaVersion !== 1 || data.collection !== 'morningstar-castle' ||
      data.artTier !== 'production' || !/^\d{4}-\d{2}-\d{2}$/.test(data.version) ||
      !Array.isArray(data.assets)) throw new Error('Invalid asset manifest')

  const paths = new Map<string, AssetPath>()
  const files = new Map<string, ManifestAsset>()
  for (const asset of data.assets) {
    const { id, path, bytes, sha256, frame } = asset
    const painted = id.startsWith('ui.')
    const unit = id.startsWith('ui.icon.unit.') || asset.scene === 'ui-units'
    const small = !unit && (id.startsWith('ui.icon.') || asset.scene === 'ui-hud' || asset.variants !== undefined)
      ? hudVariant(asset) : undefined
    const validPath = unit ? validUnitIcon(asset) : id === 'morningstar.terrain.opening' ? validTerrain(asset) : small !== undefined || (painted
      ? /^\/assets\/ui\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(png|webp)$/.test(path)
      : asset.scene === 'morningstar-city' && asset.artTier === 'production' && (
        (id === 'morningstar.scene.opening' && path === '/assets/production/morningstar-castle/scene-assets-opening-eight.json') ||
        (id === 'morningstar.scene.batch-one' && path === '/assets/production/morningstar-castle/scene-assets.json')))
    const previous = files.get(path)
    const sharedAtlas = frame && previous?.frame && previous.sha256 === sha256 && previous.bytes === bytes &&
      frame.width === previous.frame.width && frame.height === previous.frame.height
    if (!/^(morningstar|ui)\.[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(id) || !validPath ||
        (frame !== undefined && (!painted || !frame || !validIconFrame(frame))) ||
        paths.has(id) || (previous && !sharedAtlas) || !validFile(asset)) throw new Error('Invalid asset: ' + id)
    paths.set(id, { url: fileUrl(asset), small, painted, frame })
    files.set(path, asset)
  }
  addCityFrames(data.innerCity, paths)
  for (const required of ['morningstar.scene.opening', 'morningstar.scene.batch-one', 'morningstar.terrain.opening', ...Object.values(unitIcons)]) {
    if (!paths.has(required)) throw new Error('Missing asset: ' + required)
  }
  return paths
}

const paths = validateManifest(manifest)

export function cityFrame(id: string) {
  return paths.get(id)?.cityFrame
}

export function buildingArt(id: string) {
  return paths.get(id)?.url
}

export function resolveBuildingStageAsset(type: string, level: number, lookup = buildingArt) {
  const stage = level >= 20 ? 'lv3' : level >= 10 ? 'lv2' : 'lv1'
  const prefix = 'morningstar.building.' + type + '.'
  function pair(id: string) {
    const body = lookup(id), shadow = lookup(id + '.shadow')
    if (body && shadow) return { id, body, shadow }
  }
  return { stage, art: pair(prefix + stage) ?? (stage === 'lv1' ? undefined : pair(prefix + 'lv1')) }
}

export function assetUrl(id: string) {
  const url = paths.get(id)?.url
  if (!url) throw new Error('Unknown asset: ' + id)
  return url
}

export function resolvePaintedIcon(id: string, catalog = paths) {
  const asset = catalog.get(id)
  if (!asset?.painted) return undefined
  const { url, small, frame } = asset
  return {
    url: small ?? url,
    srcset: small ? small + ' 1x, ' + url + ' 2x' : undefined,
    style: frame ? {
      width: 100 * frame.width / frame.size + '%',
      height: 100 * frame.height / frame.size + '%',
      left: -100 * frame.x / frame.size + '%',
      top: -100 * frame.y / frame.size + '%',
    } : undefined,
  }
}
