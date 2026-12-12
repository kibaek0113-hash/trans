import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, hasRelay, hasSpeechWebhook, parseSettings } from '../src/settings'
import { resample, floatToPcm16, toPcmBytes } from '../src/glasses'
import { Transcript } from '../src/transcript'

describe('parseSettings', () => {
  it('falls back to defaults for empty or broken input', () => {
    expect(parseSettings('')).toEqual(DEFAULT_SETTINGS)
    expect(parseSettings('{not json')).toEqual(DEFAULT_SETTINGS)
  })

  it('defaults to Groq, the phone mic and a sensitive VAD', () => {
    expect(DEFAULT_SETTINGS.engine).toBe('groq')
    expect(DEFAULT_SETTINGS.micSource).toBe('phone')
    expect(DEFAULT_SETTINGS.sensitivity).toBe('high')
    expect(DEFAULT_SETTINGS.livePreview).toBe(true)
    expect(DEFAULT_SETTINGS.mode).toBe('vnOnly')
    expect(DEFAULT_SETTINGS.groqKey).toBe('')
    expect(DEFAULT_SETTINGS.showMineOnLens).toBe(false)
  })

  it('shows both languages on the lens by default, Vietnamese first', () => {
    expect(DEFAULT_SETTINGS.bilingualLens).toBe(true)
    expect(DEFAULT_SETTINGS.lensOrder).toBe('vi-ko')
    // An install that saved 1.3.1 settings has no bilingual key: it gets the
    // bilingual lens too, which is what 1.3.2 was asked for.
    expect(parseSettings(JSON.stringify({ engine: 'groq', groqKey: 'gsk_1' })).bilingualLens).toBe(true)
  })

  it('keeps a switched-off or reversed lens as saved, and repairs a broken one', () => {
    expect(parseSettings(JSON.stringify({ bilingualLens: false })).bilingualLens).toBe(false)
    expect(parseSettings(JSON.stringify({ lensOrder: 'ko-vi' })).lensOrder).toBe('ko-vi')
    expect(parseSettings(JSON.stringify({ lensOrder: 'vi-ko', bilingualLens: false }))).toMatchObject({
      bilingualLens: false,
      lensOrder: 'vi-ko',
    })
    expect(parseSettings(JSON.stringify({ lensOrder: 'ko-en' })).lensOrder).toBe('vi-ko')
  })

  it('starts in conversation mode and keeps broadcast once chosen', () => {
    expect(DEFAULT_SETTINGS.listenScene).toBe('conversation')
    expect(parseSettings(JSON.stringify({ listenScene: 'broadcast' })).listenScene).toBe('broadcast')
    expect(parseSettings(JSON.stringify({ listenScene: 'x' })).listenScene).toBe('conversation')
  })

  it('keeps the 1.3.5 display defaults: short lens, won on, replies off, 10s clear', () => {
    expect(DEFAULT_SETTINGS.lensDensity).toBe('compact')
    expect(DEFAULT_SETTINGS.showKrw).toBe(true)
    expect(DEFAULT_SETTINGS.showReplies).toBe(false)
    expect(DEFAULT_SETTINGS.autoClearSec).toBe(10)

    // Saved choices survive, including switching the clear off entirely.
    const saved = parseSettings(
      JSON.stringify({ lensDensity: 'full', showKrw: false, showReplies: true, autoClearSec: 0 }),
    )
    expect(saved.lensDensity).toBe('full')
    expect(saved.showKrw).toBe(false)
    expect(saved.showReplies).toBe(true)
    expect(saved.autoClearSec).toBe(0)

    // A 1.3.4 install has none of these keys: it gets the new defaults.
    const legacy = parseSettings(JSON.stringify({ engine: 'groq', groqKey: 'gsk_1' }))
    expect(legacy.lensDensity).toBe('compact')
    expect(legacy.showKrw).toBe(true)
    expect(legacy.autoClearSec).toBe(10)

    // Broken or hostile values fall back rather than break the screen.
    expect(parseSettings(JSON.stringify({ lensDensity: 'x' })).lensDensity).toBe('compact')
    expect(parseSettings(JSON.stringify({ autoClearSec: -3 })).autoClearSec).toBe(10)
    expect(parseSettings(JSON.stringify({ autoClearSec: 'soon' })).autoClearSec).toBe(10)
    expect(parseSettings(JSON.stringify({ autoClearSec: 25.6 })).autoClearSec).toBe(26)
  })

  it('starts voice reading switched off, on the phone TTS voices', () => {
    expect(DEFAULT_SETTINGS.ttsKo).toBe(false)
    expect(DEFAULT_SETTINGS.ttsTarget).toBe(false)
    expect(DEFAULT_SETTINGS.ttsRate).toBe(1.05)
    const on = parseSettings(JSON.stringify({ ttsKo: true, ttsTarget: true, ttsRate: 1.2 }))
    expect(on.ttsKo).toBe(true)
    expect(on.ttsTarget).toBe(true)
    expect(on.ttsRate).toBe(1.2)
    // The old autoSpeak switch also turned on Korean recognition, so it does
    // not silently switch the new voice reading on.
    expect(parseSettings(JSON.stringify({ autoSpeak: true })).ttsTarget).toBe(false)
    // The wearer's old reading speed is still their choice.
    expect(parseSettings(JSON.stringify({ speechRate: 0.8 })).ttsRate).toBe(0.8)
  })

  it('listens to Vietnamese by default and to whatever is chosen afterwards', () => {
    // 1.3.4: an upgraded install must behave exactly as the Vietnamese build did.
    expect(DEFAULT_SETTINGS.targetLang).toBe('vi')
    expect(parseSettings(JSON.stringify({ engine: 'groq', groqKey: 'gsk_1' })).targetLang).toBe('vi')
    expect(parseSettings(JSON.stringify({ targetLang: 'de' })).targetLang).toBe('de')
    expect(parseSettings(JSON.stringify({ targetLang: 'ru' })).targetLang).toBe('ru')
    expect(parseSettings(JSON.stringify({ targetLang: 'auto' })).targetLang).toBe('auto')
    // A code this build does not know falls back to Vietnamese rather than
    // leaving recognition pointed at nothing.
    expect(parseSettings(JSON.stringify({ targetLang: 'xx' })).targetLang).toBe('vi')
    expect(parseSettings(JSON.stringify({ targetLang: 42 })).targetLang).toBe('vi')
  })

  it('carries a saved ttsVi over to ttsTarget, the same wish in 1.3.4', () => {
    expect(parseSettings(JSON.stringify({ ttsVi: true })).ttsTarget).toBe(true)
    expect(parseSettings(JSON.stringify({ ttsVi: false })).ttsTarget).toBe(false)
    // A saved ttsTarget wins when both are present.
    expect(parseSettings(JSON.stringify({ ttsTarget: false, ttsVi: true })).ttsTarget).toBe(false)
    expect(parseSettings(JSON.stringify({ ttsTarget: true, ttsVi: false })).ttsTarget).toBe(true)
  })

  it('keeps valid values and repairs invalid ones', () => {
    const s = parseSettings(
      JSON.stringify({
        engine: 'x',
        geminiKey: ' abc ',
        groqKey: ' gsk_1 ',
        mode: 'x',
        micSource: 'x',
        sensitivity: 'x',
        ttsRate: 9,
      }),
    )
    expect(s.engine).toBe('groq')
    expect(s.geminiKey).toBe('abc')
    expect(s.groqKey).toBe('gsk_1')
    expect(s.mode).toBe('vnOnly')
    expect(s.micSource).toBe('phone')
    expect(s.sensitivity).toBe('high')
    expect(s.ttsRate).toBe(DEFAULT_SETTINGS.ttsRate)
  })

  it('migrates settings saved by the old Gemini-only build', () => {
    // No engine field at all, glasses mic chosen, only a Gemini key present.
    const s = parseSettings(JSON.stringify({ geminiKey: 'AIza_old', micSource: 'glasses', mode: 'both' }))
    expect(s.engine).toBe('gemini')
    expect(s.geminiKey).toBe('AIza_old')
    expect(s.micSource).toBe('phone')
    expect(s.mode).toBe('both')
  })

  it('moves settings off the old hard-coded translation model', () => {
    // Older builds hard-coded llama-3.3-70b-versatile; some Groq projects block
    // it, so a saved value that still equals it is the old default, not a choice.
    expect(parseSettings(JSON.stringify({ groqChatModel: 'llama-3.3-70b-versatile' })).groqChatModel).toBe(
      DEFAULT_SETTINGS.groqChatModel,
    )
    // 1.3.0 defaulted to the small fast model; a device that saved it moves to
    // the better model this version ships instead of keeping 8b forever.
    expect(parseSettings(JSON.stringify({ groqChatModel: 'llama-3.1-8b-instant' })).groqChatModel).toBe(
      DEFAULT_SETTINGS.groqChatModel,
    )
    // 1.3.4: Groq shut both Llama 4 names down (Maverick 2026-03-09, Scout
    // 2026-07-17), so 1.3.3's saved default moves to the current one too.
    expect(DEFAULT_SETTINGS.groqChatModel).toBe('openai/gpt-oss-120b')
    expect(
      parseSettings(JSON.stringify({ groqChatModel: 'meta-llama/llama-4-maverick-17b-128e-instruct' }))
        .groqChatModel,
    ).toBe(DEFAULT_SETTINGS.groqChatModel)
    // A model the user typed themselves is left alone.
    expect(parseSettings(JSON.stringify({ groqChatModel: 'openai/gpt-oss-20b' })).groqChatModel).toBe(
      'openai/gpt-oss-20b',
    )
  })

  it('keeps the Deepgram engine and its key as saved', () => {
    expect(DEFAULT_SETTINGS.deepgramKey).toBe('')
    expect(DEFAULT_SETTINGS.deepgramModel).toBe('nova-3')
    const s = parseSettings(
      JSON.stringify({ engine: 'deepgram', deepgramKey: ' dg_KEY ', deepgramModel: '', groqKey: 'gsk_1' }),
    )
    expect(s.engine).toBe('deepgram')
    expect(s.deepgramKey).toBe('dg_KEY')
    expect(s.deepgramModel).toBe('nova-3')
    // The Groq key stays: Deepgram uses it for the translation step.
    expect(s.groqKey).toBe('gsk_1')
  })

  it('does not leave Groq selected with no key when a Gemini key exists', () => {
    const s = parseSettings(JSON.stringify({ engine: 'groq', groqKey: '', geminiKey: 'AIza_1' }))
    expect(s.engine).toBe('gemini')
  })
})

describe('floatToPcm16', () => {
  it('encodes little-endian signed 16-bit samples', () => {
    const out = floatToPcm16(new Float32Array([0, 1, -1]))
    const v = new DataView(out.buffer)
    expect([v.getInt16(0, true), v.getInt16(2, true), v.getInt16(4, true)]).toEqual([0, 32767, -32768])
  })
})

describe('resample', () => {
  it('halves the sample count when the WebView gives 32 kHz', () => {
    const input = new Float32Array(32).fill(0.5)
    expect(resample(input, 32000, 16000)).toHaveLength(16)
    expect(resample(input, 16000, 16000)).toBe(input)
  })
})

describe('toPcmBytes', () => {
  it('accepts the shapes a host may send', () => {
    expect(toPcmBytes(new Uint8Array([1, 2]))).toEqual(new Uint8Array([1, 2]))
    expect(toPcmBytes([1, 2])).toEqual(new Uint8Array([1, 2]))
    expect(toPcmBytes(new Uint8Array([1, 2]).buffer)).toEqual(new Uint8Array([1, 2]))
    expect(toPcmBytes('AQI=')).toEqual(new Uint8Array([1, 2]))
    expect(toPcmBytes(null)).toBeNull()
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

  it('updates one entry while the sentence is still being spoken', () => {
    const t = new Transcript()
    t.setLive('u1', 'vi', 'Cái này', '이거')
    t.setLive('u1', 'vi', 'Cái này bao nhiêu', '이거 얼마')
    expect(t.view()).toHaveLength(1)
    expect(t.view()[0]).toMatchObject({ original: 'Cái này bao nhiêu', translation: '이거 얼마', live: true })

    const done = t.commit('u1', 'vi', 'Cái này bao nhiêu tiền?', '이거 얼마예요?')
    expect(done?.live).toBe(false)
    expect(t.view()).toHaveLength(1)
    expect(t.view()[0].translation).toBe('이거 얼마예요?')
  })

  it('keeps what the wearer already read when the final answer is empty', () => {
    const t = new Transcript()
    t.setLive('u1', 'vi', 'cảm ơn', '감사합니다')
    expect(t.commit('u1', 'other', '', '')?.translation).toBe('감사합니다')
    expect(t.view()).toHaveLength(1)
    expect(t.view()[0].live).toBe(false)
  })

  it('removes a provisional entry that never had a translation', () => {
    const t = new Transcript()
    t.setLive('u1', 'vi', 'Xin', '')
    expect(t.commit('u1', 'other', '', '')).toBeNull()
    expect(t.view()).toHaveLength(0)
  })

  it('can drop every provisional entry when the stream stops', () => {
    const t = new Transcript()
    t.setLive('u1', 'vi', 'Xin', '안녕')
    t.add('vi', 'Xin chào', '안녕하세요')
    t.dropLive()
    expect(t.view()).toHaveLength(1)
  })
})

describe('relay and webhook settings (1.3.6)', () => {
  it('starts with both routes off', () => {
    expect(DEFAULT_SETTINGS.relayUrl).toBe('')
    expect(DEFAULT_SETTINGS.relayToken).toBe('')
    expect(DEFAULT_SETTINGS.ttsWebhookUrl).toBe('')
    expect(hasRelay(DEFAULT_SETTINGS)).toBe(false)
    expect(hasSpeechWebhook(DEFAULT_SETTINGS)).toBe(false)
  })

  it('reduces a pasted relay address to its base and trims the token', () => {
    const s = parseSettings(
      JSON.stringify({
        relayUrl: '  https://txdenton.vercel.app/api/relay?action=arm  ',
        relayToken: '  abcdef123456  ',
      }),
    )
    expect(s.relayUrl).toBe('https://txdenton.vercel.app')
    expect(s.relayToken).toBe('abcdef123456')
    expect(hasRelay(s)).toBe(true)
  })

  it('keeps a bad address out rather than saving something broken', () => {
    expect(parseSettings(JSON.stringify({ relayUrl: 'javascript:alert(1)' })).relayUrl).toBe('')
    expect(parseSettings(JSON.stringify({ relayUrl: 7 })).relayUrl).toBe('')
  })

  it('needs both halves for the relay button: an address and a 6+ character token', () => {
    expect(hasRelay(parseSettings(JSON.stringify({ relayUrl: 'https://txdenton.vercel.app' })))).toBe(false)
    expect(
      hasRelay(parseSettings(JSON.stringify({ relayUrl: 'https://txdenton.vercel.app', relayToken: '12345' }))),
    ).toBe(false)
    expect(
      hasRelay(parseSettings(JSON.stringify({ relayUrl: 'https://txdenton.vercel.app', relayToken: '123456' }))),
    ).toBe(true)
  })

  it('keeps a MacroDroid trigger address with its path and query', () => {
    const s = parseSettings(JSON.stringify({ ttsWebhookUrl: ' trigger.macrodroid.com/a/b?x=1 ' }))
    expect(s.ttsWebhookUrl).toBe('https://trigger.macrodroid.com/a/b?x=1')
    expect(hasSpeechWebhook(s)).toBe(true)
  })
})
