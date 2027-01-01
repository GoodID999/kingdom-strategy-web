import type { FieldDetail, MarchState } from '@kingdom/shared'
import type { BattleReportPayload } from '@kingdom/shared/combat'
import type { LordOverview } from '@kingdom/shared'
import { loadLordPack } from '@kingdom/shared/config'
import LordOverviewModal from '../apps/client/src/components/modals/LordOverviewModal.vue'
import { createGameClient, GameError, type LordApi, type WorldReader } from '../apps/client/src/api/game-client.ts'
import BattleReportModal from '../apps/client/src/components/modals/BattleReportModal.vue'
import CombatUnitPortrait from '../apps/client/src/components/modals/CombatUnitPortrait.vue'
import { assetUrl, unitIcons } from '../apps/client/src/assets.ts'
import { fieldCopy } from '../apps/client/src/i18n/zh-TW.ts'
import FieldDetailModal from '../apps/client/src/components/modals/FieldDetailModal.vue'
import { marchPosition } from '../apps/client/src/pixi/march-motion.ts'
import ShelterModal from '../apps/client/src/components/modals/ShelterModal.vue'
import type { QuestState, HeroState } from '@kingdom/shared'
import QuestRewards from '../apps/client/src/components/modals/QuestRewards.vue'
import TutorialOverlay from '../apps/client/src/components/modals/TutorialOverlay.vue'
import QuestModal from '../apps/client/src/components/modals/QuestModal.vue'
import HeroModal from '../apps/client/src/components/modals/HeroModal.vue'
import FormationModal from '../apps/client/src/components/modals/FormationModal.vue'
import PlazaModal from '../apps/client/src/components/modals/PlazaModal.vue'
import BarracksModal from '../apps/client/src/components/modals/BarracksModal.vue'
import BuildingActionModal from '../apps/client/src/components/modals/BuildingActionModal.vue'
import { loadConfig } from '@kingdom/shared/config'
import { pathToFileURL } from 'node:url'
import { createRenderer, h, nextTick, reactive, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { installCityHost, mockCityCanvas } from './city-host.ts'
import { activeCityTextures, activeWorldTextures, loadScene } from '../apps/client/src/pixi/asset-loader.ts'
import type assetManifest from '@kingdom/shared/asset-manifest.json'
import KsActionFeedback from '../apps/client/src/components/ui/KsActionFeedback.vue'
import KsButton from '../apps/client/src/components/ui/KsButton.vue'
import KsItemSlot from '../apps/client/src/components/ui/KsItemSlot.vue'
import KsNameLabel from '../apps/client/src/components/ui/KsNameLabel.vue'
import KsPanel from '../apps/client/src/components/ui/KsPanel.vue'
import KsTabs from '../apps/client/src/components/ui/KsTabs.vue'
import type { UiState } from '../apps/client/src/components/ui/ui-state.ts'
import BottomNavBar from '../apps/client/src/components/hud/BottomNavBar.vue'
import GameShell from '../apps/client/src/components/hud/GameShell.vue'
import KsProgressBar from '../apps/client/src/components/ui/KsProgressBar.vue'
import WorldMapCanvas from '../apps/client/src/components/WorldMapCanvas.vue'
import { previewMap, WorldData } from '../apps/client/src/pixi/world-map-model.ts'
import HudIcon from '../apps/client/src/components/hud/HudIcon.vue'
import CityQueues from '../apps/client/src/components/hud/CityQueues.vue'
import { createHudPreview } from '../apps/client/src/components/hud/hud-model.ts'
import { createHudClock } from '../apps/client/src/hud-clock.ts'
import { formatCompactNumber, formatDuration, formatFullNumber, truncateDisplayName } from '../apps/client/src/display-format.ts'
import { nextPreviewReset } from '../apps/client/src/designer-panel.ts'
import { interpolate } from '../apps/client/src/i18n/interpolate.ts'
import { shelterCopy, tutorialCopy, questCopy, commandCopy, militaryCopy, hudCopy, zhTW as t } from '../apps/client/src/i18n/zh-TW.ts'

vi.mock('@kingdom/shared/asset-manifest.json', async importOriginal => {
  const { default: manifest } = await importOriginal<{ default: typeof assetManifest }>()
  return {
    default: {
      ...manifest,
      assets: [...manifest.assets, {
        id: 'ui.item.test-fixture', path: '/assets/ui/test-fixture.webp', bytes: 1, sha256: 'a'.repeat(64),
      }],
    },
  }
})

it.each([
  [0, '0'], [9_999, '9,999'], [10_000, '10K'], [12_999, '12.9K'],
  [999_999, '999.9K'], [1_000_000, '1M'], [1_234_567, '1.23M'],
  [999_999_999, '999.99M'], [1_000_000_000, '1B'], [1_059_999_999, '1.05B'],
  [987_654_321_098, '987.65B'], [-12_999, '-12.9K'], [-9_999, '-9,999'],
  [9_007_199_254_740_993n, '9007199.25B'], [-987_659_999_999n, '-987.65B'],
] as const)('formats %s toward zero without rounding up', (value, expected) => {
  expect(formatCompactNumber(value)).toBe(expected)
})

it('keeps the full grouped amount precise across the safe number limit', () => {
  expect(formatFullNumber(12_999)).toBe('12,999')
  expect(formatFullNumber(-9_007_199_254_740_993n)).toBe('-9,007,199,254,740,993')
})

it('bounds names by graphemes, including the ellipsis, while preserving joined emoji and accents', () => {
  expect(truncateDisplayName('晨A👩🏽‍🚀城🇹🇼', 4)).toBe('晨A👩🏽‍🚀…')
  expect(truncateDisplayName('e\u0301🇹🇼城')).toBe('e\u0301🇹🇼城')
  expect(truncateDisplayName('e\u0301🇹🇼城池', 3)).toBe('e\u0301🇹🇼…')
  expect(truncateDisplayName('長'.repeat(32))).toBe('長'.repeat(29) + '…')
  expect(truncateDisplayName('晨星', 0)).toBe('')
})

it.each([
  [-1, '00:00:00'], [0, '00:00:00'], [3661.9, '01:01:01'],
  [86_399, '23:59:59'], [86_400, '1天 00:00:00'], [90_723, '1天 01:12:03'],
  [180_001, '2天 02:00:01'],
] as const)('formats %s elapsed seconds with a localized day template', (seconds, expected) => {
  expect(formatDuration(seconds, (days, time) => interpolate(t.ui.durationDays, { days, time }))).toBe(expected)
})

it('finds the next Taipei midnight and strictly future Friday recruitment reset', () => {
  const before = Date.parse('2026-12-18T06:59:59.999Z')
  const edge = before + 1
  expect(nextPreviewReset(before, 'daily')).toBe(Date.parse('2026-12-18T16:00:00Z'))
  expect(nextPreviewReset(before, 'recruitment')).toBe(edge)
  expect(nextPreviewReset(edge, 'recruitment')).toBe(Date.parse('2026-12-25T07:00:00Z'))
  expect(nextPreviewReset(Date.parse('2026-12-18T16:00:00Z'), 'daily')).toBe(Date.parse('2026-12-19T16:00:00Z'))
})

interface HostNode {
  tag: string
  text?: string
  props: Record<string, unknown>
  children: HostNode[]
  parent?: HostNode
  focus: () => void
  querySelector: () => null
}
const node = (tag: string, text?: string): HostNode => ({ tag, text, props: {}, children: [], focus() {}, querySelector: () => null })
const teleportBody = node('body')
const renderer = createRenderer<HostNode, HostNode>({
  createElement: tag => tag === 'canvas' && typeof document !== 'undefined'
    ? Object.assign(mockCityCanvas(), node(tag)) : node(tag),
  insertStaticContent(html, parent, anchor) {
    const element = node('#static', html)
    element.parent = parent
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, element)
    return [element, element]
  },
  createText: text => node('#text', text),
  createComment: text => node('#comment', text),
  querySelector: () => teleportBody,
  setText(element, text) { element.text = text },
  setElementText(element, text) {
    element.text = text
    element.children = []
  },
  patchProp: (element, key, _old, value) => {
    element.props[key] = value
    if (element.tag === 'option' && key === 'value') Object.assign(element, { value })
  },
  insert(element, parent, anchor) {
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
    parent.children.splice(index, 0, element)
    element.parent = parent
  },
  remove(element) {
    const parent = element.parent
    if (!parent) return
    parent.children.splice(parent.children.indexOf(element), 1)
    element.parent = undefined
  },
  parentNode: element => element.parent ?? null,
  nextSibling: element => {
    const siblings = element.parent?.children
    return siblings?.[siblings.indexOf(element) + 1] ?? null
  },
})

it('mounts KsButton and rejects same-tick repeats, loading events and disabled events', async () => {
  const loading = ref(false)
  const disabled = ref(false)
  const action = vi.fn(() => { loading.value = true })
  const root = node('root')
  const app = renderer.createApp({
    render: () => h(KsButton, { loading: loading.value, disabled: disabled.value, onClick: action }),
  })
  app.mount(root)
  try {
    const button = root.children[0]!
    const click = () => {
      const event = new Event('click', { cancelable: true })
      const handler = button.props.onClick as (event: Event) => void
      handler(event)
      return event
    }
    expect(button.tag).toBe('button')
    expect(button.props.disabled).toBe(false)
    expect(click().defaultPrevented).toBe(false)
    expect(click().defaultPrevented).toBe(true)
    await nextTick()
    expect(button.props.disabled).toBe(true)
    expect(button.props['aria-busy']).toBe(true)
    expect(click().defaultPrevented).toBe(true)
    expect(action).toHaveBeenCalledTimes(1)

    loading.value = false
    disabled.value = true
    await nextTick()
    expect(button.props.disabled).toBe(true)
    expect(click().defaultPrevented).toBe(true)
    disabled.value = false
    await nextTick()
    expect(click().defaultPrevented).toBe(false)
    expect(action).toHaveBeenCalledTimes(2)
    await nextTick()
  } finally {
    app.unmount()
  }
})

function content(element: HostNode): string {
  if (element.tag === '#comment') return ''
  return (element.text ?? '') + element.children.map(content).join('')
}

function elements(element: HostNode): HostNode[] {
  return [element, ...element.children.flatMap(elements)]
}

function byId(root: HostNode, id: string) {
  return elements(root).find(element => element.props.id === id)!
}

function byClass(root: HostNode, name: string) {
  return elements(root).filter(element => String(element.props.class).split(' ').includes(name))
}

function press(button: HostNode) {
  const click = button.props.onClick as (event: Event) => void
  click(new Event('click', { cancelable: true }))
}

function buttonWith(root: HostNode, label: string) {
  return elements(root).find(element => element.tag === 'button' && content(element).includes(label))!
}

it.each(['common', 'uncommon', 'rare', 'epic', 'legendary'] as const)('renders a %s item with a name, enhancement and quantity one', rarity => {
  const root = node('root')
  const item = { assetId: 'ui.item.helmet', fallback: 'helmet' as const, rarity, enhancement: 5, quantity: 1n }
  const app = renderer.createApp({ render: () => h(KsItemSlot, { label: t.ui.rarity[rarity], item }) })
  app.mount(root)
  try {
    const slot = byClass(root, 'ks-item-slot')[0]!
    expect(slot.props['data-rarity']).toBe(rarity)
    expect(slot.props['aria-label']).toContain(interpolate(t.ui.quantity, { value: 1 }))
    expect(byClass(slot, 'ks-item-slot__level').map(content)).toEqual(['+5'])
    expect(byClass(slot, 'ks-item-slot__quantity').map(content)).toEqual(['1'])
  } finally {
    app.unmount()
  }
})

it('uses a low-contrast silhouette for an empty slot and keeps its overlay readable', () => {
  const root = node('root')
  const app = renderer.createApp({ render: () => h(KsItemSlot, { label: t.ui.emptySlot, state: 'disabled' }) })
  app.mount(root)
  try {
    expect(root.children[0]!.props['data-rarity']).toBeUndefined()
    expect(byClass(root, 'ks-item-slot__silhouette')[0]!.props['data-icon-track']).toBe('line')
    expect(byClass(root, 'ks-item-slot__lock')).toHaveLength(1)
    expect(byClass(root, 'ks-item-slot__quantity')).toHaveLength(0)
  } finally {
    app.unmount()
  }
})

it('exposes the six-state matrix across the five reusable components', async () => {
  vi.useFakeTimers()
  const root = node('root')
  const state = ref<UiState>('default')
  const click = vi.fn()
  const app = renderer.createApp({
    render: () => h('main', [
      h(KsButton, { state: state.value, disabledReason: t.ui.insufficientGold, onClick: click }),
      h(KsTabs, { state: state.value, label: t.city, items: [{ id: 'one', label: t.city }], modelValue: 'one' }),
      h(KsPanel, { state: state.value }, () => '987,654'),
      h(KsItemSlot, { state: state.value, label: t.ui.emptySlot }),
      h(KsActionFeedback, { state: state.value }),
    ]),
  })
  app.mount(root)
  try {
    for (const next of Object.keys(t.ui.states) as UiState[]) {
      state.value = next
      await nextTick()
      const [button, tabs, panel, , feedback] = root.children[0]!.children
      expect(root.children[0]!.children.map(el => el.props['data-state'])).toEqual(Array(5).fill(next))
      const tab = buttonWith(tabs!, t.city)
      expect(tab.props['data-state']).toBe(next === 'default' ? 'selected' : next)
      expect(button!.props.disabled).toBe(next === 'submitting' || next === 'disabled')
      expect(tab.props.disabled).toBe(button!.props.disabled)
      if (button!.props.disabled) press(button!)
      expect(content(panel!)).toContain('987,654')
      expect(content(feedback!)).toContain(t.ui.states[next])
      if (next === 'disabled') {
        expect(content(button!)).toContain(t.ui.insufficientGold)
        expect(byClass(button!, 'hud-icon')[0]!.props['data-icon-track']).toBe('line')
      }
      if (next === 'submitting') {
        expect(byClass(button!, 'ks-spinner')).toHaveLength(1)
        expect(byClass(feedback!, 'ks-flow')).toHaveLength(1)
      }
    }
    expect(click).not.toHaveBeenCalled()
  } finally {
    app.unmount()
    vi.useRealTimers()
  }
})

it('keeps safe retry visible until dismissed, and only auto-hides success', async () => {
  vi.useFakeTimers()
  const root = node('root')
  const state = ref<UiState>('retryable')
  const retry = vi.fn(() => { state.value = 'submitting' })
  const dismiss = vi.fn()
  const app = renderer.createApp({
    render: () => h(KsActionFeedback, { state: state.value, onRetry: retry, onDismiss: dismiss }),
  })
  app.mount(root)
  try {
    await vi.advanceTimersByTimeAsync(60_000)
    expect(content(root)).toContain('重試不會重複扣款')
    const retryButton = buttonWith(root, t.ui.safeRetry)
    press(retryButton)
    press(retryButton)
    await nextTick()
    expect(retry).toHaveBeenCalledTimes(1)
    expect(content(root)).toContain(t.ui.states.submitting)
    state.value = 'success'
    await nextTick()
    await vi.advanceTimersByTimeAsync(2_999)
    expect(content(root)).toContain(t.ui.states.success)
    await vi.advanceTimersByTimeAsync(1)
    expect(byClass(root, 'ks-action-feedback')).toHaveLength(0)
    state.value = 'retryable'
    await nextTick()
    press(elements(root).find(el => el.props['aria-label'] === t.ui.close)!)
    await nextTick()
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(byClass(root, 'ks-action-feedback')).toHaveLength(0)
  } finally {
    app.unmount()
    vi.useRealTimers()
  }
})

it('renders a system SVG, resolves an approved painted ID, and falls back for missing or failed images', async () => {
  const root = node('root')
  const app = renderer.createApp({
    render: () => h('div', [
      h(HudIcon, { name: 'lock' }),
      h(HudIcon, { name: 'ruler', assetId: 'ui.portrait.ruler' }),
      h(HudIcon, { name: 'helmet', assetId: 'ui.item.test-fixture' }),
    ]),
  })
  app.mount(root)
  try {
    const icons = () => byClass(root, 'hud-icon')
    expect(icons().map(el => [el.tag, el.props['data-icon-track']])).toEqual([
      ['svg', 'line'], ['svg', 'painted-fallback'], ['span', 'painted'],
    ])
    const img = icons()[2]!.children[0]!
    expect(img.props.src).toBe('/assets/ui/test-fixture.webp?hash=aaaaaaaaaaaa')
    const onError = img.props.onError as (event: { currentTarget: { getAttribute: () => unknown } }) => void
    onError({ currentTarget: { getAttribute: () => img.props.src } })
    await nextTick()
    expect(icons()[2]!.props['data-icon-track']).toBe('painted-fallback')
  } finally {
    app.unmount()
  }
})

it('marks the active destination and reads reward and unread badges from shared values', () => {
  const root = node('root')
  const app = renderer.createApp({
    render: () => h(BottomNavBar, { gem: 320, active: 'reports', unreadReports: 3, rewardReady: true }),
  })
  app.mount(root)
  try {
    const reports = buttonWith(root, hudCopy.destinations.reports)
    expect(reports.props['data-state']).toBe('selected')
    expect(reports.props['aria-pressed']).toBe(true)
    expect(byClass(reports, 'unread')).toHaveLength(1)
    expect(content(reports)).toContain(interpolate(hudCopy.unreadReports, { count: 3 }))
    expect(byClass(root, 'reward')).toHaveLength(1)
    expect(elements(root).filter(el => el.props['data-icon-track'] === 'painted')).toHaveLength(9)
  } finally {
    app.unmount()
  }
})

function mountHud(count = 8) {
  const root = node('root')
  const now = ref(100_000)
  const preview = reactive(createHudPreview(now.value))
  const selected = ref(preview.cities[0]!)
  const ruler = ref(preview.ruler)
  const app = renderer.createApp({
    render: () => h(GameShell, {
      cities: preview.cities.slice(0, count), city: selected.value, ruler: ruler.value, wallet: preview.wallet, now: now.value,
      onSelect: (id: string) => { selected.value = preview.cities.find(city => city.id === id)! },
    }),
  })
  app.mount(root)
  return { root, selected, now, preview, ruler, unmount: () => app.unmount() }
}

it('switches among eight cities, updating all city resources and keeping the ruler wallet shared', async () => {
  const { root, selected, preview, unmount } = mountHud()
  try {
    const options = byClass(root, 'castle-button')
    expect(options).toHaveLength(8)
    expect(options[0]!.props.title).toContain(hudCopy.capital)
    expect(options[7]!.props.title).toContain(hudCopy.cityStatus.dormant)
    expect(options[7]!.props.title).toContain('(39, 38)')
    const gold = content(byClass(root, 'ks-resource')[0]!)
    const gems = buttonWith(root, hudCopy.destinations.shop).props.title
    expect(gems).toContain(formatFullNumber(preview.wallet.gem))
    for (const city of [...preview.cities.slice(1), preview.cities[0]!]) {
      const oldCityResources = byClass(root, 'ks-resource').slice(1, 5).map(content)
      const option = options[preview.cities.indexOf(city)]!
      press(option)
      await nextTick()
      expect(selected.value.id).toBe(city.id)
      expect(options.filter(item => item.props['aria-current'])).toEqual([option])
      const badges = byClass(root, 'ks-resource')
      expect(badges.slice(1, 5).every((badge, index) => content(badge) !== oldCityResources[index])).toBe(true)
      expect(content(badges[0]!)).toBe(gold)
      expect(buttonWith(root, hudCopy.destinations.shop).props.title).toBe(gems)
      expect(byId(root, 'game-canvas').props['aria-label']).toContain(city.name)
      expect(byClass(root, 'city-effects__slot')).toHaveLength(city.effects.length)
    }
  } finally {
    unmount()
  }
})

it('collapses and reopens queues, updates countdown from injected time and opens the healing empty state', async () => {
  const { root, now, unmount } = mountHud()
  try {
    expect(content(root)).toContain(hudCopy.idle)
    press(buttonWith(root, hudCopy.construction))
    await nextTick()
    press(buttonWith(byId(root, 'hud-queues'), hudCopy.queues.training))
    await nextTick()
    expect(content(byId(root, 'hud-queues'))).toContain('00:18:00')
    press(buttonWith(root, hudCopy.construction))
    await nextTick()
    expect(byId(root, 'hud-queues')).toBeUndefined()
    now.value += 4_000
    press(buttonWith(root, hudCopy.construction))
    await nextTick()
    expect(content(byId(root, 'hud-queues'))).toContain('00:17:56')
    press(buttonWith(byId(root, 'hud-queues'), hudCopy.queues.healing))
    await nextTick()
    expect(content(byId(root, 'hud-queues'))).toContain(hudCopy.noQueues)
  } finally {
    unmount()
  }
})

it('passes a queue intent once and blocks both actions while the hook is pending', async () => {
  const root = node('root')
  const now = 100_000
  const city = createHudPreview(now).cities[1]!
  let complete!: () => void
  const pending = new Promise<void>(resolve => { complete = resolve })
  const submitAction = vi.fn(() => pending)
  const app = renderer.createApp({ render: () => h(CityQueues, { city, now, submitAction }) })
  app.mount(root)
  try {
    expect(content(root)).toContain('00:12:00')
    press(buttonWith(root, hudCopy.construction))
    await nextTick()
    const accelerate = buttonWith(root, hudCopy.accelerate)
    const cancel = buttonWith(root, hudCopy.cancel)
    press(accelerate)
    press(cancel)
    await nextTick()
    expect(accelerate.props['aria-busy']).toBe(true)
    expect(cancel.props.disabled).toBe(true)
    expect(submitAction).toHaveBeenCalledExactlyOnceWith(city.id, city.queues.construction[0]!.id, 'accelerate')
    complete()
    await pending
    await nextTick()
    expect(cancel.props.disabled).toBe(false)
  } finally {
    app.unmount()
  }
})

it('switches the canvas between castle and world and keeps the current city', async () => {
  const { root, unmount } = mountHud()
  try {
    const canvas = byId(root, 'game-canvas')
    expect(canvas.props['data-scene']).toBe('castle')
    expect(byClass(root, 'city-shortcuts')).toHaveLength(1)
    expect(byClass(root, 'region-map')).toHaveLength(0)
    expect(content(root)).toContain(hudCopy.quickQuest.castle)
    const scenes = byClass(root, 'scenes')[0]!
    press(buttonWith(scenes, hudCopy.map))
    await nextTick()
    expect(canvas.props['data-scene']).toBe('world')
    expect(canvas.props['aria-label']).toContain(t.city)
    expect(content(root)).toContain(hudCopy.quickQuest.world)
    expect(byClass(root, 'city-shortcuts')).toHaveLength(0)
    expect(byClass(root, 'region-map')).toHaveLength(1)
    expect(elements(byClass(root, 'coordinates')[0]!).filter(n => n.tag === 'input').map(n => n.props.value))
      .toEqual(['18', '24'])
    for (const [scale, label] of Object.entries(hudCopy.mapScales)) {
      press(buttonWith(root, label))
      await nextTick()
      expect(byClass(root, 'minimap')[0]!.props['data-scale']).toBe(scale)
    }
    press(buttonWith(scenes, hudCopy.castle))
    await nextTick()
    expect(canvas.props['data-scene']).toBe('castle')
  } finally {
    unmount()
  }
})

it('renders the full-capacity state and exact resource details', () => {
  const { root, unmount } = mountHud()
  try {
    const [, wood, stone] = byClass(root, 'ks-resource')
    expect(stone?.props['data-full']).toBe(true)
    expect(content(stone!)).toContain(t.ui.full)
    expect(wood?.props.title).toContain('12,999 / 50,000')
    expect(wood?.props.title).toContain(interpolate(t.ui.resourceHourly, { hourly: 240 }))
    expect(content(wood!)).toContain('12.9K')
  } finally {
    unmount()
  }
})

it('shows the eight-character ruler name, level and numeric prestige above the bar', async () => {
  const { root, ruler, preview, unmount } = mountHud()
  try {
    const card = byClass(root, 'identity')[0]!
    const name = byClass(card, 'ruler-name')[0]!
    expect(preview.ruler.name).toHaveLength(8)
    expect(content(name)).toBe(preview.ruler.name)
    expect(content(card)).not.toContain(preview.ruler.guildName)
    expect(content(card)).not.toContain('領主')
    expect(byClass(card, 'portrait')[0]!.children[0]!.props['data-icon-track']).toBe('painted-fallback')
    expect(card.props.title).toBe(preview.ruler.name + ' · 公會：曙光公會 · 聲望 320 / 800')
    const track = byClass(card, 'ks-progress__track')[0]!
    expect(track.props).toMatchObject({ role: 'progressbar', 'aria-valuenow': 40, 'aria-valuetext': '聲望 320 / 800' })
    expect(byClass(track, 'ks-progress__fill')[0]!.props.style).toEqual({ width: '40%' })
    expect(content(byClass(card, 'ruler-level')[0]!)).toBe('Lv.1')
    expect(content(byClass(card, 'ruler-prestige')[0]!)).toBe('320/800')
    expect(content(track)).toBe('')
    ruler.value = { ...ruler.value, level: 123, name: '晨星' }
    await nextTick()
    expect(content(name)).toBe('晨星')
    expect(content(byClass(card, 'ruler-level')[0]!)).toBe('Lv.123')
  } finally {
    unmount()
  }
})

it('bounds the ruler label without splitting graphemes or truncating its tooltip', async () => {
  const { root, ruler, unmount } = mountHud()
  try {
    const card = byClass(root, 'identity')[0]!
    for (const prefix of ['城'.repeat(7), '城'.repeat(6) + '👩🏽‍🚀']) {
      const full = prefix + '城池'
      ruler.value = { ...ruler.value, name: full }
      await nextTick()
      expect(content(byClass(card, 'ruler-name')[0]!)).toBe(prefix + '…')
      expect(card.props.title).toContain(full)
    }
  } finally {
    unmount()
  }
})

it('handles zero prestige, zero thresholds, completed levels and the max-level marker', async () => {
  const { root, ruler, unmount } = mountHud()
  try {
    const summary = byClass(root, 'ruler')[0]!
    const track = byClass(summary, 'ks-progress__track')[0]!
    const fill = byClass(track, 'ks-progress__fill')[0]!
    for (const [prestige, nextPrestige, percent] of [
      [0, 800, 0], [0, 0, 0], [320, 0, 0], [800, 800, 100], [900, 800, 100], [0, null, 100],
    ] as const) {
      ruler.value = { ...ruler.value, prestige, nextPrestige }
      await nextTick()
      expect(content(byClass(summary, 'ruler-level')[0]!)).toBe('Lv.1')
      expect(content(byClass(summary, 'ruler-prestige')[0]!)).toBe(nextPrestige === null ? '滿級' : prestige + '/' + nextPrestige)
      expect(track.props['aria-valuenow']).toBe(percent)
      expect(fill.props.style).toEqual({ width: percent + '%' })
    }
    expect(track.props['aria-valuetext']).toBe('聲望 0（已達滿級）')
  } finally {
    unmount()
  }
})

it.each([1, 3, 8])('keeps exactly %i owned castles mounted across all three scenes without a dialog', async count => {
  const { root, selected, preview, unmount } = mountHud(count)
  try {
    const canvas = byId(root, 'game-canvas')
    const scenes = byClass(root, 'scenes')[0]!
    const strip = byClass(root, 'castle-strip')[0]!
    const original = selected.value
    expect(byId(root, 'hud-city-list')).toBeUndefined()
    for (const [mode, label] of [
      ['castle', hudCopy.castle], ['world', hudCopy.map], ['npc-city', hudCopy.cities],
      ['world', hudCopy.map], ['npc-city', hudCopy.cities], ['castle', hudCopy.castle],
    ] as const) {
      const button = buttonWith(scenes, label)
      press(button)
      await nextTick()
      expect(canvas.props['data-scene']).toBe(mode)
      expect(button.props['aria-pressed']).toBe(true)
      expect(selected.value).toBe(original)
      expect(byClass(root, 'castle-strip')[0]).toBe(strip)
      expect(byClass(strip, 'castle-button').map(content)).toEqual(preview.cities.slice(0, count).map(city => city.name))
      expect(byClass(root, 'construction')).toHaveLength(mode === 'castle' ? 1 : 0)
      expect(byClass(root, 'city-shortcuts')).toHaveLength(mode === 'castle' ? 1 : 0)
      expect(byClass(root, 'region-map')).toHaveLength(mode === 'world' ? 1 : 0)
      expect(byClass(teleportBody, 'ks-modal')).toHaveLength(0)
      if (mode === 'npc-city') expect(content(canvas)).toContain(hudCopy.scenes['npc-city'])
    }
  } finally {
    unmount()
  }
})

it.each(['world', 'npc-city'] as const)('returns from %s to each castle including the current and dormant city', async mode => {
  const { root, selected, preview, unmount } = mountHud()
  try {
    const canvas = byId(root, 'game-canvas')
    const entry = buttonWith(byClass(root, 'scenes')[0]!, mode === 'world' ? hudCopy.map : hudCopy.cities)
    for (const [index, city] of preview.cities.entries()) {
      press(entry)
      await nextTick()
      expect(canvas.props['data-scene']).toBe(mode)
      press(byClass(root, 'castle-button')[index]!)
      await nextTick()
      expect(canvas.props['data-scene']).toBe('castle')
      expect(selected.value.id).toBe(city.id)
      expect(byClass(root, 'ks-resource').slice(1).map(badge => badge.props.title))
        .toEqual(Object.values(city.resources).map(resource => expect.stringContaining(formatFullNumber(resource.value))))
    }
  } finally {
    unmount()
  }
})

it('derives line badges from construction occupancy with dormancy taking priority', async () => {
  const { root, selected, unmount } = mountHud()
  try {
    const buttons = byClass(root, 'castle-button')
    for (const [index, badge] of [[0, 'idle_build'], [1, 'building'], [7, 'hibernating']] as const) {
      const button = buttons[index]!
      expect(button.props.title).toContain(hudCopy.cityBadges[badge])
      expect(button.props.title).toContain(content(button))
      const [icon, status] = byClass(button, 'hud-icon')
      expect(icon!.props['data-icon-track']).toBe('painted-fallback')
      expect(icon!.props['data-asset-id']).toBe('ui.castle')
      expect(status!.props['data-icon-track']).toBe('line')
      expect(status!.parent!.props['data-badge']).toBe(badge)
    }
    const coffee = byClass(buttons[0]!, 'castle-badge')[0]!
    expect(byClass(coffee, 'hud-icon')[0]!.props['data-icon']).toBe('coffee')
    selected.value.queues.construction.push({ id: 'job', name: hudCopy.buildJob, startedAt: 0, endsAt: 120_000 })
    await nextTick()
    expect(coffee.props['data-badge']).toBe('building')
    selected.value.status = 'dormant'
    await nextTick()
    expect(coffee.props['data-badge']).toBe('hibernating')
  } finally {
    unmount()
  }
})

it('truncates the ruler display at 30 graphemes with a separate guild tag and full title', () => {
  const root = node('root')
  const name = '城'.repeat(35)
  const app = renderer.createApp({ render: () => h(KsNameLabel, { name, guildTag: 'DAWN' }) })
  app.mount(root)
  try {
    const label = byClass(root, 'ks-name')[0]!
    expect(label.props.title).toBe('[DAWN] ' + name)
    expect(content(label).endsWith('[DAWN] ' + '城'.repeat(29) + '…')).toBe(true)
  } finally {
    app.unmount()
  }
})

function mountLord() {
  const host=installCityHost()
  const pack=loadLordPack(pathToFileURL('packages/shared/src/config/generated/release/p5b2-lord-pack.json'))
  const data:LordOverview={
    level:3,rankName:pack.ranks[0]!.name,levels:pack.levels,nextRenown:180,renown:110,
    revision:1,serverNow:'2026-12-27T15:55:00Z',nextDailyResetAt:'2026-12-27T16:00:00Z',
    salary:{claimedAt:null,amount:3000,dayId:'2026-12-27',claimedToday:false},
    ranks:pack.ranks.map(r=>({...r,minSalary:pack.levels[r.minLevel-1]!.salary,maxSalary:pack.levels[r.maxLevel-1]!.salary})),
    skills:pack.skills.map(s=>({...s,level:0,maxLevel:10,bonusPct:0})),bonusPerLevel:3,allocatedPoints:0,
    freePoints:2,resetTicketCount:0,ticket:pack.ticket,
  }
  const submit=vi.fn<LordApi['submit']>()
  const api:LordApi={read:async()=>structuredClone(data),submit,sync:vi.fn()}
  const app=renderer.createApp({render:()=>h(LordOverviewModal,{api,now:0})})
  app.mount(node('root'))
  const el=(name:string)=>byClass(teleportBody,name)[0]!
  return {submit,el,data,unmount(){app.unmount();host.dispose()}}
}

it('retains the lord batch through lost responses, locks the buttons and reuses its request ID',async()=>{
  const {submit,el,data,unmount}=mountLord()
  try {
    await vi.waitFor(()=>expect(el('claim')).toBeTruthy())
    expect(byClass(teleportBody,'tab-dot')).toHaveLength(2)
    press(buttonWith(teleportBody,'領主技能'))
    await nextTick()
    expect(byClass(teleportBody,'cell')).toHaveLength(20)
    expect(content(el('effect'))).not.toContain('→')
    expect(el('reset').props.disabled).toBe(true)
    expect(content(el('reset-row'))).toContain('尚無已配技能點')
    press(buttonWith(el('stepper'),'滿'))
    await nextTick()
    expect(content(el('effect'))).toContain('Lv.2 (+6%)')
    submit.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce({})
    press(el('allocate'))
    press(el('allocate'))
    await vi.waitFor(()=>expect(el('lord-overview').props['data-state']).toBe('retryable'))
    expect(el('allocate').props.disabled).toBe(true)
    expect(submit).toHaveBeenCalledTimes(1)
    data.freePoints=0
    data.allocatedPoints=2
    data.skills[0]!.level=2
    data.skills[0]!.bonusPct=6
    press(buttonWith(teleportBody,'重試'))
    await vi.waitFor(()=>expect(el('lord-overview').props['data-state']).toBe('success'))
    expect(submit.mock.calls[0]![0]).toEqual(submit.mock.calls[1]![0])
    expect(submit.mock.calls[0]![0].allocations).toEqual([{skillId:'infantry-atk',delta:2}])
    expect(content(el('effect'))).not.toContain('→')
    expect(content(el('reset-row'))).toContain('缺重置券（商店 2,000 金幣）')
    expect(byClass(teleportBody,'tab-dot')).toHaveLength(1)
  } finally {unmount()}
  expect(byClass(teleportBody,'lord-overview')).toHaveLength(0)
})

it('refreshes an already claimed lord salary without showing the server code',async()=>{
  const {submit,el,data,unmount}=mountLord()
  try {
    await vi.waitFor(()=>expect(el('claim')).toBeTruthy())
    data.salary.claimedToday=true
    submit.mockRejectedValueOnce(new GameError('SALARY_ALREADY_CLAIMED'))
    press(el('claim'))
    await vi.waitFor(()=>expect(content(teleportBody)).toContain('今日薪俸已領取'))
    expect(el('claim').props.disabled).toBe(true)
    expect(content(teleportBody)).not.toContain('SALARY_ALREADY_CLAIMED')
    expect(byClass(teleportBody,'tab-dot')).toHaveLength(1)
  } finally {unmount()}
})

it('binds the 19 painted slots independently and keeps view controls on the line track', () => {
  const { root, unmount } = mountHud()
  try {
    const slots = [
      ['resources', 'resource', 'gold wood stone iron food pop'],
      ['main-nav', 'nav', 'shop bag quest hero barracks guild mail ranking settings'],
      ['city-shortcuts', 'hud', 'build train research'],
      ['construction', 'hud', 'queue-build'],
    ] as const
    const sources = new Set<string>()
    for (const [section, group, names] of slots) {
      const painted = elements(byClass(root, section)[0]!).filter(el => el.props['data-icon-track'] === 'painted')
      expect(painted.map(el => el.props['data-asset-id'])).toEqual(names.split(' ').map(name => 'ui.icon.' + group + '.' + name))
      for (const icon of painted) {
        const image = icon.children[0]!
        expect(image.tag).toBe('img')
        expect(image.props.src).toContain('-64.webp?hash=')
        expect(image.props.srcset).toMatch(/-64\.webp\?hash=[a-f0-9]{12} 1x, .*?-128\.webp\?hash=[a-f0-9]{12} 2x$/)
        sources.add(String(image.props.src))
      }
    }
    expect(sources.size).toBe(19)
    const tabs = byClass(byClass(root, 'scenes')[0]!, 'hud-icon')
    expect(tabs.map(tab => [tab.tag, tab.props['data-icon-track']])).toEqual(Array(3).fill(['svg', 'line']))
    const guild = byClass(byClass(root, 'main-nav')[0]!, 'ks-button')[5]!
    expect([content(guild), guild.props.title, guild.props['aria-label']]).toEqual(Array(3).fill('公會'))
  } finally {
    unmount()
  }
})

it('keeps the nine destinations in reference order and shows effects only while active', async () => {
  const { root, selected, now, preview, unmount } = mountHud()
  try {
    const nav = byClass(root, 'main-nav')[0]!
    expect(byClass(nav, 'caption').map(content)).toEqual(['商店', '背包', '任務', '英雄', '部隊', '公會', '戰報', '排行', '設定'])
    expect(byClass(root, 'effects')).toHaveLength(0)
    selected.value = preview.cities[1]!
    await nextTick()
    expect(byClass(root, 'city-effects__slot')).toHaveLength(2)
    const scenes = byClass(root, 'scenes')[0]!
    for (const label of [hudCopy.map, hudCopy.cities, hudCopy.castle]) {
      press(buttonWith(scenes, label))
      await nextTick()
      expect(byClass(root, 'construction')[0]!.props.inert).toBe(label !== hudCopy.castle)
      expect(byClass(root, 'city-effects__slot')).toHaveLength(2)
    }
    now.value += 26 * 60_000
    await nextTick()
    expect(byClass(root, 'city-effects__slot')).toHaveLength(1)
    expect(content(root)).toContain('00:22:00')
    now.value += 22 * 60_000
    await nextTick()
    expect(byClass(root, 'effects')).toHaveLength(0)
  } finally {
    unmount()
  }
})

it('projects elapsed monotonic time, applying server resync and preserving simulated advancement', () => {
  let elapsed = 12
  const clock = createHudClock(() => elapsed, 500)
  expect(clock.now()).toBe(512)
  elapsed += 100
  expect(clock.now()).toBe(612)
  clock.sync(10_000)
  clock.advance(300_000)
  elapsed += 50
  expect(clock.now()).toBe(310_050)
  clock.sync(11_000)
  expect(clock.now()).toBe(311_000)
  clock.sync(11_000, true)
  expect(clock.now()).toBe(11_000)
})

it('shows localized WebGL recovery without a canvas implementation and blocks dormant city interaction', async () => {
  const { root, unmount } = mountHud()
  try {
    await nextTick()
    expect(content(byId(root, 'game-canvas'))).toContain(t.innerCity.webgl)
    press(byClass(root, 'castle-button')[7]!)
    await nextTick()
    expect(content(byClass(root, 'city-cover')[0]!)).toContain(t.innerCity.dormant)
    expect(content(byClass(root, 'city-cover')[0]!)).toContain('(39, 38)')
    expect(elements(root).some(n => n.tag === 'canvas')).toBe(false)
  } finally {
    unmount()
  }
})

it('opens one read-only KsModal for each building, blocks drag clicks and releases each texture tier', async () => {
  const host = installCityHost()
  const { root, unmount, preview } = mountHud()
  try {
    await vi.waitFor(() => expect(activeCityTextures()).toBe(22))
    const canvas = elements(root).find(n => n.tag === 'canvas')! as unknown as EventTarget
    const move = (type: string, x: number, y: number) => canvas.dispatchEvent(
      Object.assign(new Event(type), { clientX: x, clientY: y, pointerId: 1, button: 0 }),
    )
    const original = JSON.stringify(preview)
    host.tick(0)
    host.tick(600)
    move('pointerdown', 280, 220)
    move('pointermove', 286, 220)
    move('pointerup', 286, 220)
    await nextTick()
    expect(byClass(teleportBody, 'ks-modal')).toHaveLength(0)
    const { buildings } = await loadScene(new AbortController().signal)
    for (const { id, body: { rect } } of buildings) {
      const x = rect.x + rect.width / 2
      const y = rect.y + rect.height / 2
      move('pointermove', x, y)
      expect(([0, 1, 2, 3] as const).map(tier => activeCityTextures(tier))).toEqual([1, 21, 1, 1])
      move('pointerdown', x, y)
      move('pointerup', x, y)
      await nextTick()
      const dialogs = byClass(teleportBody, 'ks-modal')
      expect(dialogs).toHaveLength(1)
      const dialog = dialogs[0]!
      expect(dialog.props['aria-modal']).toBe('true')
      const atlas = /\.(town-hall|warehouse|granary|house)\.lv1$/.test(id)
      const previewArt = byClass(dialog, 'building-preview')[0]!
      expect(previewArt.tag).toBe(atlas ? 'svg' : 'img')
      if (id === 'morningstar.building.town-hall.lv1') expect(previewArt.props.viewBox).toBe('0 0 260 238')
      for (const label of [t.buildings[id], t.innerCity.types[id], 'Lv.1', 'artTier: ' + (atlas ? 'production' : 'prototype')]) {
        expect(content(dialog)).toContain(label)
      }
      const upgrade = buttonWith(dialog, t.innerCity.upgrade)
      expect(upgrade.props.disabled).toBe(true)
      expect(upgrade.props['data-variant']).toBe('primary')
      expect(elements(upgrade).some(n => n.props['data-icon'] === 'lock')).toBe(true)
      expect(content(upgrade)).toContain(t.innerCity.locked)
      press(upgrade)
      host.tick(900)
      expect(host.render).toHaveBeenCalledTimes(2)
      press(buttonWith(dialog, t.innerCity.back))
      await nextTick()
    }
    expect(JSON.stringify(preview)).toBe(original)
  } finally {
    unmount()
    host.dispose()
  }
  expect(host.close).toHaveBeenCalledTimes(14)
  expect(activeCityTextures()).toBe(0)
})

it.each([false,true])('keeps the world asleep under details and invalidates a replaced target at the same point, live=%s', async live => {
  const host = installCityHost()
  const root = node('root')
  const refresh = ref(0)
  const home = { x: 18, y: 24 }
  const data = new WorldData(previewMap, async rect =>
    rect.x === 16 && rect.y === 24 ? [{ ...home, region_id: 'C', terrain_id: 'plain', road_ids: [], city_id: null,
      kind: 'gold', tier: 3, template_id: 'gold', target_id: 'target-' + refresh.value,
      expires_at: new Date(120_000).toISOString() }] : [])
  const city = militaryCity()
  const field = vi.fn(async (targetId: string) => ({...exampleField(),targetId}))
  const reader: WorldReader = { field, reports:vi.fn(), report:vi.fn(), prepareRead:vi.fn() }
  const app = renderer.createApp({ render: () => h(WorldMapCanvas, { home, data, refresh: refresh.value,
    now: 60_000, cities: [city], ruler: 'tester', covered: false, city, command:commandState(city.id),
    reader: live ? reader : undefined, prepare: live ? vi.fn() : undefined }) })
  app.mount(root)
  try {
    await vi.waitFor(() => expect(activeWorldTextures()).toBe(7))
    const canvas = elements(root).find(n => n.tag === 'canvas')! as unknown as EventTarget
    for (let i = 0; i < 120; i++) host.tick(i * 1000 / 120)
    expect(host.render).toHaveBeenCalledTimes(10)
    const click = async () => {
      for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(
        Object.assign(new Event(type), { clientX: 720, clientY: 405, pointerId: 1, button: 0 }))
      await nextTick()
    }
    await click()
    const modal = byClass(teleportBody, 'ks-modal')[0]!
    if (live) {
      await vi.waitFor(() => expect(byClass(modal,'field-head')).toHaveLength(1))
      expect(field.mock.calls[0]![0]).toBe('target-0')
      expect(buttonWith(modal,'攻打').props.disabled).toBe(false)
    } else {
      expect(content(modal)).toContain('target-0')
      expect(content(modal)).toContain('請連線後查看野地詳情')
      expect(field).not.toHaveBeenCalled()
    }
    expect(content(modal)).toContain('剩餘時間00:01:00')
    host.tick(1200)
    expect(host.render).toHaveBeenCalledTimes(10)
    refresh.value++
    await vi.waitFor(() => expect(byClass(teleportBody, 'ks-modal')).toHaveLength(0))
    await click()
    if (live) await vi.waitFor(() => expect(field.mock.calls.at(-1)?.[0]).toBe('target-1'))
    else expect(content(byClass(teleportBody, 'ks-modal')[0]!)).toContain('target-1')
  } finally {
    app.unmount()
    host.dispose()
  }
  expect(data.count).toBe(0)
  expect(activeWorldTextures()).toBe(0)
})

it('releases all scene textures on repeated castle, world and NPC visits and pauses the hidden map', async () => {
  const host = installCityHost()
  const { root, unmount } = mountHud()
  const scenes = byClass(root, 'scenes')[0]!
  try {
    for (let pass = 0; pass < 3; pass++) {
      await vi.waitFor(() => expect(activeCityTextures()).toBe(22))
      press(buttonWith(scenes, hudCopy.map))
      await vi.waitFor(() => expect(activeWorldTextures()).toBeGreaterThan(2))
      expect(activeCityTextures()).toBe(0)
      Object.assign(document, { hidden: true })
      document.dispatchEvent(new Event('visibilitychange'))
      host.render.mockClear()
      host.tick(1500)
      expect(host.render).not.toHaveBeenCalled()
      Object.assign(document, { hidden: false })
      document.dispatchEvent(new Event('visibilitychange'))
      host.tick(1600)
      expect(host.render).toHaveBeenCalledOnce()
      press(buttonWith(scenes, hudCopy.cities))
      await nextTick()
      expect(activeWorldTextures() + activeCityTextures()).toBe(0)
      press(buttonWith(scenes, hudCopy.castle))
    }
  } finally {
    unmount()
    host.dispose()
  }
})

it.each(['world', 'npc-city'] as const)('releases Pixi on %s and rebuilds once via CastleStrip', async mode => {
  const host = installCityHost()
  const { root, unmount } = mountHud()
  try {
    await vi.waitFor(() => expect(activeCityTextures()).toBe(22))
    const initial = elements(root).find(n => n.tag === 'canvas')
    press(buttonWith(byClass(root, 'scenes')[0]!, mode === 'world' ? hudCopy.map : hudCopy.cities))
    await nextTick()
    expect(byId(root, 'game-canvas').props['data-scene']).toBe(mode)
    expect(activeCityTextures()).toBe(0)
    expect(host.destroy).toHaveBeenCalledOnce()
    expect(host.close).toHaveBeenCalledTimes(14)
    press(byClass(root, 'castle-button')[1]!)
    await vi.waitFor(() => expect(activeCityTextures()).toBe(22))
    expect(elements(root).find(n => n.tag === 'canvas')).not.toBe(initial)
    expect(content(byClass(root, 'city-view')[0]!)).toContain(hudCopy.cityNames[0])
    press(byClass(root, 'castle-button')[7]!)
    await nextTick()
    expect(activeCityTextures()).toBe(0)
    expect(host.destroy).toHaveBeenCalledTimes(2)
    expect(host.close).toHaveBeenCalledTimes(28)
  } finally {
    unmount()
    host.dispose()
  }
})

const activeConfig = loadConfig('release', pathToFileURL('packages/shared/src/config/generated/'))
const portraitUnits = Object.keys(unitIcons) as (keyof typeof unitIcons)[]

function expectUnitPortraits(root: HostNode, ids: readonly (keyof typeof unitIcons)[]) {
  const names = { ...militaryCopy.names, ...fieldCopy.unit }
  const portraits = byClass(root, 'portrait')
  expect(portraits).toHaveLength(ids.length)
  ids.forEach((unit, index) => {
    expect(portraits[index]!.tag).toBe('img')
    expect(portraits[index]!.props).toMatchObject({ 'data-unit': unit, src: assetUrl(unitIcons[unit]),
      alt: names[unit], decoding: 'async', draggable: 'false' })
  })
}

it('renders all 11 P4 portraits as WebP and uses a labeled placeholder for unknown units', () => {
  expect([...portraitUnits].sort()).toEqual(activeConfig.combat!.units.map(u => u.id).sort())
  expect(activeConfig.rules.units.every(u => portraitUnits.includes(u.id))).toBe(true)
  const root = node('root')
  const app = renderer.createApp({ render: () => h('div', [
    ...portraitUnits.map(unit => h(CombatUnitPortrait, { unit })),
    h(CombatUnitPortrait, { unit: 'future_unit' }),
    h(CombatUnitPortrait, { unit: 'constructor' }),
  ]) })
  app.mount(root)
  try {
    expectUnitPortraits(root, portraitUnits)
    expect(byClass(root, 'portrait-fallback').map(n => [n.tag, n.props.role, n.props['aria-label']]))
      .toEqual([['span', 'img', 'future_unit'], ['span', 'img', 'constructor']])
  } finally { app.unmount() }
})

it('clips the building modal to the completed town hall frame across upgrades', async () => {
  const host = installCityHost()
  const root = node('root'), city = createHudPreview(0).cities[0]!
  const current = ref(1)
  const app = renderer.createApp({ render: () => h(BuildingActionModal, { city, now: 0, prepare: vi.fn(),
    site: { slotId: 'town-hall', type: 'town-hall', assetId: 'morningstar.building.town-hall.lv1',
      current: activeConfig.building('town-hall', current.value), target: activeConfig.building('town-hall', current.value + 1) } }) })
  try {
    app.mount(root)
    for (const [level, x, width, height] of [[9,9,260,238], [10,279,260,286], [19,279,260,286], [20,549,268,286]] as const) {
      current.value = level
      await nextTick()
      const preview = byClass(teleportBody, 'building-preview')[0]!
      expect(preview.props.viewBox).toBe([0,0,width,height].join(' '))
      const crop = preview.children[0]!
      expect(crop.props).toMatchObject({ overflow: 'hidden', width, height })
      expect(crop.children[0]!.props).toMatchObject({ x: -x, y: -9, width: 1024, height: 512 })
      expect(crop.children[0]!.props.href).toContain('morningstar-c1b-atlas.png?hash=9cd6876a89e0')
    }
  } finally {
    app.unmount()
    host.dispose()
  }
})

it.each(['seminary','plaza','arena','shelter','warehouse','granary','house'] as const)('clips %s details from the vacant plot to the last stage', async type => {
  const host = installCityHost(), city = createHudPreview(0).cities[0]!
  const level = ref(0)
  const app = renderer.createApp({ render: () => h(BuildingActionModal, { city, now: 0, prepare: vi.fn(),
    site: { slotId: 'morningstar.'+type+'.01', type, assetId: 'morningstar.building.'+type+'.lv1',
      current: level.value ? activeConfig.building(type,level.value) : undefined,
      target: level.value < 20 ? activeConfig.building(type,level.value+1) : undefined } }) })
  try {
    app.mount(node('root'))
    const rects = {
      seminary: [[545,161,170,116],[813,9,170,136],[813,155,170,134]],
      plaza: [[545,9,258,142],[9,9,258,164],[277,9,258,164]],
      arena: [[573,401,232,144],[371,229,284,162],[431,9,332,210]],
      warehouse: [[256,316,102,88],[704,180,112,96],[160,180,120,128]],
      granary: [[778,8,102,132],[510,8,126,148],[192,8,152,164]],
      house: [[488,316,90,78],[8,316,106,92],[436,180,116,108]],
      shelter: [[247,563,164,136],[691,563,208,126],[9,401,256,152]],
    }[type]
    const c2b = type === 'arena' || type === 'shelter'
    for (const [current,stage] of [[0,0],[1,0],[9,0],[10,1],[19,1],[20,2]] as const) {
      level.value = current
      await nextTick()
      const [x,y,width,height] = rects[stage]!
      const crop = byClass(teleportBody, 'building-preview')[0]!.children[0]!
      expect(crop.props).toMatchObject({ overflow: 'hidden', width, height })
      expect(crop.children[0]!.props).toMatchObject({ x: -x!, y: -y!, width: 1024, height: c2b ? 1024 : 512 })
      expect(crop.children[0]!.props.href).toContain(['warehouse','granary','house'].includes(type)
        ? 'morningstar-c2c-atlas.png?hash=b62a616dbda6' : c2b
        ? 'morningstar-c2b-atlas.png?hash=6ebc66870755' : 'morningstar-c2a-atlas.png?hash=3757891878f5')
    }
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('shows required amounts without differences and keeps the upgrade locked until ready', async () => {
  const host = installCityHost()
  const root = node('root')
  const city = reactive(createHudPreview(0).cities[0]!)
  const row = { ...activeConfig.building('lumberyard', 2), hallRequired: 2, populationRequired: 22 }
  const site = { slotId: 'morningstar.lumberyard.01', type: row.type, assetId: 'morningstar.building.lumberyard.lv1',
    buildingId: 'mill', current: activeConfig.building('lumberyard', 1), target: row }
  city.sites = [site, { slotId: 'town-hall', type: 'town-hall', assetId: 'morningstar.building.town-hall.lv1',
    current: activeConfig.building('town-hall', 1) }]
  city.population.value = 36
  city.resources.wood.value = 5
  const prepare = vi.fn()
  const app = renderer.createApp({ render: () => h(BuildingActionModal, { city, site, now: 0, prepare }) })
  app.mount(root)
  try {
    await nextTick()
    const modal = byClass(teleportBody, 'ks-modal')[0]!
    expect(content(modal)).toContain('需要政務廳 Lv.2（目前 Lv.1）')
    const costs = byClass(modal, 'costs')[0]!
    const requirements = byClass(modal, 'requirements')[0]!
    expect(elements(costs).filter(el => el.tag === 'li')).toHaveLength(4)
    expect(byClass(costs, 'hud-icon--painted').map(el => el.props['data-asset-id']))
      .toEqual(['wood', 'stone', 'iron', 'food'].map(key => 'ui.icon.resource.' + key))
    expect(byClass(costs, 'missing').map(el => content(el).trim())).toEqual(['木材 15'])
    expect(elements(costs).some(el => el.tag === 'small')).toBe(false)
    expect(content(modal)).not.toMatch(/缺|剩餘容量/)
    expect(elements(requirements).filter(el => el.tag === 'p').map(content)).toEqual([
      '! 需要政務廳 Lv.2（目前 Lv.1）', '✓ 人口門檻：需要 22', '! 需要城市人口 1',
    ])
    expect(byClass(requirements, 'missing').map(content)).toContain('! 需要城市人口 1')
    expect(content(modal)).not.toContain('升級未開放')
    const button = byClass(modal, 'confirm-work')[0]!
    press(button)
    expect(prepare).not.toHaveBeenCalled()
    expect(button.props.disabled).toBe(true)
    city.sites[1]!.current = activeConfig.building('town-hall', 2)
    city.resources.wood.value = 200
    city.population.value = 21
    await nextTick()
    expect(byClass(requirements, 'missing').map(content)).toEqual(['! 人口門檻：需要 22'])
    expect(content(requirements)).toContain('✓ 需要城市人口 1')
    expect(content(modal)).not.toMatch(/缺|剩餘容量/)
    expect(button.props.disabled).toBe(true)
    city.population.value = 22
    await nextTick()
    expect(button.props.disabled).toBe(false)
    expect(content(modal)).toContain('400')
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('confirms the paid snapshot separately, allows keeping the job and sends only one cancellation', async () => {
  const host = installCityHost()
  const city = reactive(createHudPreview(0).cities[0]!)
  const site = { slotId: 'morningstar.plaza.01', type: 'plaza' as const, assetId: 'morningstar.building.plaza.lv1',
    target: activeConfig.building('plaza', 1) }
  const work = { id: 'paid', slotId: site.slotId, startedAt: 0, endsAt: 60000, name: '城市廣場 Lv.1',
    cost: { wood: 38401, stone: 95, iron: 51, food: 1 } }
  city.queues.construction = [work]
  let resolve!: () => void
  const pending = new Promise<void>(done => { resolve = done })
  const operation = vi.fn(() => pending)
  const prepare = vi.fn(() => operation)
  const onCancelled = vi.fn(), onClose = vi.fn()
  const app = renderer.createApp({ render: () => h(BuildingActionModal, { city, site, now: 0, prepare, onCancelled, onClose }) })
  try {
    app.mount(node('root'))
    await nextTick()
    const open = async () => {
      press(buttonWith(teleportBody, '取消施工'))
      await nextTick()
      expect(byClass(teleportBody, 'ks-modal')).toHaveLength(1)
      expect(content(byClass(teleportBody, 'ks-modal__title')[0]!)).toBe('確認取消施工')
      expect(content(teleportBody)).toContain('取消施工僅會退還 50% 資源，且已耗費的施工時間不會保留。')
      const costs = byClass(teleportBody, 'costs')[0]!
      expect(elements(costs).filter(el => el.tag === 'li').map(el => content(el).trim()))
        .toEqual(['木材 19,200', '石材 47', '鐵礦 25', '糧食 0'])
      expect(prepare).not.toHaveBeenCalled()
    }
    await open()
    press(buttonWith(teleportBody, '繼續施工'))
    await nextTick()
    expect(onClose).not.toHaveBeenCalled()
    await open()
    city.queues.construction = [{ ...work, id: 'replacement' }]
    await nextTick()
    expect(content(teleportBody)).not.toContain('確認取消施工')
    await open()
    const button = buttonWith(teleportBody, '確認取消施工')
    press(button)
    press(button)
    await nextTick()
    expect(button.props.disabled).toBe(true)
    press(button)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id, { kind: 'cancel', jobId: 'replacement' })
    expect(operation).toHaveBeenCalledOnce()
    resolve()
    await pending
    await nextTick()
    expect(onCancelled).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('selects a fixed plot, locks pending input and retries the identical prepared action from the persistent bar', async () => {
  const host = installCityHost()
  const root = node('root')
  const city = createHudPreview(0).cities[0]!
  const plots = (['plaza', 'house'] as const).map((type, i) => ({
    type, assetId: 'morningstar.building.' + type + '.lv1', target: activeConfig.building(type, 1),
    slotId: 'morningstar.' + type + '.0' + (i + 1),
    manpowerCapacity: type === 'plaza' ? activeConfig.rules.plaza[0]!.capacity : undefined,
  }))
  city.sites = [...plots, { slotId: 'town-hall', type: 'town-hall', assetId: 'morningstar.building.town-hall.lv1',
    current: activeConfig.building('town-hall', 1) }]
  const selected = ref(plots[0]!)
  let reject!: (reason: Error) => void
  const pending = new Promise<void>((_, fail) => { reject = fail })
  const operation = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(undefined)
  const prepare = vi.fn(() => operation)
  const close = vi.fn()
  const app = renderer.createApp({ render: () => h(BuildingActionModal, { city, site: selected.value,
    now: 0, prepare, onClose: close, onSelect: (id: string) => { selected.value = plots.find(p => p.slotId === id)! } }) })
  app.mount(root)
  try {
    await nextTick()
    const modal = byClass(teleportBody, 'ks-modal')[0]!
    expect(content(modal)).toContain('兵源容量')
    press(buttonWith(modal, '民房'))
    await nextTick()
    expect(content(modal)).toContain('城市人口上限')
    const submit = byClass(modal, 'confirm-work')[0]!
    press(submit)
    await nextTick()
    expect(submit.props['aria-busy']).toBe(true)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id, {
      kind: 'construct', slotId: 'morningstar.house.02', buildingType: 'house',
    })
    reject(new TypeError('Network'))
    await vi.waitFor(() => expect(content(modal)).toContain(t.ui.safeRetry))
    expect(byClass(modal, 'ks-action-feedback')[0]!.props['data-state']).toBe('retryable')
    press(buttonWith(modal, t.ui.safeRetry))
    await nextTick()
    expect(operation).toHaveBeenCalledTimes(2)
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledOnce()
  } finally {
    app.unmount()
    host.dispose()
  }
})

function militaryCity() {
  const city = reactive(createHudPreview(0).cities[0]!)
  city.sites = (['plaza','barracks','town-hall','range','stable','tower'] as const).map((type, i) => ({
    type, slotId: type, assetId: 'morningstar.building.' + type + '.lv1', buildingId: i < 3 ? type : undefined,
    current: i < 3 ? activeConfig.building(type, 1) : undefined, target: activeConfig.building(type, i < 3 ? 2 : 1),
  }))
  city.military = {
    pricing: activeConfig.rules.manpower, purchased: 2, manpower: 24, capacity: 32, freeWeekly: 8,
    nextReset: '2026-12-18T07:00:00Z', units: activeConfig.rules.units.map(u => ({ ...u, standby: 0 })),
    batches: [0,1].map(i => ({ unitId: 'infantry', facility: 'barracks', cityId: city.id, jobId: String(i),
      status: i ? 'queued' : 'training', quantity: 2, durationMs: 120000,
      startsAt: new Date(i * 120000).toISOString(), finishesAt: new Date((i + 1) * 120000).toISOString() })),
  }
  return city
}

it('opens the plaza upgrade and passes its permanent ID to the construction transaction', async () => {
  const host = installCityHost()
  const city = militaryCity()
  const prepare = vi.fn(() => vi.fn().mockResolvedValue(undefined))
  const app = renderer.createApp({ render: () => h(PlazaModal, { city, site: city.sites![0]!, now: 0, gold: 9000, prepare }) })
  app.mount(node('root'))
  try {
    await nextTick()
    press(byClass(teleportBody, 'upgrade')[0]!)
    await nextTick()
    press(byClass(teleportBody, 'confirm-work')[0]!)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id, { kind: 'upgrade', buildingId: 'plaza' })
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('previews a crossing price, restores affordability after decrement and reuses the prepared purchase', async () => {
  const host = installCityHost()
  const city = militaryCity()
  const operation = vi.fn().mockRejectedValueOnce(new TypeError('Network')).mockResolvedValue(undefined)
  const prepare = vi.fn(() => operation)
  const purchased = vi.fn()
  const app = renderer.createApp({ render: () => h(PlazaModal, {
    city, site: city.sites![0]!, now: 0, gold: 650, prepare, onPurchased: purchased,
  }) })
  app.mount(node('root'))
  try {
    await nextTick()
    press(byClass(teleportBody, 'buy')[0]!)
    await nextTick()
    const confirm = byClass(teleportBody, 'confirm-buy')[0]!
    for (let i = 0; i < 3; i++) {
      press(buttonWith(teleportBody, '+'))
      await nextTick()
    }
    expect(content(byClass(teleportBody, 'danger')[0]!)).toContain('900')
    expect(confirm.props.disabled).toBe(true)
    press(buttonWith(teleportBody, '−'))
    await nextTick()
    expect(content(byClass(teleportBody, 'total')[0]!)).toContain('650')
    expect(confirm.props.disabled).toBe(false)
    press(confirm)
    await vi.waitFor(() => expect(content(teleportBody)).toContain(t.ui.safeRetry))
    press(buttonWith(teleportBody, t.ui.safeRetry))
    await vi.waitFor(() => expect(purchased).toHaveBeenCalledOnce())
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id, { kind: 'purchase-manpower', quantity: 3 })
    expect(operation).toHaveBeenCalledTimes(2)
    city.military!.purchased = 8
    await nextTick()
    expect(content(teleportBody)).toContain(militaryCopy.errors.WEEKLY_LIMIT)
    city.military!.purchased = 0
    city.military!.manpower = 32
    await nextTick()
    expect(content(teleportBody)).toContain(militaryCopy.errors.STOCK_FULL)
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('shows four facility tabs, active and waiting bars, a warning above recruit and safe retries', async () => {
  const host = installCityHost()
  const city = militaryCity()
  city.military!.manpower = 0
  const operation = vi.fn().mockRejectedValueOnce(new TypeError('Network')).mockResolvedValue(undefined)
  const prepare = vi.fn(() => operation)
  const app = renderer.createApp({ render: () => h(BarracksModal, { city, initial: 'infantry', now: 60000, prepare }) })
  app.mount(node('root'))
  try {
    await nextTick()
    const tabs = elements(teleportBody).filter(n => n.props.role === 'tab')
    expect(tabs).toHaveLength(4)
    const queue = byClass(teleportBody, 'queue')[0]!
    expectUnitPortraits(queue, ['infantry','infantry'])
    expectUnitPortraits(byClass(teleportBody, 'unit')[0]!, ['infantry'])
    expect(content(queue)).toContain('00:01:00')
    expect(content(queue)).toContain('00:02:00')
    expect(elements(queue).filter(n => n.props.role === 'progressbar').map(n => n.props['aria-valuenow'])).toEqual([50,0])
    const area = byClass(teleportBody, 'confirmation')[0]!
    expect(content(area)).toMatch(/兵源不足.*招募/)
    expect(byClass(area, 'confirm-train')[0]!.props.disabled).toBe(true)
    press(tabs[2]!)
    await nextTick()
    expect(content(teleportBody)).toContain('政務廳 Lv.6')
    expect(byClass(teleportBody, 'confirm-train')[0]!.props.disabled).toBe(true)
    city.military!.manpower = 2
    press(tabs[0]!)
    await nextTick()
    press(byClass(teleportBody, 'confirm-train')[0]!)
    await vi.waitFor(() => expect(content(teleportBody)).toContain(t.ui.safeRetry))
    press(buttonWith(teleportBody, t.ui.safeRetry))
    await nextTick()
    expect(operation).toHaveBeenCalledTimes(2)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id, { kind: 'enqueue', unitId: 'infantry', quantity: 1 })
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('routes the castle shortcut to training and notifies the next delivery once', async () => {
  const host = installCityHost()
  const root = node('root')
  const city = ref(militaryCity())
  const { ruler, wallet } = createHudPreview(0)
  const app = renderer.createApp({ render: () => h(GameShell, { city: city.value, cities: [city.value],
    now: 0, ruler, wallet, prepareBuilding: vi.fn() }, { scene: () => null }) })
  app.mount(root)
  try {
    press(buttonWith(byClass(root, 'city-shortcuts')[0]!, hudCopy.destinations.barracks))
    await nextTick()
    expect(byClass(teleportBody, 'barracks')).toHaveLength(1)
    const next = militaryCity()
    next.military!.batches.shift()
    next.military!.batches[0]!.status = 'training'
    next.military!.units[0]!.standby = 2
    city.value = next
    await nextTick()
    expect(content(teleportBody)).toContain('待命 2 名')
    expect(content(byClass(teleportBody, 'ks-toast')[0]!)).toBe(militaryCopy.delivered)
  } finally {
    app.unmount()
    host.dispose()
  }
})

function commandState(cityId: string) {
  const profile = { template: 'ORD_VANGUARD_03', level: 1, xp: 0, nextLevelXp: 120,
    talents:{attack:1180,defense:780,internal:820}, growth:1.18, growthMilli:1180, nextTalentBonus:{attack:2,defense:1,internal:2}, role: 'vanguard' as const, name: 'H1', attack: 9, defense: 6,
    administration: 6, command: 26, capacity: 26,
    skills: [{ ...activeConfig.skill('attack',1), source: 'innate' as const }, ...Array(9).fill(null)] }
  return reactive<HeroState>({
    governorXpPerHour:12,statResetScrolls:0,
    maxLevel: 60, invitations: 0, leaderlessCapacity: 8,
    roster: { snapshotId: 'daily', dayKey: '2026-12-17', bracketId: 'ORD_L1', nextReset: '2026-12-17T16:00:00Z',
      slots: Array.from({ length: 10 }, (_,i) => ({ ...profile, candidateId: String(i), gold: 8000, qualified: true })) },
    heroes: [{ ...profile, heroId: 'h', governorCityId:null, earnedFreePoints:0, freePoints:0,
      allocatedStats:{attack:0,defense:0,internal:0}, equipment: Array(8).fill(null) }],
    formations: [
      { formationId: 'a', cityId, heroId: 'h', capacity: 26, troops: { infantry: 3 }, status: 'idle' },
      { formationId: 'b', cityId, heroId: null, capacity: 8, troops: { infantry: 1 }, status: 'marching' },
    ],
  })
}

it('shows ten slots and eight sockets, previews a daily offer and retries the original hire only', async () => {
  const host = installCityHost()
  const city = militaryCity(), command = commandState(city.id), gold = ref(1000)
  const operation = vi.fn().mockRejectedValueOnce(new TypeError('Network')).mockResolvedValue(undefined)
  const prepare = vi.fn(() => operation), success = vi.fn()
  const app = renderer.createApp({ render: () => h(HeroModal, {
    city, cities: [city], now: 0, command, gold: gold.value, prepare, onSuccess: success,
  }) })
  app.mount(node('root'))
  try {
    await nextTick()
    const tabs = elements(teleportBody).filter(n => n.props.role === 'tab')
    expect(tabs[0]!.props['aria-selected']).toBe(true)
    expect(content(tabs[0]!)).toContain(commandCopy.mine)
    expect(content(teleportBody)).toContain(commandCopy.assigned)
    expect(content(teleportBody)).not.toMatch(/有效(攻擊|防禦|內政)/)
    expect(byClass(teleportBody,'role')).toHaveLength(2)
    const filters = byClass(teleportBody,'filters')[0]!
    press(buttonWith(filters,commandCopy.roles.guard))
    await nextTick()
    expect(byClass(teleportBody,'hero-row')).toHaveLength(0)
    press(buttonWith(filters,commandCopy.all))
    await nextTick()
    expect(byClass(teleportBody,'hero-row')).toHaveLength(1)
    const slots = byClass(teleportBody,'skill')
    for (const slot of slots) {
      expect(content(slot) + slot.props['aria-label']).not.toMatch(/先天|後天|初級|中級|高級/)
    }
    expect(byClass(byClass(teleportBody,'skills')[0]!,'learn')).toHaveLength(1)
    press(slots[0]!)
    await nextTick()
    const tip = content(byClass(teleportBody,'bubble')[0]!)
    expect(tip).toContain('初級攻擊術')
    expect(tip).not.toMatch(/先天|後天/)
    expect(content(teleportBody)).not.toMatch(/等級上限|\/\s*60|裝備加成|基礎屬性/)
    for (const label of ['攻擊天賦','防禦天賦','內政天賦','自由點數','洗點','分配','改名','解僱','發布','背包']) {
      expect(content(teleportBody)).toContain(label)
    }
    expect(content(teleportBody)).not.toMatch(/轉生|限史詩以上/)
    expect(byClass(teleportBody,'summary')).toHaveLength(2)
    expect(byClass(byClass(teleportBody,'talents')[0]!,'stats')).toHaveLength(1)
    const gear = byClass(teleportBody,'equipment')[0]!
    for (const name of commandCopy.parts) expect(content(gear)).not.toContain(name)
    expect(byClass(gear,'hud-icon').map(el=>el.props['data-icon'])).toEqual(Object.keys(commandCopy.partNames))
    expect(byClass(teleportBody,'stats')).toHaveLength(1)
    expect(content(teleportBody)).not.toMatch(/力量|體質|智力/)
    for (const key of ['attack','defense','administration'] as const) {
      const row = elements(byClass(teleportBody,'points')[0]!).find(el=>el.props['data-stat']===key)!
      expect(content(row).replace(/\s/g,'')).toBe(commandCopy.stats[key]+command.heroes[0]![key]+'+−')
      expect(row.children.filter(el=>el.tag==='button').map(el=>el.props['aria-label']))
        .toEqual([commandCopy.stats[key]+' +',commandCopy.stats[key]+' −'])
    }
    const controls = elements(byClass(teleportBody,'points')[0]!).filter(n => n.tag === 'button')
    expect(controls.map(content)).toEqual(['+','−','+','−','+','−','洗點','分配'])
    expect(controls.every(n => 'disabled' in n.props)).toBe(true)
    expect(byClass(teleportBody,'skill')).toHaveLength(10)
    expect(byClass(byClass(teleportBody,'equipment')[0]!,'ks-item-slot')).toHaveLength(8)
    press(tabs[1]!)
    await nextTick()
    expect(byClass(teleportBody,'candidate')).toHaveLength(10)
    expect(byClass(teleportBody,'operations')).toHaveLength(0)
    expect(byClass(teleportBody,'points')).toHaveLength(0)
    expect(content(teleportBody)).not.toMatch(/力量|體質|智力|分配|洗點|自由點數/)
    expect(elements(teleportBody).filter(el=>el.props['data-stat']).map(el=>el.props['data-stat']))
      .toEqual(['attack','defense','administration','command','capacity'])
    expect(byClass(teleportBody,'summary')).toHaveLength(2)
    expect(elements(byClass(teleportBody,'panels')[0]!).filter(n=>n.tag==='button')).toHaveLength(0)
    expect(byClass(byClass(teleportBody,'talents')[0]!,'stats')).toHaveLength(1)
    expect(byClass(teleportBody,'equipment')).toHaveLength(0)
    expect(byClass(teleportBody,'stats')).toHaveLength(1)
    expect(content(teleportBody)).not.toMatch(/等級上限|\/\s*60|裝備加成|基礎屬性/)
    expect(byClass(teleportBody,'skill')).toHaveLength(10)
    expect(content(byClass(teleportBody,'short')[0]!)).toContain('8,000')
    expect(byClass(teleportBody,'recruit')[0]!.props.disabled).toBe(true)
    press(byClass(teleportBody,'skill')[0]!)
    await nextTick()
    const preview = content(byClass(teleportBody,'bubble')[0]!)
    expect(preview).toContain('+3')
    expect(preview).not.toMatch(/先天|後天/)
    for (const name of Object.values(commandCopy.talents)) expect(content(teleportBody)).toContain(name)
    gold.value = 9000
    await nextTick()
    press(byClass(teleportBody,'recruit')[0]!)
    await vi.waitFor(() => expect(content(teleportBody)).toContain(t.ui.safeRetry))
    press(buttonWith(teleportBody,t.ui.safeRetry))
    await vi.waitFor(() => expect(success).toHaveBeenCalledWith(commandCopy.recruited))
    expect(operation).toHaveBeenCalledTimes(2)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id,{ kind: 'recruit', snapshotId: 'daily', slotIndex: 0 })
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('keeps every book and piece of equipment in delivery order with its own name and quantity', async () => {
  const {sideQuests,dailyQuests} = activeConfig.growth!
  const rewards = [...activeConfig.rules.quests,
    ...[...sideQuests,...dailyQuests].map(q => q.reward)]
  for (const reward of rewards) {
    const root = node('root')
    const app = renderer.createApp({render:() => h(QuestRewards,{reward})})
    app.mount(root)
    try {
      const items = byClass(root,'reward-item')
      expect(byClass(root,'gifts')).toHaveLength(1)
      const ids = ['gold','renown',...('books' in reward ? [...reward.equipment,...reward.books] : reward.fieldRefresh ? ['fieldRefresh'] : [])]
      expect(items.map(n=>n.props['data-reward'])).toEqual(ids)
      const count = items.reduce((sum,n) => sum + Number(content(n)),0)
      const extra = 'books' in reward ? reward.books.length + reward.equipment.length : reward.fieldRefresh ?? 0
      expect(count).toBe(reward.gold + reward.renown + extra)
      for (const item of items.slice(2)) {
        expect(content(item)).toBe('1')
        press(item)
        await nextTick()
        const label = String(item.props['aria-label'])
        expect(content(root)).toContain(label)
        expect(label).not.toMatch(/、|undefined/)
      }
    } finally { app.unmount() }
  }
})

it('points step three at the lower left main quest for tracking and quick claims', async () => {
  const root = node('root')
  const dismiss = vi.fn()
  const app = renderer.createApp({render:() => h(TutorialOverlay,{
    steps:['tutorial.city','tutorial.army','tutorial.fields'],locked:false,onDismiss:dismiss,
  })})
  app.mount(root)
  try {
    for (let i=1;i<=2;i++) {
      expect(byClass(root,'tutorial')[0]!.props['data-step']).toBe(i)
      press(buttonWith(root,tutorialCopy.next))
      await nextTick()
    }
    expect(byClass(root,'tutorial')[0]!.props['data-step']).toBe(3)
    expect(content(root)).toMatch(/左下角.*主線任務快速導引.*追蹤目標.*快速領獎/)
    press(buttonWith(root,tutorialCopy.complete))
    expect(dismiss).toHaveBeenCalledExactlyOnceWith(true)
  } finally { app.unmount() }
})

it('shows the two daily grades and disposes the server-based countdown on tab change and modal close', async () => {
  const host = installCityHost()
  const open = ref(true)
  const quests: QuestState[] = activeConfig.rules.quests.map(({id,objective,...reward}) =>
    ({id,objective,reward,status:'active'}))
  const extra = activeConfig.growth!.dailyQuests.map(({id,target,reward},i) => ({
    id,target,reward,quality: i < 2 ? 'common' as const : 'uncommon' as const,track:'daily' as const,
    progress:0,resetWindow:'2026-12-25',status:'active' as const,
  }))
  vi.useFakeTimers()
  const app = renderer.createApp({render:() => open.value ? h(QuestModal,{
    quests,extra,serverTimeMs:1000,resetAtMs:19123000,busy:false,locked:false,retry:false,error:'',
  }) : null})
  try {
    app.mount(node('root'))
    await nextTick()
    const tabs = elements(teleportBody).filter(n => n.props.role === 'tab')
    const initial = vi.getTimerCount()
    press(tabs[2]!)
    await nextTick()
    const grades = elements(teleportBody).map(n=>n.props['data-quality']).filter(Boolean)
    expect(grades).toEqual(['common','common','uncommon','uncommon'])
    expect(content(teleportBody)).not.toMatch(/台北時間|UTC\+8|台灣時間/)
    expect(content(teleportBody)).toContain('剩餘 05:18:42 重置')
    expect(vi.getTimerCount()).toBe(initial+1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(content(teleportBody)).toContain('剩餘 05:18:41 重置')
    press(tabs[0]!)
    await nextTick()
    expect(vi.getTimerCount()).toBe(initial)
    press(tabs[2]!)
    await nextTick()
    expect(vi.getTimerCount()).toBe(initial+1)
    open.value=false
    await nextTick()
    expect(vi.getTimerCount()).toBe(initial)
  } finally {
    app.unmount()
    vi.useRealTimers()
    host.dispose()
  }
})

it('locks an existing commander, confirms disband and exposes a read-only marching team', async () => {
  const host = installCityHost()
  const city = militaryCity(), command = commandState(city.id)
  const prepare = vi.fn(() => vi.fn().mockResolvedValue(undefined))
  const app = renderer.createApp({ render: () => h(FormationModal, { city, command, prepare }) })
  app.mount(node('root'))
  try {
    await nextTick()
    expect(content(teleportBody)).toContain(commandCopy.fixed)
    expect(byClass(teleportBody,'choices')).toHaveLength(0)
    press(byClass(teleportBody,'disband')[0]!)
    await nextTick()
    expect(content(teleportBody)).toContain(commandCopy.returned)
    expect(prepare).not.toHaveBeenCalled()
    press(buttonWith(teleportBody,commandCopy.cancel))
    await nextTick()
    press(byClass(teleportBody,'team')[1]!)
    await nextTick()
    expect(content(teleportBody)).toContain(commandCopy.readOnly)
    expect(byClass(teleportBody,'disband')[0]!.props.disabled).toBe(true)
    expect(byClass(teleportBody,'save-team')[0]!.props.disabled).toBe(true)
    expect(elements(teleportBody).some(n => n.tag === 'input')).toBe(false)
    press(byClass(teleportBody,'team')[0]!)
    await nextTick()
    press(byClass(teleportBody,'disband')[0]!)
    await nextTick()
    press(byClass(teleportBody,'confirm-disband')[0]!)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id,{ kind: 'disband', formationId: 'a' })
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('guards switching and closing dirty drafts, retaining the save intent through a lost response', async () => {
  const host = installCityHost()
  const city = militaryCity(), command = commandState(city.id)
  const operation = vi.fn().mockRejectedValueOnce(new TypeError('Network')).mockResolvedValue(undefined)
  const prepare = vi.fn(() => operation), close = vi.fn()
  const app = renderer.createApp({ render: () => h(FormationModal, { city, command, prepare, onClose: close }) })
  app.mount(node('root'))
  const modify = () => {
    const input = elements(teleportBody).find(n => n.tag === 'input' && n.props.type === 'number')!
    const change = input.props.onInput as (event: unknown) => void
    change({ target: { valueAsNumber: 2 } })
  }
  try {
    await nextTick()
    modify()
    await nextTick()
    press(byClass(teleportBody,'team')[1]!)
    await nextTick()
    for (const choice of [commandCopy.stay,commandCopy.discard,commandCopy.save]) expect(buttonWith(teleportBody,choice)).toBeDefined()
    press(buttonWith(teleportBody,commandCopy.stay))
    await nextTick()
    expect(byClass(teleportBody,'save-team')[0]!.props.disabled).toBe(false)
    press(byClass(teleportBody,'team')[1]!)
    await nextTick()
    press(buttonWith(teleportBody,commandCopy.discard))
    await nextTick()
    expect(prepare).not.toHaveBeenCalled()
    press(byClass(teleportBody,'team')[0]!)
    await nextTick()
    modify()
    await nextTick()
    press(byClass(teleportBody,'ks-modal__close')[0]!)
    await nextTick()
    expect(close).not.toHaveBeenCalled()
    press(buttonWith(teleportBody,commandCopy.save))
    await vi.waitFor(() => expect(content(teleportBody)).toContain(t.ui.safeRetry))
    press(buttonWith(teleportBody,t.ui.safeRetry))
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id,{ kind: 'update', formationId: 'a', troops: { infantry: 2 } })
    expect(operation).toHaveBeenCalledTimes(2)
  } finally {
    app.unmount()
    host.dispose()
  }
})

it('shows mixed treatment totals, checks stock and reuses the uncertain action across an upgrade', async () => {
  const host = installCityHost()
  const city = militaryCity()
  const site = { type: 'shelter' as const, buildingId: 's', slotId: 's', assetId: 'morningstar.building.shelter.lv1',
    current: activeConfig.building('shelter',1), target: activeConfig.building('shelter',2) }
  city.shelter = { rules: activeConfig.rules.shelter, orders: 1, expandedUntil: null, batches: [],
    units: activeConfig.rules.units.map(u => ({ ...u, wounded: 0 })) }
  city.queues.construction.push({ id: 'work', slotId: 's', name: 'upgrade', startedAt: 0, endsAt: 600000 })
  const op = vi.fn().mockRejectedValueOnce(new TypeError('Lost')).mockResolvedValue(undefined)
  const prepare = vi.fn(() => op)
  const app = renderer.createApp({ render: () => h(ShelterModal, { city,site,prepare,now:0 }) })
  app.mount(node('root'))
  try {
    const body = teleportBody
    await nextTick()
    expectUnitPortraits(byClass(body, 'wounded')[0]!, activeConfig.rules.units.map(u=>u.id))
    expect(byClass(body,'building-preview')[0]!.props.viewBox).toBe('0 0 164 136')
    expect(content(body)).toContain(shelterCopy.none)
    const heal = byClass(body,'heal')[0]!
    expect(heal.props.disabled).toBe(true)
    for (const unit of city.shelter.units) unit.wounded = 3
    await nextTick()
    for (const picker of byClass(body,'quantity').slice(0,2)) {
      press(buttonWith(picker,'+'))
      await nextTick()
    }
    expect(content(byClass(body,'costs')[0]!)).toMatch(/22.*17.*27.*14.*兵源消耗 0.*00:02:00/)
    city.resources.wood.value = 1
    await nextTick()
    expect(heal.props.disabled).toBe(true)
    city.resources.wood.value = 22
    await nextTick()
    press(heal)
    await vi.waitFor(() => expect(content(body)).toContain(t.ui.safeRetry))
    expect(heal.props.disabled).toBe(true)
    press(buttonWith(body,t.ui.safeRetry))
    await vi.waitFor(() => expect(byClass(body,'upgrade')[0]!.props.disabled).toBe(false))
    expect(op).toHaveBeenCalledTimes(2)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id,{ kind: 'heal',
      troops: { infantry: 1, archer: 1, scout: 0, cavalry: 0 } })
    city.shelter.batches.push({ jobId: 'job',cityId: city.id,slot:1,troops:{ infantry:1,archer:1 },
      startsAt: new Date(0).toISOString(),finishesAt:new Date(120000).toISOString() })
    await nextTick()
    expect(content(body)).toContain(shelterCopy.errors.TREATMENT_FULL)
    expectUnitPortraits(byClass(body,'slots')[0]!, ['infantry','archer'])
    expect(content(byClass(body,'slots')[0]!)).toContain('00:02:00')
    press(byClass(body,'upgrade')[0]!)
    await nextTick()
    press(buttonWith(body,shelterCopy.title))
    await nextTick()
    expect(byClass(body,'shelter')).toHaveLength(1)
    city.shelter.expandedUntil = new Date(720*3600000).toISOString()
    await nextTick()
    expect(byClass(body,'expand')[0]!.props.disabled).toBe(true)
    expect(content(body)).toContain(shelterCopy.errors.EXPANSION_LIMIT)
  } finally {
    app.unmount()
    host.dispose()
  }
})

it.each([true,false])('C11 shares a pending B15 grant, retry and gold dot with the panel first %s', async panel => {
  const host = installCityHost()
  const root = node('root')
  const city = militaryCity()
  const { ruler,wallet } = createHudPreview(0)
  const quests = reactive<QuestState[]>(activeConfig.rules.quests.map(({ id,objective,...reward }) =>
    ({ id,objective,reward,status: id==='B15' ? 'claimable' : 'claimed' })))
  const operation = vi.fn().mockRejectedValueOnce(new TypeError('Lost')).mockImplementation(async () => {
    quests[14]!.status = 'claimed'
  })
  const prepare = vi.fn(() => operation)
  const app = renderer.createApp({ render: () => h(GameShell, { city,cities:[city],quests,ruler,wallet,now:0,
    prepareBuilding:prepare,live:true }, { scene: () => null }) })
  app.mount(root)
  const open = async () => {
    press(buttonWith(byClass(root,'main-nav')[0]!,hudCopy.destinations.quests))
    await nextTick()
  }
  try {
    expect(byClass(root,'reward')).toHaveLength(1)
    const quick = byClass(root,'quick-quest')[0]!
    expect(quick.props['data-quest']).toBe('B15')
    if (panel) await open()
    press(panel ? byClass(teleportBody,'quest-action')[0]! : quick)
    await vi.waitFor(() => expect(content(panel ? teleportBody : root)).toContain(t.ui.safeRetry))
    expect(quick.props.disabled).toBe(true)
    if (!panel) await open()
    expect(byClass(teleportBody,'quest-action')[0]!.props.disabled).toBe(true)
    expect(byClass(root,'reward')).toHaveLength(1)
    press(buttonWith(teleportBody,t.ui.safeRetry))
    await vi.waitFor(() => expect(content(teleportBody)).toContain('15/15'))
    expect(prepare).toHaveBeenCalledExactlyOnceWith(city.id,{ kind: 'claim',questId: 'B15',
      entrySource: panel ? 'quest-panel' : 'quick-quest' })
    expect(operation).toHaveBeenCalledTimes(2)
    expect(byClass(root,'reward')).toHaveLength(0)
    expect(byClass(root,'quick-quest')).toHaveLength(0)
    expect(byClass(root,'messages')).toHaveLength(1)
    expect(content(byClass(teleportBody,'receipt')[0]!)).toBe(questCopy.status.claimed)
    press(byClass(teleportBody,'ks-modal__close')[0]!)
    await nextTick()
    await open()
    expect(content(teleportBody)).toContain(questCopy.names.dispatchAgain)
    expect(byClass(teleportBody,'reward-item').map(content)).toEqual(['200','10'])
    press(elements(teleportBody).find(n => n.props['data-quest']==='B13')!)
    await nextTick()
    expect(byClass(teleportBody,'reward-item').map(content)).toEqual(['300','20','1'])
    press(byClass(teleportBody,'reward-item')[2]!)
    await nextTick()
    expect(content(teleportBody)).toContain(questCopy.tips.fieldRefresh)
  } finally {
    app.unmount()
    host.dispose()
  }
})

function exampleField(): FieldDetail {
  const city = militaryCity()
  const command = commandState(city.id)
  return {
    targetId: 'original', kind:'gold', expiresAt:new Date(120000).toISOString(), level:1,x:3,y:4,
    guards:[{unitId:'infantry',count:8},{unitId:'infantry_spearman',count:1}],guardStyle:'defense',gold:300,
    boost:null, resources:{wood:0,food:0,iron:0,stone:0},intelVisible:true,battleId:null,
    ownerPlayerId:null,beneficiaryCityId:null,missions:['attack'],garrisons:[],
    formations:[...command.formations.map(team=>({...team,eligible:team.status==='idle'})),
      {formationId:'scouts',troops:{scout:3},cityId:city.id,heroId:null,capacity:8,status:'idle',eligible:false}],
    cities:[{cityId:city.id,onMap:true,used:0,cap:3,percentCap:40,sources:[],percent:{wood:0,stone:0,iron:0,food:0}}],
  }
}
function heldField(active: boolean, size=1) {
  const field = exampleField()
  field.kind = 'resource'
  field.gold = 0
  field.boost = {primaryResource:'wood',primaryPercent:10,secondaryResource:'food',secondaryPercent:5}
  field.missions = ['garrison']
  field.ownerPlayerId = 'self'
  field.beneficiaryCityId = field.cities[0]!.cityId
  field.cities[0]!.used = active ? 1 : 0
  field.garrisons = field.formations.slice(0,size).map(team=>{
    team.status='garrisoned'
    team.eligible=false
    return {formationId:team.formationId,boostActive:active}
  })
  return field
}
async function fieldCase(field: FieldDetail, run:(ctx: {
  click:(label:string)=>Promise<void>, prepare:ReturnType<typeof vi.fn>, operation:ReturnType<typeof vi.fn>,
  now: ReturnType<typeof ref<number>>, dialog:HostNode, confirm:()=>HostNode, success:ReturnType<typeof vi.fn>
})=>Promise<void>) {
  const host = installCityHost()
  const city = militaryCity()
  const operation = vi.fn().mockResolvedValue(undefined)
  const prepare = vi.fn(()=>operation)
  const now = ref(0), success=vi.fn()
  const app = renderer.createApp({render:()=>h(FieldDetailModal,{
    targetId:'original',expiresAt:field.expiresAt,now:now.value,clock:()=>now.value,city,cities:[city],command:commandState(city.id),
    prepare,load:async()=>field,onSuccess:success,
  })})
  app.mount(node('root'))
  try {
    await vi.waitFor(()=>expect(byClass(teleportBody,'field-head')).toHaveLength(1))
    const dialog=byClass(teleportBody,'ks-modal')[0]!
    const click = async (label:string) => { press(buttonWith(dialog,label)); await nextTick() }
    await run({dialog,click,operation,prepare,success,now,confirm:()=>byClass(dialog,'confirm-order')[0]!})
  } finally { app.unmount(); host.dispose() }
}

it('renders all 11 public guard portraits through the production manifest',async()=>{
  const field = exampleField()
  field.guards = portraitUnits.map(unitId => ({ unitId, count: 1 }))
  await fieldCase(field,async({dialog})=>{
    expect(byClass(dialog,'guard-card')).toHaveLength(11)
    expectUnitPortraits(byClass(dialog,'guards')[0]!, portraitUnits)
  })
})

it('shows public guards and dispatches one eligible main team through submitting and same-operation retry',async()=>{
  await fieldCase(exampleField(),async({dialog,click,prepare,operation,confirm,success})=>{
    expect(content(dialog)).toContain('長矛兵')
    expectUnitPortraits(byClass(dialog,'guards')[0]!, ['infantry','infantry_spearman'])
    expect(content(dialog)).toContain('防禦型')
    expect(content(dialog)).toContain('300')
    expect(content(dialog)).not.toContain('偵查')
    await click('攻打')
    const radio = elements(dialog).filter(e=>e.props.role==='radio')
    expect(radio).toHaveLength(1)
    expectUnitPortraits(radio[0]!, ['infantry'])
    expect(radio[0]!.props['data-state']).toBe('selected')
    expect(confirm().props['data-state']).toBe('default')
    let reject!: (reason: Error)=>void
    operation.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail}))
    press(confirm()); press(confirm())
    await nextTick()
    expect(confirm().props['data-state']).toBe('submitting')
    expect(operation).toHaveBeenCalledOnce()
    reject(new TypeError('lost response'))
    await vi.waitFor(()=>expect(byClass(dialog,'ks-action-feedback')[0]?.props['data-state']).toBe('retryable'))
    expect(confirm().props['data-state']).toBe('disabled')
    await click(t.ui.safeRetry)
    await vi.waitFor(()=>expect(success).toHaveBeenCalledOnce())
    expect(prepare).toHaveBeenCalledOnce()
    expect(prepare).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({
      kind:'dispatch',targetId:'original',missionType:'attack',formationId:'a',
    }))
    expect(operation).toHaveBeenCalledTimes(2)
  })
})
it.each([true,false])('keeps attack open regardless of player intel %s and disables confirmation for scouts or busy teams',async intelVisible=>{
  const field = exampleField()
  field.ownerPlayerId='another'
  field.intelVisible=intelVisible
  field.formations.shift()
  await fieldCase(field,async({dialog,click,confirm})=>{
    expect(content(dialog).includes('長矛兵')).toBe(intelVisible)
    await click('攻打')
    expect(content(dialog)).toContain('目前沒有可派遣的部隊')
    expect(confirm().props.disabled).toBe(true)
  })
})
it('blocks the original identity on expiry even when a confirmation handler was already captured',async()=>{
  await fieldCase(exampleField(),async({click,now,confirm,prepare,dialog})=>{
    await click('攻打')
    const stale=confirm()
    now.value=120000
    press(stale)
    await nextTick()
    expect(prepare).not.toHaveBeenCalled()
    expect(content(dialog)).toContain('已到期')
    expect(content(dialog)).not.toContain('補位')
    expect(confirm()).toBeUndefined()
  })
})
it.each([true,false])('explains and confirms the last withdrawal for boost active=%s',async active=>{
  await fieldCase(heldField(active),async({click,dialog,confirm,prepare,success})=>{
    await click('撤回駐軍')
    expect(content(dialog)).toContain(active?'停止增產':'增產未啟用')
    expect(content(dialog).includes('→')).toBe(active)
    press(confirm())
    expect(prepare).toHaveBeenCalledWith(expect.any(String),{kind:'withdraw',targetId:'original',formationId:'a'})
    await vi.waitFor(()=>expect(success).toHaveBeenCalledWith(expect.stringContaining(active?'已停止':'不變')))
  })
})
it('retains the selected garrison and sends only that formation',async()=>{
  await fieldCase(heldField(true,2),async({click,dialog,prepare,confirm})=>{
    await click('撤回駐軍')
    const radios=elements(dialog).filter(e=>e.props.role==='radio')
    press(radios[1]!)
    await nextTick()
    expect(radios.map(r=>r.props['aria-checked'])).toEqual([false,true])
    expect(content(dialog)).toContain('繼續駐守')
    press(confirm())
    expect(prepare).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({formationId:'b'}))
  })
})
it.each([true,false])('requires an explicit replacement source in a full city, prior active=%s',async active=>{
  const field=heldField(active)
  field.cities.push({...field.cities[0]!,cityId:'other',used:3,sources:[0,1,2].map(i=>({
    ...field.boost!,fieldTemplateId:'wood1',targetId:'replace-'+i,formationIds:['g'+i],expiresAt:field.expiresAt,
  }))})
  await fieldCase(field,async({click,dialog,confirm,prepare})=>{
    await click('切換受益城市')
    press(byClass(dialog,'choices')[0]!.children.findLast(n=>n.tag==='button')!)
    await nextTick()
    expect(content(dialog)).toContain('已滿額')
    expect(content(dialog)).toContain(active?'釋出一個名額':'不扣減名額')
    expect(confirm().props.disabled).toBe(true)
    press(byClass(dialog,'replacement')[1]!)
    await nextTick()
    expect(confirm().props.disabled).toBe(false)
    press(confirm())
    expect(prepare).toHaveBeenCalledWith(expect.any(String),{kind:'beneficiary',targetId:'original',
      beneficiaryCityId:'other',replaceTargetId:'replace-1'})
  })
})
it('locks withdrawal in combat while allowing reinforcement',async()=>{
  const field=heldField(true)
  field.battleId='battle'
  field.missions=['reinforce']
  await fieldCase(field,async({dialog})=>{
    expect(buttonWith(dialog,'撤回駐軍').props.disabled).toBe(true)
    expect(buttonWith(dialog,'增援').props.disabled).toBe(false)
    expect(content(dialog)).toContain('交戰中，無法撤退')
  })
})

it.each([true,false])('renders one report layout, replays the event stream and links matching wounded, NPC=%s',async npc=>{
  const host=installCityHost()
  const city=militaryCity()
  city.shelter={rules:activeConfig.rules.shelter,expandedUntil:null,orders:0,batches:[],
    units:activeConfig.rules.units.map(u=>({...u,wounded:u.id==='infantry'?1:0}))}
  const team: BattleReportPayload['attackers'][number] = {
    teamId:'a',lordId:'owner',cityId:city.id,hero:null,participantType:'player',shortage:false,enteredSegment:1,
    exitedSegment:1,side:'attacker',reinforcement:false,
    troops:portraitUnits.map(unitId=>({unitId,initialCount:2,survivors:1,wounded:1,dead:0})),
  }
  const data:BattleReportPayload={
    battleId:'battle',targetId:'target',configVersion:'p4',battleSeed:1,winner:'attacker',segments:1,elapsedSeconds:15,
    attackers:[team],defenders:[{...team,teamId:'d',side:'defender',participantType:npc?'npc':'player'}],
    fortificationSummary:npc?null:{assetId:'fortification-icons',wallBefore:80,wallAfter:60},
    loot:{gold:300,resources:{food:0,iron:0,stone:0,wood:0}},occupation:{status:'inactive',boosts:[]},
    replayEvents:[{type:'woundReturn',segment:1,teamId:'a',unitId:'infantry',cityId:city.id,count:1},
      {type:'outcome',segment:1,winner:'attacker',reason:'elimination'}],
  }
  const read=vi.fn(async()=>0), prepareRead=vi.fn(()=>read), recover=vi.fn()
  const unread=ref(1), root=node('root')
  const reader: WorldReader = {
    field:async()=>exampleField(),report:async()=>data,prepareRead,
    reports:async cursor=>({reports:[{reportId:cursor??'r',createdAt:new Date(10).toISOString(),targetKind:'gold',
      targetId:'target',fieldTemplateId:'goldFirst',won:true,isRead:!!cursor,perspective:'attacker'}],nextCursor:cursor?null:'r2'}),
  }
  const app=renderer.createApp({render:()=>h('div',[
    h(BottomNavBar,{gem:0,rewardReady:false,unreadReports:unread.value}),
    h(BattleReportModal,{reader,cities:[city],timezone:'Asia/Taipei',onShelter:recover,onUnread:(n:number)=>{unread.value=n}}),
  ])})
  app.mount(root)
  try {
    expect(byClass(root,'unread')).toHaveLength(1)
    await vi.waitFor(()=>expect(byClass(teleportBody,'report-team')).toHaveLength(2))
    for (const row of byClass(teleportBody,'lines')) expectUnitPortraits(row, portraitUnits)
    expect(byClass(root,'unread')).toHaveLength(0)
    expect(byClass(teleportBody,'slots').map(s=>byClass(s,'ks-item-slot').length)).toEqual([8,8])
    expect(byClass(teleportBody,'fort')).toHaveLength(npc?0:1)
    const comparison = byClass(teleportBody,'comparison')[0]!
    expect(comparison.children.filter(n=>n.tag==='div')).toHaveLength(3)
    expect(byClass(comparison,'scale').map(content)).toEqual(['22','22'])
    expect(content(comparison).match(/50%/g)).toHaveLength(2)
    expect(content(byClass(teleportBody,'loot')[0]!)).toContain('300')
    expect(byClass(teleportBody,'fortifications')[0]!.children.filter(n=>n.tag==='div')).toHaveLength(4)
    expect(byClass(teleportBody,'bonuses')).toHaveLength(0)
    const visibleChildren = (host:HostNode) => host.children.filter(n=>!n.tag.startsWith('#'))
    expect(visibleChildren(byClass(teleportBody,'report-body')[0]!).map(n=>n.tag))
      .toEqual(['header','div','div','div','article','article','footer'])
    expect(visibleChildren(byClass(teleportBody,'report-team')[0]!).map(n=>n.props.class))
      .toEqual(['commander','slots','lines'])
    expect(byClass(teleportBody,'arrow')).toHaveLength(2)
    expect(visibleChildren(byClass(teleportBody,'lines')[0]!)[0]!.props['aria-label']).toMatch(/傷兵 1.*陣亡 0/)
    expect(content(teleportBody).includes('NPC 守軍')).toBe(npc)
    press(buttonWith(teleportBody,'載入更多'))
    await vi.waitFor(()=>expect(byClass(teleportBody,'report-entry')).toHaveLength(2))
    press(byClass(teleportBody,'report-entry')[0]!)
    await nextTick()
    await vi.waitFor(()=>expect(byClass(teleportBody,'play')).toHaveLength(1))
    expect(prepareRead).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledOnce()
    vi.useFakeTimers()
    press(byClass(teleportBody,'play')[0]!)
    await vi.advanceTimersByTimeAsync(660)
    expect(content(teleportBody)).toContain('戰鬥結束')
    press(byClass(teleportBody,'recover')[0]!)
    expect(recover).toHaveBeenCalledWith(city.id)
    city.shelter!.units[0]!.wounded=0
    await nextTick()
    expect(byClass(teleportBody,'recover')).toHaveLength(0)
  } finally { vi.useRealTimers(); app.unmount(); host.dispose() }
})

it('uses the server clock inside Pixi without updating Vue or requesting new pages during movement',async()=>{
  const m:MarchState={marchId:'m',formationId:'a',cityId:'c',expectedTargetId:'original',originX:18,originY:24,targetX:22,targetY:26,
    departedAt:new Date(1000).toISOString(),arrivesAt:new Date(11000).toISOString(),status:'marching_outbound',battleDeadline:null}
  expect(marchPosition(m,0)).toEqual({x:18,y:24})
  expect(marchPosition(m,3500)).toEqual({x:19,y:24.5})
  expect(marchPosition(m,12000)).toEqual({x:22,y:26})
  const host=installCityHost()
  const query=vi.fn(async()=>[])
  const data=new WorldData(previewMap,query)
  let elapsed=1000
  const updates=vi.fn()
  const app=renderer.createApp({render:()=>h(WorldMapCanvas,{home:{x:18,y:24},data,now:1000,
    clock:()=>elapsed,marches:[m],cities:[],ruler:'self',covered:false,onVnodeUpdated:updates})})
  app.mount(node('root'))
  try {
    await vi.waitFor(()=>expect(query).toHaveBeenCalled())
    await nextTick()
    updates.mockClear()
    const loaded=query.mock.calls.length
    for (let i=0;i<120;i++) { elapsed+=8; host.tick(i*1000/120) }
    await nextTick()
    expect(host.render).toHaveBeenCalledTimes(60)
    expect(updates).not.toHaveBeenCalled()
    expect(query).toHaveBeenCalledTimes(loaded)
  } finally { app.unmount(); host.dispose() }
  expect(activeWorldTextures()).toBe(0)
})

it('announces the displayed whole percentage without rounding up an unfinished timer', () => {
  const root=node('root')
  const app=renderer.createApp({render:()=>h(KsProgressBar,{label:'timer',value:50.00016682942708})})
  app.mount(root)
  try {
    expect(content(root)).toContain('50%')
    expect(byClass(root,'ks-progress__track')[0]!.props['aria-valuenow']).toBe(50)
    expect(byClass(root,'ks-progress__fill')[0]!.props.style).toEqual({width:'50.00016682942708%'})
  } finally { app.unmount() }
})

it('keeps a single expiry notice when consecutive catch-up pages contain the same feedback',async()=>{
  const root=node('root'),city=militaryCity(),state=createHudPreview(0),feedback=ref<string[]>([])
  const app=renderer.createApp({render:()=>h(GameShell,{city,cities:[city],ruler:state.ruler,wallet:state.wallet,
    now:0,feedback:feedback.value},{scene:()=>null})})
  app.mount(root)
  try {
    for(let i=0;i<2;i++) {
      feedback.value=['expired']
      await nextTick()
    }
    expect(byClass(teleportBody,'ks-toast')).toHaveLength(1)
  } finally {app.unmount()}
})

it('disables spent field refresh, suppresses double activation and retries one prepared operation',async()=>{
  const host=installCityHost()
  const root=node('root'), city=militaryCity(), state=createHudPreview(0), count=ref(0)
  const operation=vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(undefined)
  const prepare=vi.fn(()=>operation)
  const app=renderer.createApp({render:()=>h(GameShell,{city,cities:[city],ruler:state.ruler,wallet:state.wallet,
    now:0,prepareBuilding:prepare,live:true,fieldRefresh:count.value})})
  app.mount(root)
  try {
    press(buttonWith(byClass(root,'scenes')[0]!,hudCopy.map))
    await nextTick()
    const button=byClass(root,'field-refresh')[0]!
    expect(button.props.disabled).toBe(true)
    count.value=1
    await nextTick()
    press(button); press(button)
    await vi.waitFor(()=>expect(buttonWith(root,t.ui.safeRetry)).toBeDefined())
    press(buttonWith(root,t.ui.safeRetry))
    await nextTick()
    expect(prepare).toHaveBeenCalledOnce()
    expect(prepare).toHaveBeenCalledWith(city.id,{kind:'field-refresh'})
    expect(operation).toHaveBeenCalledTimes(2)
  } finally {app.unmount();host.dispose()}
})

it.each(['marches/dispatch','world/fields/refresh','reports/r/read'])('preserves the prepared request on a network retry for %s',async path => {
  const session = { worldId:'w', playerId:'p', sessionId:'browser', expectedRevision:7 }
  const bodies: string[] = []
  const client = createGameClient({getItem:()=>JSON.stringify(session),setItem:vi.fn()},undefined,async (url,options)=>{
    expect(url).toBe('/api/'+path)
    bodies.push(String(options?.body))
    throw new TypeError('offline')
  })
  const prepared = path.startsWith('reports') ? client.prepareRead('r') :
    client.prepare('c',path.startsWith('world') ? {kind:'field-refresh'} :
      {kind:'dispatch',cityId:'c',formationId:'a',targetId:'t',missionType:'attack'})
  for (let i=0;i<2;i++) await expect(prepared(new AbortController().signal)).rejects.toThrow('offline')
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toEqual(bodies[0])
  expect(JSON.parse(bodies[0]!)).toMatchObject({expectedRevision:7,requestId:expect.stringMatching(/^[\da-f-]{36}$/)})
})
