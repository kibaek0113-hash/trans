// Reads translated lines aloud with the phone's own speech voices
// (Web Speech API `speechSynthesis`). Nothing leaves the device and no key is
// needed: Android's Google TTS already carries a Vietnamese voice on most
// phones, and with Bluetooth earbuds the other person hears the Vietnamese
// while the wearer hears Korean.
//
// Only finished translations are ever passed here (main.ts calls speak() from
// the final-result handler), so a half-recognised sentence never talks over the
// speaker. The queue keeps one waiting line at most: in a fast conversation a
// stale backlog is worse than missing a line, so a newer sentence replaces the
// one that was waiting.

export type TtsLang = 'ko' | 'vi'

const LANG_TAG: Record<TtsLang, string> = { ko: 'ko-KR', vi: 'vi-VN' }
const LABEL: Record<TtsLang, string> = { ko: '한국어', vi: '베트남어' }

/** Short samples for the 소리 테스트 buttons; a tap also unlocks WebView audio. */
export const TTS_SAMPLES: Record<TtsLang, string> = {
  ko: '안녕하세요. 한국어 음성을 읽고 있습니다.',
  vi: 'Xin chào. Đây là giọng tiếng Việt.',
}

export const DEFAULT_TTS_RATE = 1.05
export const MIN_TTS_RATE = 0.5
export const MAX_TTS_RATE = 1.5
/** One waiting line: the newest request wins, older ones are dropped. */
export const MAX_PENDING = 1

interface Item {
  text: string
  lang: TtsLang
  rate: number
}

let current: SpeechSynthesisUtterance | null = null
let pending: Item | null = null
let watchdog: ReturnType<typeof setTimeout> | null = null

function synth(): SpeechSynthesis | null {
  if (typeof window === 'undefined') return null
  try {
    return 'speechSynthesis' in window && window.speechSynthesis ? window.speechSynthesis : null
  } catch {
    return null
  }
}

function utteranceCtor(): typeof SpeechSynthesisUtterance | undefined {
  return (globalThis as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance })
    .SpeechSynthesisUtterance
}

/** False in a WebView or browser that has no speech synthesis at all. */
export function speechAvailable(): boolean {
  return !!synth() && !!utteranceCtor()
}

export function clampTtsRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_TTS_RATE
  return Math.min(MAX_TTS_RATE, Math.max(MIN_TTS_RATE, rate))
}

function voices(): SpeechSynthesisVoice[] {
  const s = synth()
  if (!s) return []
  try {
    return s.getVoices() ?? []
  } catch {
    return []
  }
}

/** The phone voice for a language, exact region first (`ko-KR`, `vi-VN`). */
export function voiceFor(lang: TtsLang): SpeechSynthesisVoice | undefined {
  const tag = LANG_TAG[lang].toLowerCase()
  const prefix = lang
  const list = voices()
  return (
    list.find((v) => (v.lang ?? '').toLowerCase() === tag) ??
    list.find((v) => (v.lang ?? '').toLowerCase().startsWith(prefix))
  )
}

export function hasVoice(lang: TtsLang): boolean {
  return speechAvailable() && !!voiceFor(lang)
}

/** True while a line is being read (our own queue, not the system's). */
export function isSpeaking(): boolean {
  return current !== null
}

/**
 * Reads one finished sentence. Returns false only when speech synthesis is
 * unavailable; a missing language voice still speaks with the system default.
 */
export function speak(text: string, lang: TtsLang, rate = DEFAULT_TTS_RATE): boolean {
  const trimmed = text.trim()
  if (!trimmed || !speechAvailable()) return false
  const item: Item = { text: trimmed, lang, rate: clampTtsRate(rate) }
  if (current) {
    // Busy: keep only the newest line waiting. The one already playing finishes.
    pending = item
    return true
  }
  return play(item)
}

function play(item: Item): boolean {
  const s = synth()
  const Ctor = utteranceCtor()
  if (!s || !Ctor) return false
  let utt: SpeechSynthesisUtterance
  try {
    utt = new Ctor(item.text)
  } catch {
    return false
  }
  utt.lang = LANG_TAG[item.lang]
  utt.rate = item.rate
  const voice = voiceFor(item.lang)
  if (voice) utt.voice = voice
  current = utt
  utt.onend = () => finish(utt)
  utt.onerror = () => finish(utt)
  try {
    // Clear anything the system still holds from an earlier line.
    s.cancel()
    s.speak(utt)
  } catch {
    finish(utt)
    return false
  }
  arm(utt, item)
  return true
}

/**
 * Some Android WebViews never fire `onend` (or drop it after the screen locks),
 * which would leave the queue stuck forever. Estimate the reading time and move
 * on even then.
 */
function arm(utt: SpeechSynthesisUtterance, item: Item) {
  clearWatchdog()
  const ms = Math.min(20000, Math.max(2500, item.text.length * 110)) / item.rate + 1200
  watchdog = setTimeout(() => finish(utt), ms)
}

function clearWatchdog() {
  if (watchdog) clearTimeout(watchdog)
  watchdog = null
}

function finish(utt: SpeechSynthesisUtterance) {
  if (current !== utt) return
  current = null
  clearWatchdog()
  const next = pending
  pending = null
  if (next) play(next)
}

/** Stops the current line and drops whatever was waiting. */
export function stopSpeaking(): void {
  pending = null
  current = null
  clearWatchdog()
  try {
    synth()?.cancel()
  } catch {
    /* a host without a working cancel must not throw at the caller */
  }
}

export interface TtsTestResult {
  ok: boolean
  message: string
}

/**
 * Speaks a short sample so the wearer can check the volume and earbuds, and so
 * Android counts a real tap before automatic lines start.
 */
export function testSpeak(lang: TtsLang, rate = DEFAULT_TTS_RATE): TtsTestResult {
  if (!speechAvailable()) {
    return {
      ok: false,
      message: '이 화면에서는 음성 읽기를 쓸 수 없습니다. 휴대폰의 Even 앱에서 열어 보세요.',
    }
  }
  stopSpeaking()
  if (!speak(TTS_SAMPLES[lang], lang, rate)) {
    return { ok: false, message: '소리를 재생하지 못했습니다. 휴대폰 음량을 확인하세요.' }
  }
  const voice = voiceFor(lang)
  const name = voice?.name || voice?.lang || ''
  return {
    ok: true,
    message: name
      ? `${LABEL[lang]} 음성(${name})으로 읽습니다. 안 들리면 음량과 이어폰을 확인하세요.`
      : `${LABEL[lang]} 음성이 기기에 없어 기본 음성으로 읽습니다. 안 들리면 안드로이드 설정 → 언어 및 입력 → 텍스트 음성 변환에서 ${LABEL[lang]} 음성을 설치하세요.`,
  }
}
