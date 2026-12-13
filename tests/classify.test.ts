// Which language was spoken, and whether it may be translated. 1.3.4 changed the
// rule from "Vietnamese only" to "the language the wearer selected", without
// giving up the anti-noise floors that keep music, ads and stray English off the
// lens.

import { describe, expect, it } from 'vitest'
import {
  NO_SPEECH_MAX,
  classify,
  isNoise,
  isRepetitive,
  langOf,
  looksKorean,
  looksVietnamese,
  scriptOf,
  usableTranscript,
} from '../src/classify'
import { MIN_CONFIDENCE, minConfidenceFor } from '../src/deepgram'

describe('scriptOf', () => {
  it('names the script of a text', () => {
    expect(scriptOf('얼마예요?')).toBe('ko')
    expect(scriptOf('こんにちは')).toBe('ja')
    expect(scriptOf('你好')).toBe('zh')
    expect(scriptOf('สวัสดี')).toBe('th')
    expect(scriptOf('مرحبا')).toBe('ar')
    expect(scriptOf('नमस्ते')).toBe('hi')
    expect(scriptOf('Здравствуйте')).toBe('cyrillic')
    expect(scriptOf('Γεια σας')).toBe('greek')
    expect(scriptOf('Was kostet das?')).toBe('latin')
    expect(scriptOf('1234 !?')).toBe('none')
  })
})

describe('classify with the Vietnamese default (unchanged behaviour)', () => {
  it('accepts Vietnamese, Korean and nothing else', () => {
    expect(classify('Cái này bao nhiêu tiền?', 'Vietnamese')).toBe('vi')
    expect(classify('bao nhieu tien', 'vi')).toBe('vi')
    expect(classify('얼마예요?', 'ko')).toBe('ko')
    expect(classify('Was kostet das?', 'de')).toBe('other')
    expect(classify('Здравствуйте', 'ru')).toBe('other')
    expect(classify('こんにちは', 'ja')).toBe('other')
  })
})

describe('English hallucinated while Vietnamese was requested (1.3.13)', () => {
  it('drops plain English even when Whisper calls it Vietnamese', () => {
    // Groq Whisper answers "vietnamese" for anything it hears once `language:
    // 'vi'` was sent, so noise came through as the other person's speech.
    expect(classify("Wow, it's a little bit more.", 'vietnamese')).toBe('other')
    expect(classify("I'm going to go to the next one.", 'vietnamese')).toBe('other')
    expect(classify('Sure, that sounds good to me.', 'Vietnamese')).toBe('other')
    expect(classify('Do you have a dog?', 'vi')).toBe('other')
  })

  it('still lets real Vietnamese through, with or without diacritics', () => {
    expect(classify('Cái này bao nhiêu tiền?', 'Vietnamese')).toBe('vi')
    expect(classify('bao nhieu tien', 'vietnamese')).toBe('vi')
    expect(classify('toi muon mua cai nay', 'Vietnamese')).toBe('vi')
    expect(classify('khong, cam on', 'vi')).toBe('vi')
  })

  it('keeps the hallucination off the lens, not only out of the label', () => {
    expect(usableTranscript("Wow, it's a little bit more.", 0.9, MIN_CONFIDENCE, 'vi')).toBe(false)
    expect(usableTranscript('Bao nhiêu tiền?', 0.9, MIN_CONFIDENCE, 'vi')).toBe(true)
    expect(langOf("I'm going to go to the next one.", 'vi')).toBe('other')
  })
})

describe('classify with another selected language', () => {
  it('accepts the selected language instead of dropping it', () => {
    // 1.3.3 dropped all of these as "not Vietnamese".
    expect(classify('Was kostet das?', 'de', undefined, 'de')).toBe('de')
    expect(classify('Здравствуйте, сколько это стоит?', 'ru', undefined, 'ru')).toBe('ru')
    expect(classify('こんにちは、いくらですか', 'ja', undefined, 'ja')).toBe('ja')
    expect(classify('你好，这个多少钱', 'zh', undefined, 'zh')).toBe('zh')
    expect(classify('สวัสดี ราคาเท่าไหร่', 'th', undefined, 'th')).toBe('th')
    expect(classify('مرحبا، كم السعر؟', 'ar', undefined, 'ar')).toBe('ar')
    expect(classify('नमस्ते, यह कितने का है?', 'hi', undefined, 'hi')).toBe('hi')
    expect(classify('Γεια σας, πόσο κάνει;', 'el', undefined, 'el')).toBe('el')
    expect(classify('Dzień dobry, ile to kosztuje?', 'pl', undefined, 'pl')).toBe('pl')
    expect(classify('Merhaba, bu ne kadar?', 'tr', undefined, 'tr')).toBe('tr')
  })

  it('keeps the wearer as Korean whatever was selected', () => {
    expect(classify('이거 얼마예요?', 'de', undefined, 'de')).toBe('ko')
    expect(classify('감사합니다', undefined, undefined, 'ja')).toBe('ko')
  })

  it('still refuses speech in a language nobody asked for', () => {
    // A script the selected language is not written in is somebody else's speech.
    expect(classify('Was kostet das?', 'de', undefined, 'ru')).toBe('other')
    expect(classify('Здравствуйте', 'ru', undefined, 'de')).toBe('other')
    expect(classify('你好', 'zh', undefined, 'ja')).toBe('ja')
    expect(classify('こんにちは', 'ja', undefined, 'ar')).toBe('other')
    // Two Latin-script languages cannot be told apart by script alone, so a
    // Latin line is believed to be the selected Latin language.
    expect(classify('Hello, how much is this?', 'en', undefined, 'de')).toBe('de')
    expect(classify('Hello, how much is this?', 'en', undefined, 'en')).toBe('en')
  })

  it('still refuses noise, filler and low confidence in every language', () => {
    expect(classify('', undefined, undefined, 'de')).toBe('other')
    expect(classify('thank you', undefined, undefined, 'en')).toBe('other')
    expect(classify('Thank you for watching!', undefined, undefined, 'en')).toBe('other')
    expect(classify('một hai ba', undefined, undefined, 'vi')).toBe('other')
    expect(classify('Was kostet das?', 'de', NO_SPEECH_MAX + 0.01, 'de')).toBe('other')
    expect(classify('Was kostet das?', 'de', NO_SPEECH_MAX - 0.01, 'de')).toBe('de')
    expect(isNoise('시청해 주셔서 감사합니다')).toBe(true)
    expect(isRepetitive('a a a a a a a a a a')).toBe(true)
  })
})

describe('classify with auto detection', () => {
  it('names the language from the script', () => {
    expect(classify('Was kostet das?', undefined, undefined, 'auto')).toBe('en')
    expect(classify('Xin chào, bao nhiêu tiền?', undefined, undefined, 'auto')).toBe('vi')
    expect(classify('Здравствуйте', undefined, undefined, 'auto')).toBe('ru')
    expect(classify('Вітаю, скільки це коштує?', undefined, undefined, 'auto')).toBe('uk')
    expect(classify('こんにちは', undefined, undefined, 'auto')).toBe('ja')
    expect(classify('你好', undefined, undefined, 'auto')).toBe('zh')
    expect(classify('สวัสดี', undefined, undefined, 'auto')).toBe('th')
    expect(classify('مرحبا', undefined, undefined, 'auto')).toBe('ar')
    expect(classify('नमस्ते', undefined, undefined, 'auto')).toBe('hi')
    expect(classify('Γεια σας', undefined, undefined, 'auto')).toBe('el')
    expect(classify('이거 얼마예요?', undefined, undefined, 'auto')).toBe('ko')
  })
})

describe('usableTranscript', () => {
  it('keeps the confidence and length floors', () => {
    expect(usableTranscript('', 1)).toBe(false)
    expect(usableTranscript('a', 1)).toBe(false)
    expect(usableTranscript('Bao nhiêu tiền?', MIN_CONFIDENCE - 0.01)).toBe(false)
    expect(usableTranscript('Bao nhiêu tiền?', MIN_CONFIDENCE)).toBe(true)
    expect(usableTranscript('Bao nhiêu tiền?', 0.3)).toBe(false)
    expect(usableTranscript('Bao nhiêu tiền?', 0.3, minConfidenceFor('broadcast'))).toBe(true)
  })

  it('lets the selected language through and keeps the rest out', () => {
    expect(usableTranscript('Was kostet das?', 0.9, MIN_CONFIDENCE, 'de')).toBe(true)
    expect(usableTranscript('Was kostet das?', 0.9, MIN_CONFIDENCE, 'vi')).toBe(false)
    expect(usableTranscript('Здравствуйте', 0.9, MIN_CONFIDENCE, 'ru')).toBe(true)
    expect(usableTranscript('你好', 0.9, MIN_CONFIDENCE, 'zh')).toBe(true)
    expect(usableTranscript('你好', 0.9, MIN_CONFIDENCE)).toBe(false)
  })
})

describe('langOf', () => {
  it('labels each side for the transcript', () => {
    expect(langOf('Was kostet das?', 'de')).toBe('de')
    expect(langOf('이거 얼마예요?', 'de')).toBe('ko')
    // A Latin line is taken as the selected Latin language, a foreign script is not.
    expect(langOf('hello there, my friend', 'de')).toBe('de')
    expect(langOf('Здравствуйте', 'de')).toBe('other')
    expect(looksKorean('감사')).toBe(true)
    expect(looksVietnamese('cảm ơn')).toBe(true)
  })
})
