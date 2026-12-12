import { describe, expect, it } from 'vitest'
import { MINE_PREFIX, renderLens, sanitizeLensText, wrap } from '../src/lens'
import { Transcript } from '../src/transcript'

// Fake font: every character is 10 px wide.
const measure = (s: string) => [...s].length * 10
const opts = { maxWidth: 100, maxLines: 3, showMine: false, measure }

describe('wrap', () => {
  it('wraps on spaces', () => {
    expect(wrap('aaa bbb ccc ddd', 70, measure)).toEqual(['aaa bbb', 'ccc ddd'])
  })
  it('breaks a word longer than the line', () => {
    expect(wrap('abcdefghij', 40, measure)).toEqual(['abcd', 'efgh', 'ij'])
  })
})

describe('sanitizeLensText', () => {
  it('drops Vietnamese diacritics the G2 font cannot draw', () => {
    expect(sanitizeLensText('안녕 xin chào bạn')).toBe('안녕 xin cho bn')
  })
  it('keeps Hangul, digits, ASCII and common punctuation', () => {
    expect(sanitizeLensText('얼마예요? 50,000동 · OK')).toBe('얼마예요? 50,000동 · OK')
  })
})

describe('renderLens', () => {
  it('shows the Korean translation of Vietnamese speech, never the Vietnamese', () => {
    const t = new Transcript()
    t.add('vi', 'Xin chào', '안녕하세요')
    expect(renderLens(t.view(), opts)).toBe('안녕하세요')
  })

  it('keeps Korean, English and noise off the lens', () => {
    const t = new Transcript()
    t.add('ko', '얼마예요?', 'Bao nhiêu tiền?')
    t.add('other', 'hello there', '')
    expect(renderLens(t.view(), opts)).toBe('')
  })

  it('prints my own Korean only when asked', () => {
    const t = new Transcript()
    t.add('ko', '얼마예요?', 'Bao nhiêu tiền?')
    expect(renderLens(t.view(), { ...opts, showMine: true })).toBe(`${MINE_PREFIX}얼마예요?`)
  })

  it('keeps only the newest lines', () => {
    const t = new Transcript()
    for (let i = 1; i <= 5; i++) t.add('vi', `cau ${i}`, `문장${i}`)
    expect(renderLens(t.view(), opts)).toBe('문장3\n문장4\n문장5')
  })

  it('refuses to draw a Vietnamese original that slipped into a translation', () => {
    const t = new Transcript()
    t.add('vi', 'Cảm ơn', 'Cảm ơn 감사합니다')
    expect(renderLens(t.view(), opts)).toBe('Cm n 감사합니다')
  })

  it('marks a sentence that is still being spoken with an ellipsis', () => {
    const t = new Transcript()
    t.setLive('u1', 'vi', 'Bao nhiêu', '얼마')
    expect(renderLens(t.view(), opts)).toBe('얼마 …')
    t.setLive('u1', 'vi', 'Bao nhiêu', '')
    expect(renderLens(t.view(), opts)).toBe('…')
    t.commit('u1', 'vi', 'Bao nhiêu tiền?', '얼마예요?')
    expect(renderLens(t.view(), opts)).toBe('얼마예요?')
  })
})
