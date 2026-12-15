import { createRenderer, h, nextTick, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import KsButton from '../apps/client/src/components/ui/KsButton.vue'
import { formatCompactNumber, formatDuration, formatFullNumber, truncateDisplayName } from '../apps/client/src/display-format.ts'
import { nextPreviewReset } from '../apps/client/src/designer-panel.ts'
import { interpolate } from '../apps/client/src/i18n/interpolate.ts'
import { zhTW as t } from '../apps/client/src/i18n/zh-TW.ts'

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
  props: Record<string, unknown>
  children: HostNode[]
  parent?: HostNode
}
const node = (tag: string): HostNode => ({ tag, props: {}, children: [] })
const renderer = createRenderer<HostNode, HostNode>({
  createElement: node,
  createText: () => node('#text'),
  createComment: () => node('#comment'),
  setText() {},
  setElementText() {},
  patchProp: (element, key, _old, value) => { element.props[key] = value },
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
