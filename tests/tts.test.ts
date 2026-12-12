// @vitest-environment happy-dom
// The voice-reading wrapper, driven by a fake speechSynthesis: happy-dom has
// none, which is also the fallback path a bare WebView can hit.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_TTS_RATE,
  MAX_PENDING,
  TTS_SAMPLES,
  clampTtsRate,
  hasVoice,
  isSpeaking,
  speak,
  speechAvailable,
  stopSpeaking,
  testSpeak,
  voiceFor,
} from '../src/tts'

class FakeUtterance {
  lang = ''
  rate = 1
  voice: { name: string; lang: string } | null = null
  onend: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly text: string) {}
}

interface FakeVoice {
  name: string
  lang: string
}

class FakeSynth {
  spoken: FakeUtterance[] = []
  speaking = false
  cancelled = 0
  voices: FakeVoice[] = [
    { name: 'Korean phone voice', lang: 'ko-KR' },
    { name: 'Vietnamese phone voice', lang: 'vi-VN' },
    { name: 'German phone voice', lang: 'de-DE' },
    { name: 'Russian phone voice', lang: 'ru-RU' },
  ]
  getVoices(): FakeVoice[] {
    return this.voices
  }
  speak(u: FakeUtterance) {
    this.spoken.push(u)
    this.speaking = true
  }
  cancel() {
    this.cancelled++
    this.speaking = false
  }
  finishLast() {
    this.spoken[this.spoken.length - 1]?.onend?.()
  }
}

let synth: FakeSynth
const g = globalThis as { SpeechSynthesisUtterance?: unknown }

function installSpeech() {
  synth = new FakeSynth()
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true, writable: true })
  g.SpeechSynthesisUtterance = FakeUtterance
}

function removeSpeech() {
  delete g.SpeechSynthesisUtterance
  delete (window as { speechSynthesis?: unknown }).speechSynthesis
}

beforeEach(() => {
  installSpeech()
})

afterEach(() => {
  stopSpeaking()
  removeSpeech()
})

describe('voice reading', () => {
  it('speaks only what it is given, in the right language and voice', () => {
    expect(speechAvailable()).toBe(true)
    expect(speak('안녕하세요', 'ko')).toBe(true)
    const ko = synth.spoken[0]
    expect(ko.text).toBe('안녕하세요')
    expect(ko.lang).toBe('ko-KR')
    expect(ko.rate).toBe(DEFAULT_TTS_RATE)
    expect(ko.voice?.name).toBe('Korean phone voice')

    synth.finishLast()
    expect(speak('Xin chào', 'vi', 1.2)).toBe(true)
    const vi = synth.spoken[1]
    expect(vi.lang).toBe('vi-VN')
    expect(vi.rate).toBe(1.2)
    expect(vi.voice?.name).toBe('Vietnamese phone voice')
  })

  it('picks the exact region voice first, then any voice of that language', () => {
    synth.voices = [
      { name: 'generic ko', lang: 'ko' },
      { name: 'Korean KR', lang: 'ko-KR' },
    ]
    expect(voiceFor('ko')?.name).toBe('Korean KR')
    expect(hasVoice('vi')).toBe(false)
    // No Vietnamese voice: still speaks with the system default rather than
    // swallowing the translation silently.
    expect(speak('Cảm ơn', 'vi')).toBe(true)
    expect(synth.spoken[0].lang).toBe('vi-VN')
    expect(synth.spoken[0].voice).toBeNull()
  })

  it('never builds a backlog: the newest waiting line replaces the older one', () => {
    speak('첫 문장', 'ko')
    speak('둘째 문장', 'ko')
    speak('셋째 문장', 'ko')
    // One playing, one waiting at most.
    expect(synth.spoken).toHaveLength(1)
    expect(MAX_PENDING).toBe(1)

    synth.finishLast()
    expect(synth.spoken).toHaveLength(2)
    expect(synth.spoken[1].text).toBe('셋째 문장')
    expect(isSpeaking()).toBe(true)
    synth.finishLast()
    expect(isSpeaking()).toBe(false)
  })

  it('stops the current line and drops what was waiting', () => {
    speak('첫 문장', 'ko')
    speak('둘째 문장', 'ko')
    stopSpeaking()
    expect(isSpeaking()).toBe(false)
    expect(synth.cancelled).toBeGreaterThan(0)

    // A late onend from the cancelled utterance must not start the queue.
    synth.spoken[0].onend?.()
    expect(synth.spoken).toHaveLength(1)
  })

  it('ignores empty text and rates outside the usable range', () => {
    expect(speak('   ', 'ko')).toBe(false)
    expect(speak('', 'vi')).toBe(false)
    expect(synth.spoken).toHaveLength(0)
    expect(clampTtsRate(9)).toBe(1.5)
    expect(clampTtsRate(0.1)).toBe(0.5)
    expect(clampTtsRate(Number.NaN)).toBe(DEFAULT_TTS_RATE)
  })

  it('reports a missing speech engine instead of throwing', () => {
    stopSpeaking()
    removeSpeech()
    expect(speechAvailable()).toBe(false)
    expect(speak('안녕하세요', 'ko')).toBe(false)
    const r = testSpeak('ko')
    expect(r.ok).toBe(false)
    expect(r.message).toContain('이 화면에서는')
    expect(() => stopSpeaking()).not.toThrow()
  })

  it('speaks the selected language in its own voice (1.3.4)', () => {
    expect(speak('Was kostet das?', 'de')).toBe(true)
    expect(synth.spoken[0].lang).toBe('de-DE')
    expect(synth.spoken[0].voice?.name).toBe('German phone voice')
    synth.finishLast()

    expect(speak('Сколько это стоит?', 'ru')).toBe(true)
    expect(synth.spoken[1].lang).toBe('ru-RU')
    expect(synth.spoken[1].voice?.name).toBe('Russian phone voice')
    synth.finishLast()

    // A language with no installed voice still speaks with the system default.
    expect(speak('こんにちは', 'ja')).toBe(true)
    expect(synth.spoken[2].lang).toBe('ja-JP')
    expect(synth.spoken[2].voice).toBeNull()
  })

  it('matches Norwegian Bokmål whether the phone calls it nb or no', () => {
    synth.voices = [{ name: 'Norsk', lang: 'nb-NO' }]
    expect(voiceFor('no')?.name).toBe('Norsk')
    synth.voices = [{ name: 'Norwegian', lang: 'no-NO' }]
    expect(voiceFor('no')?.name).toBe('Norwegian')
    synth.voices = [{ name: 'English US', lang: 'en-US' }]
    expect(voiceFor('en')?.name).toBe('English US')
    expect(voiceFor('de')).toBeUndefined()
  })

  it('speaks a short sample from the test button', () => {
    const ko = testSpeak('ko')
    expect(ko.ok).toBe(true)
    expect(ko.message).toContain('한국어')
    expect(ko.message).toContain('Korean phone voice')
    expect(synth.spoken[0].text).toBe(TTS_SAMPLES.ko)

    stopSpeaking()
    const vi = testSpeak('vi', 1.1)
    expect(vi.ok).toBe(true)
    expect(vi.message).toContain('베트남어')
    expect(synth.spoken[1].text).toBe(TTS_SAMPLES.vi)
    expect(synth.spoken[1].rate).toBe(1.1)
  })

  it('tests the selected language with a greeting in that language', () => {
    const de = testSpeak('de')
    expect(de.ok).toBe(true)
    expect(de.message).toContain('독일어')
    expect(de.message).toContain('German phone voice')
    expect(synth.spoken[0].text).toBe(TTS_SAMPLES.de)
    expect(synth.spoken[0].lang).toBe('de-DE')

    stopSpeaking()
    const ru = testSpeak('ru')
    expect(ru.message).toContain('러시아어')
    expect(synth.spoken[1].text).toBe(TTS_SAMPLES.ru)
    // Every catalog language has a usable sample, not an empty string.
    for (const code of ['ja', 'zh', 'th', 'ar', 'hi', 'pl', 'tr', 'cs', 'ro', 'hu', 'el', 'uk']) {
      expect(TTS_SAMPLES[code]?.trim().length).toBeGreaterThan(0)
    }
  })
})
