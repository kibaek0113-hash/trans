// Which language was actually spoken, and whether it is worth translating.
//
// 1.2–1.3 kept the lens clean by accepting only Vietnamese besides the wearer's
// Korean. 1.3.4 lets the wearer pick the other person's language, so the check
// is now "is this the language the wearer chose?" — plus the same anti-noise
// rules in every case: an empty, 1-character, low-confidence, filler or
// repeated-token segment is never translated and never reaches the lens.
//
// The rules live here rather than in groq.ts because two engines need them:
// the utterance engines (Groq/Gemini audio) and the Deepgram live stream.
// groq.ts re-exports these names so its public surface stays what it was.

import { MY_LANG, isAuto, isLatinScriptLanguage, language as langEntry } from './languages'

export type DetectedLang = string

/**
 * Whisper's own "no speech" score above which a segment is treated as noise.
 * A film's music and effects push real dialogue to 0.6–0.85, so the cutoff sits
 * just under the range where Whisper's answer is certainly not speech.
 */
export const NO_SPEECH_MAX = 0.85

const NOISE_PATTERNS: RegExp[] = [
  /^thank(s| you)?[.!]*$/i,
  /^thanks? for watching/i,
  /^thank you for watching/i,
  /^you$/i,
  /^(bye+|good ?bye)[.!]*$/i,
  /^subscribe/i,
  /^(mbc|sbs|kbs|ebs|jtbc|ytn|tvn)[.!]*$/i,
  /(자막|번역)\s*(제공|by|:)/i,
  /시청해\s*주셔서\s*감사/i,
  /^구독과\s*좋아요/,
  /^[.\s]*$/,
  /^[♪♫*#\-\s]+$/,
]

const VI_CHARS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i
const KO_CHARS = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/

/** Common Vietnamese syllables, used when Whisper writes without diacritics. */
const VI_WORDS = new Set(
  (
    'khong duoc bao nhieu tien gia cua toi ban anh chi em cam on xin chao ' +
    'nay kia do day nao gi sao mot hai ba bon nam sau bay tam chin muoi ' +
    'di den an uong mua ban nha cua hang cho pho duong o trong ngoai tren duoi ' +
    'rat qua lam the la co voi nhe a da vang phai can muon thich biet hieu ' +
    'hom nay mai ngay gio phut thang nam tuan le trai phai tren duoi'
  ).split(/\s+/),
)

const COUNTING = new Set(['một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín', 'mười'])

const KO_NAMES = /^(ko|kor|korean|한국어|한국)$/i

export function isNoise(text: string): boolean {
  const t = text.normalize('NFC').trim()
  if (!t) return true
  if (NOISE_PATTERNS.some((re) => re.test(t))) return true
  // Whisper often answers silence with "một hai ba …" counting.
  const words = t.toLowerCase().replace(/[.,!?]/g, '').split(/\s+/).filter(Boolean)
  return words.length >= 2 && words.every((w) => COUNTING.has(w))
}

export function looksVietnamese(text: string): boolean {
  return VI_CHARS.test(text)
}

export function looksKorean(text: string): boolean {
  return KO_CHARS.test(text)
}

/** Drops repeated-token garbage Whisper emits on silence or music. */
export function isRepetitive(text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length < 8) return false
  const unique = new Set(words)
  return unique.size / words.length < 0.35
}

/** The script a text is written in; `latin` cannot name a language by itself. */
export type Script =
  | 'ko'
  | 'ja'
  | 'zh'
  | 'th'
  | 'ar'
  | 'hi'
  | 'cyrillic'
  | 'greek'
  | 'latin'
  | 'none'

const HIRAGANA_KATAKANA = /[\u3040-\u30FF]/
const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF]/
const THAI = /[\u0E00-\u0E7F]/
const ARABIC = /[\u0600-\u06FF\u0750-\u077F]/
const DEVANAGARI = /[\u0900-\u097F]/
const CYRILLIC = /[\u0400-\u04FF]/
const GREEK = /[\u0370-\u03FF]/
const LATIN = /[A-Za-z\u00C0-\u024F\u1E00-\u1EF9]/

export function scriptOf(text: string): Script {
  if (KO_CHARS.test(text)) return 'ko'
  if (HIRAGANA_KATAKANA.test(text)) return 'ja'
  if (HAN.test(text)) return 'zh'
  if (THAI.test(text)) return 'th'
  if (ARABIC.test(text)) return 'ar'
  if (DEVANAGARI.test(text)) return 'hi'
  if (CYRILLIC.test(text)) return 'cyrillic'
  if (GREEK.test(text)) return 'greek'
  if (LATIN.test(text)) return 'latin'
  return 'none'
}

/** Ukrainian has letters Russian does not: і, ї, є, ґ. */
const UKRAINIAN = /[іїєґІЇЄҐ]/

/** The script names that are also catalog codes. */
const SCRIPT_LANG: Partial<Record<Script, string>> = {
  ja: 'ja',
  zh: 'zh',
  th: 'th',
  ar: 'ar',
  hi: 'hi',
  greek: 'el',
}

/** The language a script alone can name, and `null` where it cannot (Latin). */
function byScript(script: Script, text: string): DetectedLang | null {
  if (script === 'latin') return looksVietnamese(text) ? 'vi' : null
  if (script === 'cyrillic') return UKRAINIAN.test(text) ? 'uk' : 'ru'
  return SCRIPT_LANG[script] ?? null
}

/** Which of the two scripts of a ja/zh pair a text is in. */
function cjkMatches(target: string, script: Script): boolean {
  if (target === 'ja') return script === 'ja' || script === 'zh'
  if (target === 'zh') return script === 'zh' || script === 'ja'
  return false
}

/** The script a target language is written in, for the match test below. */
function scriptFor(target: string): Script {
  if (target === 'ko') return 'ko'
  if (target === 'ja' || target === 'zh') return 'zh'
  if (target === 'th') return 'th'
  if (target === 'ar') return 'ar'
  if (target === 'hi') return 'hi'
  if (target === 'el') return 'greek'
  if (target === 'ru' || target === 'uk') return 'cyrillic'
  return 'latin'
}

function isLatinTarget(target: string): boolean {
  return isLatinScriptLanguage(target)
}

/**
 * Vietnamese is checked harder than the other Latin languages because it is
 * what this app shipped with: without diacritics, plain ASCII only passes when
 * most of its words really are Vietnamese syllables, which is what keeps
 * English out of the lens.
 *
 * The engine's own language name is no evidence here (1.3.13). Whisper answers
 * `vietnamese` for whatever it hears once Vietnamese was requested, so room
 * noise it hallucinated as "Wow, it's a little bit more." used to reach the lens
 * as the other person's speech. Only the text itself decides now.
 */
const VI_ASCII_SHARE = 0.5

function classifyVietnamese(t: string): DetectedLang {
  if (looksVietnamese(t)) return 'vi'
  if (/^[\x20-\x7E]+$/.test(t)) {
    const words = t.toLowerCase().match(/[a-z]+/g) ?? []
    const hits = words.reduce((n, w) => n + (VI_WORDS.has(w) ? 1 : 0), 0)
    // Two words at least, so a lone "a" or "the" in an English line is not a hit.
    return words.length >= 2 && hits / words.length >= VI_ASCII_SHARE ? 'vi' : 'other'
  }
  return 'other'
}

/**
 * Decides which language was spoken. `language` is the engine's own guess (as a
 * code or a name) and `targetLang` is what the wearer selected.
 *
 * - Hangul is always the wearer (`ko`), whatever was selected.
 * - `auto`: the script names the language (Latin without Vietnamese marks is
 *   read as English, the one Latin language Deepgram's `multi` is surest of).
 * - otherwise the target language is believed, but only when the text is in a
 *   script that language is written in, so a stray English line, a Chinese sign
 *   read aloud or the TV in the background still never reaches the lens.
 */
export function classify(
  text: string,
  language?: string,
  noSpeechProb?: number,
  targetLang: string = 'vi',
): DetectedLang {
  const t = text.trim()
  if (!t) return 'other'
  if ((noSpeechProb ?? 0) > NO_SPEECH_MAX) return 'other'
  if (isNoise(t) || isRepetitive(t)) return 'other'
  const script = scriptOf(t)
  if (script === 'ko') return MY_LANG
  const api = (language ?? '').trim()
  if (KO_NAMES.test(api)) return MY_LANG

  if (isAuto(targetLang)) {
    // English is the fallback for Latin script: it is the likeliest foreign
    // language a traveller meets, and what Google/MyMemory turn Korean into.
    if (script === 'latin') return looksVietnamese(t) ? 'vi' : 'en'
    return byScript(script, t) ?? 'other'
  }

  const target = langEntry(targetLang).code
  if (target === 'vi') return classifyVietnamese(t)
  if (isLatinTarget(target)) {
    if (script === 'latin') return target
    // The engine heard a script the chosen language is not written in.
    const named = byScript(script, t)
    if (named && named === target) return target
    // A name the API used for the same language (e.g. "German") still counts.
    if (api && api.toLowerCase() === langEntry(target).nameEn.toLowerCase()) return target
    return 'other'
  }
  const want = scriptFor(target)
  if (target === 'ja' || target === 'zh') return cjkMatches(target, script) ? target : 'other'
  if (script === want) return target
  if (byScript(script, t) === target) return target
  return 'other'
}

/**
 * Is this transcript worth a translation? Empty text, room noise, a very low
 * confidence segment and any speech in a language the wearer is not listening to
 * are dropped here, so they cost no request and never reach the lens.
 */
export function usableTranscript(
  text: string,
  confidence = 1,
  minConfidence = 0.45,
  targetLang: string = 'vi',
): boolean {
  const t = text.normalize('NFC').trim()
  if (t.length < 2) return false
  if (confidence < minConfidence) return false
  if (isNoise(t)) return false
  return classify(t, undefined, undefined, targetLang) !== 'other'
}

/** Which side said it: the wearer (`ko`), the other person (target), or noise. */
export function langOf(text: string, targetLang: string = 'vi'): DetectedLang {
  return classify(text, undefined, undefined, targetLang)
}
