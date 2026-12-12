// The languages this app can listen to, read aloud and translate.
//
// One list is the single source of truth for every layer: speech recognition
// (Deepgram `language`, Whisper hint), the translation prompt, the free public
// translators (`sl`/`tl`), speech synthesis (`BCP-47` voice tag) and the lens
// (whether the original's script has glyphs on the G2).
//
// Codes are ISO 639-1 (`vi`, `de`, `zh` …) because that is what Deepgram,
// Whisper, Google and MyMemory all answer to. `auto` is not a language: it asks
// Deepgram for `language=multi` and lets Whisper detect on its own, then the
// script of the transcript names what was spoken.
//
// `latinOrLensSafe` is measured, not guessed: the G2 font carries Latin letters
// (with the Latin-1/Extended-A accents and the Vietnamese block — see
// `sanitizeLatin` in lens.ts, checked against @evenrealities/pretext advance
// widths) and Hangul. It has no glyph for Cyrillic, Greek, Thai, Arabic,
// Devanagari, kana or hanzi, so for those languages only the Korean translation
// goes to the lens and the original stays on the phone.

/** Deepgram models this app asks for; `nova-2` only when a key refuses nova-3. */
export type DeepgramModel = 'nova-3' | 'nova-2'

export interface Language {
  /** ISO 639-1 code, or `auto`. */
  code: string
  nameKo: string
  nameEn: string
  /** Tag for speech synthesis (`speechSynthesis` voices). */
  bcp47: string
  /** The Deepgram model that recognises this language best. */
  deepgramModel: DeepgramModel
  /** The G2 lens can draw this language's own script, so the original may go up. */
  latinOrLensSafe: boolean
  /** A short greeting read by the “소리 테스트” button. */
  sample: string
}

const SAMPLE_EN = 'Hello. This is the English voice.'

export const LANGUAGES: Language[] = [
  {
    code: 'auto',
    nameKo: '자동 감지',
    nameEn: 'Auto detect',
    bcp47: 'en-US',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: SAMPLE_EN,
  },
  // ── Asia ──
  {
    code: 'vi',
    nameKo: '베트남어',
    nameEn: 'Vietnamese',
    bcp47: 'vi-VN',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Xin chào. Đây là giọng tiếng Việt.',
  },
  {
    code: 'en',
    nameKo: '영어',
    nameEn: 'English',
    bcp47: 'en-US',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: SAMPLE_EN,
  },
  {
    code: 'ja',
    nameKo: '일본어',
    nameEn: 'Japanese',
    bcp47: 'ja-JP',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: 'こんにちは。日本語の声です。',
  },
  {
    code: 'zh',
    nameKo: '중국어',
    nameEn: 'Chinese',
    bcp47: 'zh-CN',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: '你好。这是中文语音。',
  },
  {
    code: 'th',
    nameKo: '태국어',
    nameEn: 'Thai',
    bcp47: 'th-TH',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: 'สวัสดี นี่คือเสียงภาษาไทย',
  },
  {
    code: 'id',
    nameKo: '인도네시아어',
    nameEn: 'Indonesian',
    bcp47: 'id-ID',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Halo. Ini suara bahasa Indonesia.',
  },
  {
    code: 'ms',
    nameKo: '말레이어',
    nameEn: 'Malay',
    bcp47: 'ms-MY',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Helo. Ini suara bahasa Melayu.',
  },
  {
    code: 'hi',
    nameKo: '힌디어',
    nameEn: 'Hindi',
    bcp47: 'hi-IN',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: 'नमस्ते। यह हिंदी की आवाज़ है।',
  },
  // ── Europe / Middle East ──
  {
    code: 'de',
    nameKo: '독일어',
    nameEn: 'German',
    bcp47: 'de-DE',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Hallo. Das ist die deutsche Stimme.',
  },
  {
    code: 'ru',
    nameKo: '러시아어',
    nameEn: 'Russian',
    bcp47: 'ru-RU',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: 'Здравствуйте. Это русский голос.',
  },
  {
    code: 'fr',
    nameKo: '프랑스어',
    nameEn: 'French',
    bcp47: 'fr-FR',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Bonjour. Voici la voix française.',
  },
  {
    code: 'es',
    nameKo: '스페인어',
    nameEn: 'Spanish',
    bcp47: 'es-ES',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Hola. Esta es la voz en español.',
  },
  {
    code: 'it',
    nameKo: '이탈리아어',
    nameEn: 'Italian',
    bcp47: 'it-IT',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Ciao. Questa è la voce italiana.',
  },
  {
    code: 'pt',
    nameKo: '포르투갈어',
    nameEn: 'Portuguese',
    bcp47: 'pt-BR',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Olá. Esta é a voz em português.',
  },
  {
    code: 'nl',
    nameKo: '네덜란드어',
    nameEn: 'Dutch',
    bcp47: 'nl-NL',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Hallo. Dit is de Nederlandse stem.',
  },
  {
    code: 'pl',
    nameKo: '폴란드어',
    nameEn: 'Polish',
    bcp47: 'pl-PL',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Dzień dobry. To jest głos polski.',
  },
  {
    code: 'tr',
    nameKo: '튀르키예어',
    nameEn: 'Turkish',
    bcp47: 'tr-TR',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Merhaba. Bu Türkçe ses.',
  },
  {
    code: 'uk',
    nameKo: '우크라이나어',
    nameEn: 'Ukrainian',
    bcp47: 'uk-UA',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: 'Вітаю. Це український голос.',
  },
  {
    code: 'sv',
    nameKo: '스웨덴어',
    nameEn: 'Swedish',
    bcp47: 'sv-SE',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Hej. Det här är den svenska rösten.',
  },
  {
    code: 'no',
    nameKo: '노르웨이어',
    nameEn: 'Norwegian',
    bcp47: 'nb-NO',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Hei. Dette er den norske stemmen.',
  },
  {
    code: 'da',
    nameKo: '덴마크어',
    nameEn: 'Danish',
    bcp47: 'da-DK',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Hej. Dette er den danske stemme.',
  },
  {
    code: 'fi',
    nameKo: '핀란드어',
    nameEn: 'Finnish',
    bcp47: 'fi-FI',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Hei. Tämä on suomenkielinen ääni.',
  },
  {
    code: 'el',
    nameKo: '그리스어',
    nameEn: 'Greek',
    bcp47: 'el-GR',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: 'Γεια σας. Αυτή είναι η ελληνική φωνή.',
  },
  {
    code: 'cs',
    nameKo: '체코어',
    nameEn: 'Czech',
    bcp47: 'cs-CZ',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Dobrý den. Toto je český hlas.',
  },
  {
    code: 'ro',
    nameKo: '루마니아어',
    nameEn: 'Romanian',
    bcp47: 'ro-RO',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Bună ziua. Aceasta este vocea română.',
  },
  {
    code: 'hu',
    nameKo: '헝가리어',
    nameEn: 'Hungarian',
    bcp47: 'hu-HU',
    deepgramModel: 'nova-3',
    latinOrLensSafe: true,
    sample: 'Jó napot. Ez a magyar hang.',
  },
  {
    code: 'ar',
    nameKo: '아랍어',
    nameEn: 'Arabic',
    bcp47: 'ar-SA',
    deepgramModel: 'nova-3',
    latinOrLensSafe: false,
    sample: 'مرحبا. هذا صوت اللغة العربية.',
  },
]

export const AUTO_LANG = 'auto'
/** The language a fresh install listens to: the build started as Vietnamese. */
export const DEFAULT_TARGET_LANG = 'vi'

/** The wearer's own language, spoken by them and always shown as Korean. */
export const MY_LANG = 'ko'

const BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]))

export function isLanguageCode(code: string | null | undefined): boolean {
  return typeof code === 'string' && BY_CODE.has(code)
}

/** The catalog entry, or Vietnamese for a code this build does not know. */
export function language(code: string | null | undefined): Language {
  return BY_CODE.get(code ?? '') ?? BY_CODE.get(DEFAULT_TARGET_LANG)!
}

export function isAuto(code: string | null | undefined): boolean {
  return code === AUTO_LANG
}

export function languageName(code: string | null | undefined): string {
  return language(code).nameKo
}

/** English name, for the translation prompts. */
export function languageNameEn(code: string | null | undefined): string {
  if (code === MY_LANG) return 'Korean'
  return language(code).nameEn
}

/**
 * The language the wearer's own Korean becomes: the selected target language, or
 * English when the other person's language is detected automatically (English is
 * what a stranger is likeliest to read, and what the free public translators
 * handle best).
 */
export function koreanTarget(targetLang = 'vi'): string {
  return isAuto(targetLang) ? 'en' : language(targetLang).code
}

/** English name of that language, for the translation prompt. */
export function koreanTargetName(targetLang = 'vi'): string {
  return languageNameEn(koreanTarget(targetLang))
}

/** The voice tag the phone's speech synthesis is asked for. */
export function bcp47For(code: string): string {
  if (code === MY_LANG) return 'ko-KR'
  return language(code).bcp47
}

/** Short spoken greeting for the “소리 테스트” button. */
export function languageSample(code: string): string {
  return language(code).sample
}

export function latinLensSafe(code: string | null | undefined): boolean {
  return language(code).latinOrLensSafe
}

/** Languages written in the Latin alphabet (every lens-safe one is). */
const LATIN = new Set([
  'vi', 'en', 'id', 'ms', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'tr', 'sv', 'no', 'da', 'fi', 'cs', 'ro', 'hu',
])

export function isLatinScriptLanguage(code: string | null | undefined): boolean {
  return LATIN.has(language(code).code)
}

/**
 * The Deepgram `language` parameter for a target language.
 * `auto` asks for the multilingual model (nova-3 `multi`); every other language
 * is asked for monolingually, which is the more accurate model.
 */
export function deepgramLanguage(code: string | null | undefined): string {
  return isAuto(code) ? 'multi' : language(code).code
}

/**
 * The model that can recognise this language. A saved `nova-2` stays `nova-2`
 * for every language nova-2 knows (Vietnamese included, exactly as 1.3.3 ran
 * it), and moves up to nova-3 only where nova-2 has no model — Arabic, auto.
 */
export function deepgramModelFor(code: string | null | undefined, requested: string): DeepgramModel {
  const want = requested.trim() === 'nova-2' ? 'nova-2' : 'nova-3'
  if (want === 'nova-3') return 'nova-3'
  if (isAuto(code)) return 'nova-3'
  return NOVA2.has(language(code).code) ? 'nova-2' : 'nova-3'
}

/** Languages nova-2 recognises (its own documented list, without nova-3's). */
const NOVA2 = new Set([
  'bg', 'ca', 'zh', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hi', 'hu', 'id', 'it', 'ja', 'ko',
  'lv', 'lt', 'ms', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'es', 'sv', 'th', 'tr', 'uk', 'vi',
])

/**
 * The code the keyless public translators understand. Google wants `zh-CN` for
 * Mandarin; MyMemory is happy with the short form, so `zh` is mapped once here.
 */
export function translatorCode(code: string): string {
  if (code === 'zh') return 'zh-CN'
  return language(code).code
}

/** Groups for the “상대방 언어” dropdown, in the order the wearer reads them. */
export const LANGUAGE_GROUPS: { label: string; codes: string[] }[] = [
  { label: '자동', codes: ['auto'] },
  { label: '아시아', codes: ['vi', 'en', 'ja', 'zh', 'th', 'id', 'ms', 'hi'] },
  {
    label: '유럽 · 중동',
    codes: ['de', 'ru', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'tr', 'uk', 'sv', 'no', 'da', 'fi', 'el', 'cs', 'ro', 'hu', 'ar'],
  },
]
