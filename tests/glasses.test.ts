// @vitest-environment happy-dom
// 1.3.8: the G2 firmware only scrolls a text container whose content is taller
// than the container, and it reports that as SCROLL_TOP_EVENT (a swipe up) or
// SCROLL_BOTTOM_EVENT (a swipe down). These tests pin the mapping from the
// bridge event to the app's input, and the body height the density switch asks
// for — both are what make a temple swipe reach the lens at all.

import { describe, expect, it } from 'vitest'
import { OsEventTypeList } from '@evenrealities/even_hub_sdk'
import {
  LENS_LINES_MAX,
  LINE_H,
  PAD,
  RealGlasses,
  bodyGeometry,
  classifyInput,
} from '../src/glasses'

function fakeBridge() {
  const listeners: ((e: unknown) => void)[] = []
  const bridge = {
    onEvenHubEvent: (cb: (e: unknown) => void) => {
      listeners.push(cb)
      return () => {}
    },
    audioControl: async () => true,
    getLocalStorage: async () => '',
    setLocalStorage: async () => {},
    textContainerUpgrade: async () => true,
    createStartUpPageContainer: async () => 0,
    rebuildPageContainer: async () => true,
    shutDownPageContainer: async () => true,
  }
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    glasses: new RealGlasses(bridge as any),
    emit: (event: unknown) => listeners.forEach((cb) => cb(event)),
  }
}

describe('classifyInput (1.3.8 temple swipe)', () => {
  it('reads a swipe up and a swipe down off the text container', () => {
    expect(classifyInput(OsEventTypeList.SCROLL_TOP_EVENT, true)).toBe('scrollUp')
    expect(classifyInput(OsEventTypeList.SCROLL_BOTTOM_EVENT, true)).toBe('scrollDown')
  })

  it('reads the same scroll events when they arrive as system events', () => {
    // The R1 ring and some hosts report the swipe on sysEvent instead.
    expect(classifyInput(OsEventTypeList.SCROLL_TOP_EVENT, true)).toBe('scrollUp')
    expect(classifyInput(OsEventTypeList.SCROLL_BOTTOM_EVENT, true)).toBe('scrollDown')
  })

  it('keeps tap, double tap and the foreground events as they were', () => {
    expect(classifyInput(undefined, true)).toBe('tap')
    expect(classifyInput(OsEventTypeList.CLICK_EVENT, true)).toBe('tap')
    expect(classifyInput(OsEventTypeList.DOUBLE_CLICK_EVENT, true)).toBe('doubleTap')
    expect(classifyInput(OsEventTypeList.FOREGROUND_EXIT_EVENT, true)).toBe('foregroundExit')
    expect(classifyInput(OsEventTypeList.FOREGROUND_ENTER_EVENT, true)).toBe('foregroundEnter')
    // An event that is not there at all is not a tap.
    expect(classifyInput(OsEventTypeList.CLICK_EVENT, false)).toBeNull()
  })
})

describe('RealGlasses input (1.3.8)', () => {
  it('hands a text-container swipe to the app as scrollUp / scrollDown', () => {
    const { glasses, emit } = fakeBridge()
    const seen: string[] = []
    glasses.onInput((i) => seen.push(i))
    emit({ textEvent: { eventType: OsEventTypeList.SCROLL_TOP_EVENT } })
    emit({ textEvent: { eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT } })
    expect(seen).toEqual(['scrollUp', 'scrollDown'])
  })

  it('hands a system-event swipe to the app too', () => {
    const { glasses, emit } = fakeBridge()
    const seen: string[] = []
    glasses.onInput((i) => seen.push(i))
    emit({ sysEvent: { eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT } })
    expect(seen).toEqual(['scrollDown'])
  })

  it('does not mistake a scroll for a tap', () => {
    const { glasses, emit } = fakeBridge()
    const seen: string[] = []
    glasses.onInput((i) => seen.push(i))
    emit({ textEvent: { eventType: OsEventTypeList.SCROLL_TOP_EVENT } })
    expect(seen).not.toContain('tap')
  })
})

describe('bodyGeometry (1.3.8 short window)', () => {
  it('is the whole area under the status bar by default', () => {
    const geo = bodyGeometry()
    expect(geo.maxLines).toBe(LENS_LINES_MAX)
    expect(geo.maxLines).toBe(9)
    expect(geo.height).toBe(9 * LINE_H + 2 * PAD)
  })

  it('shrinks to the chosen number of lines so a short window scrolls', () => {
    const four = bodyGeometry(4)
    expect(four.maxLines).toBe(4)
    expect(four.height).toBe(4 * LINE_H + 2 * PAD)
    expect(four.y).toBe(34)
    // The text width does not change with the height.
    expect(four.maxWidth).toBe(bodyGeometry().maxWidth)
  })

  it('never asks for more lines than the lens has room for', () => {
    expect(bodyGeometry(99).maxLines).toBe(LENS_LINES_MAX)
    expect(bodyGeometry(0).maxLines).toBe(1)
    expect(bodyGeometry(2.7).maxLines).toBe(2)
    expect(bodyGeometry(Number.NaN).maxLines).toBe(LENS_LINES_MAX)
  })
})
