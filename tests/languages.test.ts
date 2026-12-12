// The language catalog is the single source of truth for recognition, prompts,
// free translators, speech synthesis and the lens. These tests pin the facts that
// the rest of the app (and the brief for 1.3.4) relies on.

import { describe, expect, it } from 'vitest'
import { getAdvW } from '@evenrealities/pretext'
import {
  AUTO_LANG,
  DEFAULT_TARGET_LANG,
  LANGUAGES,
  LANGUAGE_GROUPS,
  bcp47For,
  deepgramLanguage,
  deepgramModelFor,
  isAuto,
  isLanguageCode,
  isLatinScriptLanguage,
  koreanTarget,
  koreanTargetName,
  language,
  languageName,
  languageSample,
  latinLensSafe,
  translatorCode,
} from '../src/languages'

describe('catalog', () => {
  it('has every language the brief lists, Vietnamese first after auto', () => {
    const codes = LANGUAGES.map((l) => l.code)
    expect(codes[0]).toBe(AUTO_LANG)
    expect(codes.slice(1, 9)).toEqual(['vi', 'en', 'ja', 'zh', 'th', 'id', 'ms', 'hi'])
    for (const code of [
      'de', 'ru', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'tr', 'uk',
      'sv', 'no', 'da', 'fi', 'el', 'cs', 'ro', 'hu', 'ar',
    ]) {
      expect(codes).toContain(code)
    }
    // No duplicates, and every code is what the APIs answer to (ISO 639-1).
    expect(new Set(codes).size).toBe(codes.length)
    for (const l of LANGUAGES) expect(l.code).toMatch(/^([a-z]{2}|auto)$/)
  })

  it('names every language in Korean and English with a voice tag and a sample', () => {
    for (const l of LANGUAGES) {
      expect(l.nameKo.length).toBeGreaterThan(0)
      expect(l.nameEn.length).toBeGreaterThan(0)
      expect(l.bcp47).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/)
      expect(l.sample.trim().length).toBeGreaterThan(0)
      expect(l.deepgramModel === 'nova-3' || l.deepgramModel === 'nova-2').toBe(true)
    }
    expect(languageName('de')).toBe('독일어')
    expect(languageName('ru')).toBe('러시아어')
    expect(languageName('ja')).toBe('일본어')
    expect(languageName('auto')).toBe('자동 감지')
  })

  it('offers every catalog language in the dropdown, exactly once', () => {
    const grouped = LANGUAGE_GROUPS.flatMap((g) => g.codes)
    expect(grouped.sort()).toEqual(LANGUAGES.map((l) => l.code).sort())
    expect(LANGUAGE_GROUPS[0].codes).toEqual(['auto'])
  })

  it('falls back to Vietnamese for a code it does not know', () => {
    expect(language('xx').code).toBe('vi')
    expect(language(undefined).code).toBe('vi')
    expect(isLanguageCode('de')).toBe(true)
    expect(isLanguageCode('xx')).toBe(false)
    expect(DEFAULT_TARGET_LANG).toBe('vi')
    expect(isAuto('auto')).toBe(true)
  })
})

describe('Deepgram parameters', () => {
  it('asks for the language itself monolingually, and for multi when detecting', () => {
    expect(deepgramLanguage('vi')).toBe('vi')
    expect(deepgramLanguage('de')).toBe('de')
    expect(deepgramLanguage('ru')).toBe('ru')
    expect(deepgramLanguage('zh')).toBe('zh')
    // Vietnamese behaviour is unchanged from 1.3.3: language=vi on nova-3.
    expect(deepgramModelFor('vi', 'nova-3')).toBe('nova-3')
    expect(deepgramModelFor('vi', '')).toBe('nova-3')
  })

  it('keeps a saved nova-2 only where nova-2 knows the language', () => {
    // nova-2 covers Vietnamese and the big European/Asian set …
    expect(deepgramModelFor('vi', 'nova-2')).toBe('nova-2')
    expect(deepgramModelFor('de', 'nova-2')).toBe('nova-2')
    expect(deepgramModelFor('th', 'nova-2')).toBe('nova-2')
    // … but not Arabic, and auto needs nova-3's multilingual model.
    expect(deepgramModelFor('ar', 'nova-2')).toBe('nova-3')
    expect(deepgramModelFor('auto', 'nova-2')).toBe('nova-3')
  })
})

describe('lens safety', () => {
  it('marks Latin-script languages lens-safe and the rest not', () => {
    for (const code of ['vi', 'en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'tr', 'sv', 'no', 'da', 'fi', 'cs', 'ro', 'hu', 'id', 'ms']) {
      expect(latinLensSafe(code)).toBe(true)
      expect(isLatinScriptLanguage(code)).toBe(true)
    }
    for (const code of ['ja', 'zh', 'th', 'ru', 'uk', 'el', 'ar', 'hi']) {
      expect(latinLensSafe(code)).toBe(false)
      expect(isLatinScriptLanguage(code)).toBe(false)
    }
    // auto is treated as Latin: the original is only shown when it can be drawn.
    expect(latinLensSafe('auto')).toBe(true)
  })

  it('agrees with the real G2 font: Latin accents have a glyph, other scripts do not', () => {
    // The lens sanitizer keeps Latin letters because pretext measures them …
    for (const ch of 'éüßłşıřȘȚőű') expect(getAdvW(ch.codePointAt(0)!)).toBeGreaterThan(0)
    // … and those languages are the ones marked safe.
    expect(latinLensSafe('de')).toBe(true)
    expect(latinLensSafe('ro')).toBe(true)
  })
})

describe('voice and translation targets', () => {
  it('gives each language its voice tag', () => {
    expect(bcp47For('ko')).toBe('ko-KR')
    expect(bcp47For('vi')).toBe('vi-VN')
    expect(bcp47For('de')).toBe('de-DE')
    expect(bcp47For('ru')).toBe('ru-RU')
    expect(bcp47For('ja')).toBe('ja-JP')
    expect(bcp47For('en')).toBe('en-US')
    expect(bcp47For('no')).toBe('nb-NO')
  })

  it('turns my Korean into the selected language, or English when detecting', () => {
    expect(koreanTarget('de')).toBe('de')
    expect(koreanTarget('vi')).toBe('vi')
    expect(koreanTarget('auto')).toBe('en')
    expect(koreanTargetName('de')).toBe('German')
    expect(koreanTargetName('auto')).toBe('English')
  })

  it('maps a code for the keyless translators', () => {
    expect(translatorCode('zh')).toBe('zh-CN')
    expect(translatorCode('de')).toBe('de')
    expect(translatorCode('vi')).toBe('vi')
    expect(languageSample('de')).toContain('deutsche')
  })
})
