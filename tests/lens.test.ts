import { describe, expect, it } from 'vitest'
import { getAdvW, getTextWidth } from '@evenrealities/pretext'
import {
  COMPACT_LINES,
  FULL_LINES,
  LENS_TEXT_MAX,
  MINE_PREFIX,
  REPLY_PREFIX,
  clampLensText,
  lensMaxLines,
  renderLens,
  sanitizeLatin,
  sanitizeLensText,
  sanitizeVietnamese,
  wrap,
} from '../src/lens'
import { bodyGeometry } from '../src/glasses'
import { Transcript } from '../src/transcript'

// Fake font: every character is 10 px wide.
const measure = (s: string) => [...s].length * 10
const opts = { maxWidth: 100, maxLines: 3, showMine: false, measure }
const both = { ...opts, maxWidth: 200, maxLines: 9, bilingual: true }

describe('wrap', () => {
  it('wraps on spaces', () => {
    expect(wrap('aaa bbb ccc ddd', 70, measure)).toEqual(['aaa bbb', 'ccc ddd'])
  })
  it('breaks a word longer than the line', () => {
    expect(wrap('abcdefghij', 40, measure)).toEqual(['abcd', 'efgh', 'ij'])
  })
  it('keeps every line of a long Vietnamese sentence inside the lens width', () => {
    const { maxWidth } = bodyGeometry()
    const sentence = 'Cho tôi xem cái này được không? Cái này bao nhiêu tiền, có giảm giá không?'
    const lines = wrap(sentence, maxWidth, getTextWidth)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(getTextWidth(line)).toBeLessThanOrEqual(maxWidth)
    expect(lines.join(' ')).toBe(sentence)
  })
})

describe('sanitizeLensText', () => {
  it('drops Vietnamese diacritics the Korean-only lens cannot draw', () => {
    expect(sanitizeLensText('안녕 xin chào bạn')).toBe('안녕 xin cho bn')
  })
  it('keeps Hangul, digits, ASCII and common punctuation', () => {
    expect(sanitizeLensText('얼마예요? 50,000동 · OK')).toBe('얼마예요? 50,000동 · OK')
  })
})

describe('sanitizeVietnamese', () => {
  it('keeps Vietnamese diacritics for the bilingual lens', () => {
    expect(sanitizeVietnamese('Cảm ơn bạn, đắt quá!')).toBe('Cảm ơn bạn, đắt quá!')
    expect(sanitizeVietnamese('Tiếng Việt có dấu')).toBe('Tiếng Việt có dấu')
    // Every Vietnamese letter survives, including the ones only Vietnamese uses.
    expect(sanitizeVietnamese('ĂăÂâ Đđ Êê Ôô Ơơ Ưư Ạạ Ếế Ữữ ỹ')).toBe('ĂăÂâ Đđ Êê Ôô Ơơ Ưư Ạạ Ếế Ữữ ỹ')
  })
  it('still drops scripts the G2 font has no glyph for', () => {
    expect(sanitizeVietnamese('สวัสดี Bao nhiêu')).toBe('Bao nhiêu')
    expect(sanitizeVietnamese('谢谢 감사')).toBe('감사')
    expect(sanitizeVietnamese('Xin chào 😀')).toBe('Xin chào')
  })
  it('measures with the real lens font: Vietnamese has a glyph, Thai does not', () => {
    // This is why the two sanitizers differ: the firmware font carries the
    // Vietnamese letters and has no advance width at all for Thai.
    for (const ch of 'ĂĐơƯạếữỹ') expect(getAdvW(ch.codePointAt(0)!)).toBeGreaterThan(0)
    expect(getAdvW('ส'.codePointAt(0)!)).toBe(0)
    expect(getTextWidth('Đắt quá, giảm giá đi')).toBeGreaterThan(0)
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

  it('puts the Vietnamese original first when asked for both', () => {
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    expect(renderLens(t.view(), both)).toBe('Bao nhiêu tiền?\n얼마예요?')
  })

  it('reverses the order when the wearer picks Korean first', () => {
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    expect(renderLens(t.view(), { ...both, order: 'ko-vi' })).toBe('얼마예요?\nBao nhiêu tiền?')
  })

  it('keeps the ellipsis on the translation line only', () => {
    const t = new Transcript()
    t.setLive('u1', 'vi', 'Bao nhiêu', '얼마')
    expect(renderLens(t.view(), both)).toBe('Bao nhiêu\n얼마 …')
    t.setLive('u1', 'vi', 'Bao nhiêu', '')
    expect(renderLens(t.view(), both)).toBe('Bao nhiêu')
    t.commit('u1', 'vi', 'Bao nhiêu tiền?', '얼마예요?')
    expect(renderLens(t.view(), both)).toBe('Bao nhiêu tiền?\n얼마예요?')
  })

  it('shows my Korean with its Vietnamese when both are on the lens', () => {
    const t = new Transcript()
    t.add('ko', '얼마예요?', 'Bao nhiêu tiền?')
    expect(renderLens(t.view(), { ...both, showMine: true })).toBe(
      `Bao nhiêu tiền?\n${MINE_PREFIX}얼마예요?`,
    )
    expect(renderLens(t.view(), { ...both, showMine: true, order: 'ko-vi' })).toBe(
      `${MINE_PREFIX}얼마예요?\nBao nhiêu tiền?`,
    )
    // Off: my Korean never reaches the lens, even with both languages on.
    expect(renderLens(t.view(), both)).toBe('')
  })

  it('keeps noise off the lens in bilingual mode too', () => {
    const t = new Transcript()
    t.add('other', 'hello there', '')
    expect(renderLens(t.view(), both)).toBe('')
  })

  it('shows the newest utterances when two lines each do not fit', () => {
    const t = new Transcript()
    for (let i = 1; i <= 4; i++) t.add('vi', `cau ${i}`, `문장${i}`)
    // Four utterances = eight lines, the lens keeps the last three.
    expect(renderLens(t.view(), { ...both, maxLines: 3 })).toBe('문장3\ncau 4\n문장4')
  })
})

describe('lens density (1.3.5)', () => {
  it('gives the compact lens four lines and the full one nine', () => {
    expect(COMPACT_LINES).toBe(4)
    expect(FULL_LINES).toBe(9)
    expect(lensMaxLines('compact', 9)).toBe(4)
    expect(lensMaxLines('full', 9)).toBe(9)
    // An install that saved nothing, or something odd, is compact.
    expect(lensMaxLines(undefined, 9)).toBe(4)
    expect(lensMaxLines('huge', 9)).toBe(4)
    // Never more than the body area can actually draw.
    expect(lensMaxLines('full', 3)).toBe(3)
    expect(lensMaxLines('compact', 0)).toBe(1)
  })

  it('keeps only the newest sentences in the compact window', () => {
    const t = new Transcript()
    for (let i = 1; i <= 5; i++) t.add('vi', `cau ${i}`, `문장${i}`)
    expect(renderLens(t.view(), { ...opts, maxLines: lensMaxLines('compact', 9) })).toBe(
      '문장2\n문장3\n문장4\n문장5',
    )
    // Two lines per sentence with both languages: the newest two sentences.
    const both2 = new Transcript()
    for (let i = 1; i <= 3; i++) both2.add('vi', `Bao nhiêu ${i}`, `얼마예요 ${i}?`)
    expect(renderLens(both2.view(), { ...both, maxLines: lensMaxLines('compact', 9) })).toBe(
      'Bao nhiêu 2\n얼마예요 2?\nBao nhiêu 3\n얼마예요 3?',
    )
  })

  it('adds one reply line at the bottom when replies are on', () => {
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    const out = renderLens(t.view(), {
      ...both,
      reply: { text: 'Cảm ơn', pron: '깜 언' },
    })
    expect(out).toBe(`Bao nhiêu tiền?\n얼마예요?\n${REPLY_PREFIX}Cảm ơn (깜 언)`)
  })

  it('sends only the 한글 발음 when the reply script cannot be drawn', () => {
    const t = new Transcript()
    t.add('ru', 'Сколько?', '얼마예요?')
    const out = renderLens(t.view(), {
      ...both,
      targetLang: 'ru',
      reply: { text: 'Спасибо', pron: '스빠시바' },
    })
    expect(out).toBe(`얼마예요?\n${REPLY_PREFIX}스빠시바`)
  })

  it('drops the reply line when nothing of it can be drawn', () => {
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    expect(renderLens(t.view(), { ...both, reply: { text: '', pron: '' } })).toBe(
      'Bao nhiêu tiền?\n얼마예요?',
    )
    expect(renderLens(t.view(), { ...both, reply: null })).toBe('Bao nhiêu tiền?\n얼마예요?')
  })
})

describe('scrollable lens (1.3.8)', () => {
  // The G2 draws a text container from its first line and scrolls whatever is
  // below the container, so the body carries the recent conversation with the
  // newest sentence first and the past underneath it.
  const scroll = { ...opts, maxChars: LENS_TEXT_MAX }
  const scrollBoth = { ...both, maxChars: LENS_TEXT_MAX }

  it('keeps the newest sentence on the first line, the past below it', () => {
    const t = new Transcript()
    for (let i = 1; i <= 5; i++) t.add('vi', `cau ${i}`, `문장${i}`)
    expect(renderLens(t.view(), scroll)).toBe('문장5\n문장4\n문장3\n문장2\n문장1')
  })

  it('keeps a bilingual pair together when it turns the body around', () => {
    const t = new Transcript()
    for (let i = 1; i <= 3; i++) t.add('vi', `Bao nhiêu ${i}`, `얼마예요 ${i}?`)
    // Newest pair first, each pair still 원문 위 · 한국어 아래.
    expect(renderLens(t.view(), scrollBoth)).toBe(
      'Bao nhiêu 3\n얼마예요 3?\nBao nhiêu 2\n얼마예요 2?\nBao nhiêu 1\n얼마예요 1?',
    )
  })

  it('drops the oldest sentence whole once the character budget is used up', () => {
    const t = new Transcript()
    for (let i = 1; i <= 8; i++) t.add('vi', `cau ${i}`, `문장${i}`)
    // Eight 3-character sentences with newlines: five of them fit in 20.
    expect(renderLens(t.view(), { ...scroll, maxChars: 20 })).toBe(
      '문장8\n문장7\n문장6\n문장5\n문장4',
    )
    // Never half a sentence at the bottom: the next one is left out entirely.
    expect(renderLens(t.view(), { ...scroll, maxChars: 20 })).not.toContain('문장3')
  })

  it('keeps the newest sentence even when it alone fills the budget', () => {
    const t = new Transcript()
    t.add('vi', 'cau cu', '지난 말')
    t.setLive('u2', 'vi', 'Bao nhiêu', '아주 긴 문장이라서 예산을 혼자 다 씁니다')
    const body = renderLens(t.view(), { ...scroll, maxChars: 20 })
    expect(body.startsWith('아주 긴 문장')).toBe(true)
    // The sentence being spoken wins the budget over everything already said.
    expect(body).not.toContain('지난 말')
  })

  it('keeps the whole body within the TextContainer limit', () => {
    const t = new Transcript()
    // A photo translation can be far longer than one screen.
    t.add('vi', '', '가'.repeat(1200))
    const body = renderLens(t.view(), scroll)
    expect(LENS_TEXT_MAX).toBe(950)
    expect(body.length).toBeLessThanOrEqual(LENS_TEXT_MAX)
    expect(body.endsWith('…')).toBe(true)
    // The cut takes the oldest tail, never the newest line.
    expect(body.startsWith('가'.repeat(10))).toBe(true)
  })

  it('carries a long photo translation whole, top down, so it can be scrolled', () => {
    const t = new Transcript()
    const korean = Array.from({ length: 30 }, (_, i) => `메뉴${i + 1}`).join('\n')
    t.add('vi', '', korean)
    const body = renderLens(t.view(), scroll)
    const lines = body.split('\n')
    expect(lines).toHaveLength(30)
    expect(lines[0]).toBe('메뉴1')
    expect(lines[29]).toBe('메뉴30')
    // Far taller than the 9-line lens: that overflow is what the firmware scrolls.
    expect(lines.length).toBeGreaterThan(FULL_LINES)
  })

  it('puts the reply hint under the newest sentence, where the eye is', () => {
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    t.add('vi', 'Đắt quá', '너무 비싸요')
    const body = renderLens(t.view(), { ...scrollBoth, reply: { text: 'Cảm ơn', pron: '깜 언' } })
    expect(body.split('\n')[2]).toBe(`${REPLY_PREFIX}Cảm ơn (깜 언)`)
  })

  it('still marks a sentence that is only being spoken', () => {
    const t = new Transcript()
    t.setLive('u1', 'vi', 'Bao nhiêu', '')
    expect(renderLens(t.view(), scroll)).toBe('…')
    t.commit('u1', 'vi', 'Bao nhiêu tiền?', '얼마예요?')
    expect(renderLens(t.view(), scroll)).toBe('얼마예요?')
  })

  it('behaves as the short lens when no history is asked for', () => {
    const t = new Transcript()
    for (let i = 1; i <= 5; i++) t.add('vi', `cau ${i}`, `문장${i}`)
    // maxChars 0 / absent is the pre-1.3.8 window: newest lines, reading order.
    expect(renderLens(t.view(), { ...opts, maxChars: 0 })).toBe('문장3\n문장4\n문장5')
    expect(renderLens(t.view(), opts)).toBe('문장3\n문장4\n문장5')
  })
})

describe('clampLensText (1.3.8)', () => {
  it('leaves a body that fits the limit alone', () => {
    expect(clampLensText('문장1\n문장2')).toBe('문장1\n문장2')
    expect(clampLensText('가'.repeat(950))).toHaveLength(950)
  })

  it('cuts at a line break and marks the cut', () => {
    const text = Array.from({ length: 200 }, () => '가나다라마').join('\n')
    const out = clampLensText(text, 100)
    expect(out.length).toBeLessThanOrEqual(100)
    expect(out.endsWith('…')).toBe(true)
    const lines = out.split('\n')
    // Every line but the last is complete; the last one carries the mark.
    for (const line of lines.slice(0, -1)) expect(line).toBe('가나다라마')
    expect(lines[lines.length - 1]).toBe('가나다라마…')
  })

  it('cuts a single over-long line by character', () => {
    const out = clampLensText('가'.repeat(300), 100)
    expect(out).toBe(`${'가'.repeat(99)}…`)
  })
})

describe('lens with another language selected (1.3.4)', () => {
  it('puts a Latin-script original on the lens with its Korean', () => {
    const t = new Transcript()
    t.add('de', 'Was kostet das?', '얼마예요?')
    expect(renderLens(t.view(), { ...both, targetLang: 'de' })).toBe('Was kostet das?\n얼마예요?')
    expect(renderLens(t.view(), { ...both, targetLang: 'de', order: 'ko-vi' })).toBe(
      '얼마예요?\nWas kostet das?',
    )
    // Turkish, Polish and Romanian letters are on the font too.
    const tr = new Transcript()
    tr.add('tr', 'Şeker ne kadar?', '설탕 얼마예요?')
    expect(renderLens(tr.view(), { ...both, targetLang: 'tr' })).toBe('Şeker ne kadar?\n설탕 얼마예요?')
  })

  it('keeps a script the G2 font lacks off the lens, showing clean Korean only', () => {
    for (const [code, original] of [
      ['ru', 'Сколько это стоит?'],
      ['uk', 'Скільки це коштує?'],
      ['ar', 'كم السعر؟'],
      ['th', 'ราคาเท่าไหร่'],
      ['ja', 'いくらですか'],
      ['zh', '这个多少钱'],
      ['el', 'Πόσο κάνει;'],
      ['hi', 'यह कितने का है'],
    ] as const) {
      const t = new Transcript()
      t.add(code, original, '얼마예요?')
      // Bilingual is on, but the original must not turn into boxes on the lens.
      expect(renderLens(t.view(), { ...both, targetLang: code })).toBe('얼마예요?')
    }
  })

  it('keeps only the Korean line while the foreign sentence is being spoken', () => {
    const t = new Transcript()
    t.setLive('u1', 'ru', 'Сколько', '얼마')
    expect(renderLens(t.view(), { ...both, targetLang: 'ru' })).toBe('얼마 …')
    t.setLive('u1', 'ru', 'Сколько', '')
    // Nothing drawable yet, but the sentence is still going: the ellipsis shows.
    expect(renderLens(t.view(), { ...both, targetLang: 'ru' })).toBe('…')
  })

  it('shows my Korean with the translation only when that script can be drawn', () => {
    const de = new Transcript()
    de.add('ko', '얼마예요?', 'Was kostet das?')
    expect(renderLens(de.view(), { ...both, showMine: true, targetLang: 'de' })).toBe(
      'Was kostet das?\n나: 얼마예요?',
    )
    const ru = new Transcript()
    ru.add('ko', '얼마예요?', 'Сколько это стоит?')
    expect(renderLens(ru.view(), { ...both, showMine: true, targetLang: 'ru' })).toBe('나: 얼마예요?')
  })

  it('keeps Latin accents the font draws and drops the ones it does not', () => {
    expect(sanitizeLatin('Grüße, Straße, Șoferul știe țara, łódź, şeker, őrült')).toBe(
      'Grüße, Straße, Șoferul știe țara, łódź, şeker, őrült',
    )
    expect(sanitizeVietnamese('Cảm ơn bạn')).toBe('Cảm ơn bạn')
    expect(sanitizeLatin('Сколько 감사')).toBe('감사')
  })
})
