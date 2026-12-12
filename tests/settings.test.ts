import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, parseSettings } from '../src/settings'
import { floatToPcm16 } from '../src/glasses'
import { Transcript } from '../src/transcript'

describe('parseSettings', () => {
  it('falls back to defaults for empty or broken input', () => {
    expect(parseSettings('')).toEqual(DEFAULT_SETTINGS)
    expect(parseSettings('{not json')).toEqual(DEFAULT_SETTINGS)
  })
  it('defaults to the lens-filtering mode with an empty key', () => {
    expect(DEFAULT_SETTINGS.mode).toBe('vnOnly')
    expect(DEFAULT_SETTINGS.geminiKey).toBe('')
    expect(DEFAULT_SETTINGS.showMineOnLens).toBe(false)
  })
  it('keeps valid values and repairs invalid ones', () => {
    const s = parseSettings(JSON.stringify({ geminiKey: ' abc ', mode: 'x', micSource: 'x', speechRate: 9 }))
    expect(s.geminiKey).toBe('abc')
    expect(s.mode).toBe('vnOnly')
    expect(s.micSource).toBe('glasses')
    expect(s.speechRate).toBe(DEFAULT_SETTINGS.speechRate)
  })
})

describe('floatToPcm16', () => {
  it('encodes little-endian signed 16-bit samples', () => {
    const out = floatToPcm16(new Float32Array([0, 1, -1]))
    const v = new DataView(out.buffer)
    expect([v.getInt16(0, true), v.getInt16(2, true), v.getInt16(4, true)]).toEqual([0, 32767, -32768])
  })
})

describe('Transcript', () => {
  it('keeps the order of speaking and finds each side separately', () => {
    const t = new Transcript()
    t.add('vi', 'Xin chào', '안녕하세요')
    t.add('ko', '감사합니다', 'Cảm ơn')
    t.add('other', 'hello', '')
    expect(t.view().map((u) => u.lang)).toEqual(['vi', 'ko', 'other'])
    expect(t.lastVietnamese()?.translation).toBe('안녕하세요')
    expect(t.lastKorean()?.original).toBe('감사합니다')
  })

  it('drops results with nothing in them', () => {
    const t = new Transcript()
    expect(t.add('other', '  ', '')).toBeNull()
    expect(t.view()).toHaveLength(0)
  })

  it('caps the history', () => {
    const t = new Transcript()
    for (let i = 0; i < 250; i++) t.add('vi', `c${i}`, `문장${i}`)
    expect(t.view()).toHaveLength(200)
    expect(t.view()[0].translation).toBe('문장50')
  })
})
