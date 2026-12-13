// Tests for 1.3.9's Gemini 4 Live 통역 engine: the endpoint and setup the
// official docs specify, the subtitles and the translated voice that come back,
// the app's language rule, and what happens when the session drops or the free
// quota runs out.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GEMINI_LIVE_MODEL,
  GEMINI_LIVE_SETUP_TIMEOUT_MS,
  GEMINI_LIVE_WS_URL,
  MINE_FLUSH_MS,
  OUTPUT_IDLE_FLUSH_MS,
  base64ToBytes,
  browserLiveSocket,
  buildLiveSetup,
  buildLiveUrl,
  bytesToBase64,
  bytesToInt16,
  checkGeminiLiveKey,
  createAudioSink,
  friendlyCloseReason,
  friendlyLiveError,
  liveModelName,
  mergeTranscript,
  parseLiveMessage,
  startGeminiLiveStream,
  type GeminiLiveOptions,
  type LiveAudioContextLike,
  type LiveAudioSink,
  type LiveSocket,
  type LiveSocketFactory,
} from '../src/gemini-live'
import { engineKey, engineLabel, isUtteranceEngine, missingKeyMessage } from '../src/engine'
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../src/settings'
import type { GeminiResult } from '../src/gemini'
import type { StreamHandlers, TranslationStream } from '../src/stream'

/** One fake socket: the test decides when it opens, receives or drops. */
class FakeSocket implements LiveSocket {
  readyState = 0
  sent: string[] = []
  closedWith: number | null = null
  binaryType = ''
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null

  constructor(readonly url: string) {}

  send(data: string) {
    this.sent.push(data)
  }

  close(code?: number) {
    this.closedWith = code ?? 1000
    this.readyState = 3
  }

  open() {
    this.readyState = 1
    this.onopen?.()
  }

  message(payload: unknown) {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) })
  }

  server(content: Record<string, unknown>) {
    this.message({ serverContent: content })
  }

  settleSetup() {
    this.message({ setupComplete: {} })
  }

  drop(code?: number, reason?: string) {
    this.readyState = 3
    this.onclose?.({ code, reason })
  }

  /** The JSON objects this socket was sent, in order. */
  frames(): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>)
  }
}

function factoryOf() {
  const sockets: FakeSocket[] = []
  const make: LiveSocketFactory = (url) => {
    const s = new FakeSocket(url)
    sockets.push(s)
    return s
  }
  return { sockets, make }
}

function handlers() {
  const h = {
    onInterim: vi.fn<(r: GeminiResult, key: string) => void>(),
    onFinal: vi.fn<(r: GeminiResult, key: string) => void>(),
    onStatus: vi.fn<(s: string, detail?: string) => void>(),
    onBusy: vi.fn(),
  }
  return h as unknown as StreamHandlers & typeof h
}

/** The Live API's frames are UTF-8 bytes, not the JSON string a test usually sends. */
function jsonBytes(payload: unknown): ArrayBuffer {
  const bytes = new TextEncoder().encode(JSON.stringify(payload))
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

/** The stream reads frames through an async queue; let it drain. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function fakeSink(): LiveAudioSink & { chunks: Int16Array[]; stops: number } {
  const sink = {
    chunks: [] as Int16Array[],
    stops: 0,
    enqueue(pcm: Int16Array) {
      sink.chunks.push(pcm)
    },
    stop() {
      sink.stops += 1
    },
  }
  return sink
}

function start(
  overrides: Partial<GeminiLiveOptions> = {},
  h = handlers(),
): { stream: TranslationStream & { stopAudio: () => void }; socket: FakeSocket; h: ReturnType<typeof handlers> } {
  const { sockets, make } = factoryOf()
  const stream = startGeminiLiveStream(
    {
      apiKey: 'AIza_live',
      targetLang: 'vi',
      socketFactory: make,
      ...overrides,
    },
    h,
  )
  const socket = sockets[0]!
  return { stream, socket, h }
}

describe('buildLiveUrl', () => {
  it('opens the documented BidiGenerateContent endpoint with the key in the query', () => {
    const url = buildLiveUrl(' AIza_key ')
    expect(url.startsWith(`${GEMINI_LIVE_WS_URL}?key=`)).toBe(true)
    expect(GEMINI_LIVE_WS_URL).toBe(
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    )
    expect(url).toContain('key=AIza_key')
  })
})

describe('buildLiveSetup', () => {
  it('asks for the translate model, Korean audio and both transcripts', () => {
    const msg = buildLiveSetup({ targetLang: 'vi' }) as {
      setup: {
        model: string
        inputAudioTranscription: Record<string, unknown>
        outputAudioTranscription: unknown
        generationConfig: {
          responseModalities: string[]
          translationConfig: { targetLanguageCode: string; echoTargetLanguage: boolean }
        }
        systemInstruction: { parts: { text: string }[] }
      }
    }
    expect(msg.setup.model).toBe(`models/${GEMINI_LIVE_MODEL}`)
    expect(msg.setup.generationConfig.responseModalities).toEqual(['AUDIO'])
    expect(msg.setup.generationConfig.translationConfig).toEqual({
      targetLanguageCode: 'ko',
      echoTargetLanguage: false,
    })
    // Empty objects are what switch the transcripts on.
    expect(msg.setup.outputAudioTranscription).toEqual({})
    expect(msg.setup.inputAudioTranscription).toEqual({})
    expect(msg.setup.systemInstruction.parts[0].text).toContain('Korean')
  })

  it('keeps inputAudioTranscription as the docs\u2019 empty object for every language (1.3.10)', () => {
    // The official live-translate setup has `inputAudioTranscription: {}`: a
    // `languageCodes` hint inside it was the non-standard field 1.3.9 sent for
    // a chosen language, and 1.3.10 sends none — `auto` or `vi` alike.
    for (const targetLang of ['auto', 'vi', 'en', 'ja', '', undefined]) {
      const msg = buildLiveSetup(targetLang === undefined ? {} : { targetLang }) as {
        setup: { inputAudioTranscription: Record<string, unknown> }
      }
      expect(msg.setup.inputAudioTranscription).toEqual({})
    }
    const raw = JSON.stringify(buildLiveSetup({ targetLang: 'vi' }))
    expect(raw).not.toContain('languageCodes')
  })

  it('accepts a model id with or without the models/ prefix', () => {
    expect(liveModelName('models/gemini-4-live-translate')).toBe('models/gemini-4-live-translate')
    expect(liveModelName('')).toBe(`models/${GEMINI_LIVE_MODEL}`)
    const msg = buildLiveSetup({ model: 'gemini-4-live-translate-001' }) as { setup: { model: string } }
    expect(msg.setup.model).toBe('models/gemini-4-live-translate-001')
  })
})

describe('mergeTranscript', () => {
  it('joins growing and delta pieces into one line', () => {
    expect(mergeTranscript('', '안녕')).toBe('안녕')
    expect(mergeTranscript('안녕', '안녕하세요')).toBe('안녕하세요')
    expect(mergeTranscript('안녕하세요', '안녕')).toBe('안녕하세요')
    expect(mergeTranscript('안녕', '하세요')).toBe('안녕 하세요')
    expect(mergeTranscript('Xin chào', ' Xin chào.' )).toBe('Xin chào.')
    expect(mergeTranscript('가격은', '3만 동입니다.')).toBe('가격은 3만 동입니다.')
    expect(mergeTranscript('가격은', '.')).toBe('가격은.')
  })
})

describe('parseLiveMessage', () => {
  it('reads setupComplete, transcripts, audio and the end of a turn', () => {
    expect(parseLiveMessage(JSON.stringify({}))?.kind).toBe('other')
    expect(parseLiveMessage('{"setupComplete":{}}')).toEqual({ kind: 'setup' })
    expect(parseLiveMessage('not json')).toBeNull()

    const pcm = new Int16Array([1000, -1000])
    const ev = parseLiveMessage(
      JSON.stringify({
        serverContent: {
          inputTranscription: { text: 'Xin chào', languageCode: 'vi-VN' },
          outputTranscription: { text: '안녕하세요' },
          modelTurn: {
            parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: bytesToBase64(new Uint8Array(pcm.buffer)) } }],
          },
          turnComplete: true,
        },
      }),
    )
    expect(ev).toMatchObject({
      kind: 'server',
      inputFinal: { text: 'Xin chào', languageCode: 'vi-VN' },
      output: { text: '안녕하세요' },
      turnComplete: true,
    })
    expect(Array.from(bytesToInt16(ev!.audio!))).toEqual([1000, -1000])
  })

  it('reads the interim transcript, GoAway and Google error events', () => {
    const interim = parseLiveMessage(
      JSON.stringify({ serverContent: { interimInputTranscription: { text: 'Xin chà' } } }),
    )
    expect(interim?.inputInterim?.text).toBe('Xin chà')

    expect(parseLiveMessage(JSON.stringify({ goAway: { timeLeft: '50s' } }))).toEqual({
      kind: 'goAway',
      timeLeftMs: 50000,
    })
    const err = parseLiveMessage(
      JSON.stringify({ error: { code: 429, message: 'Resource has been exhausted' } }),
    )
    expect(err).toMatchObject({ kind: 'error', code: 429 })
    expect(friendlyLiveError(err!.message!, err!.code)).toContain('Groq·Deepgram')
  })

  it('turns the documented base64 audio into 16-bit samples', () => {
    const bytes = new Uint8Array([0xe8, 0x03, 0x18, 0xfc, 0x7f])
    expect(bytesToBase64(bytes)).toBe('6AMY/H8=')
    expect(Array.from(base64ToBytes('6AMY/A=='))).toEqual([0xe8, 0x03, 0x18, 0xfc])
    expect(Array.from(bytesToInt16(bytes))).toEqual([1000, -1000])
  })
})

describe('startGeminiLiveStream', () => {
  it('sends the setup on open and streams 16 kHz PCM only after setupComplete', () => {
    const { stream, socket } = start()
    socket.open()
    const setup = socket.frames()[0] as { setup: { model: string } }
    expect(setup.setup.model).toBe(`models/${GEMINI_LIVE_MODEL}`)

    // Audio before the session is ready is held, not dropped.
    stream.sendPcm(new Uint8Array([1, 0, 2, 0]))
    expect(socket.frames().length).toBe(1)
    socket.settleSetup()
    const audio = socket.frames()[1] as { realtimeInput: { audio: { mimeType: string; data: string } } }
    expect(audio.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000')
    expect(Array.from(base64ToBytes(audio.realtimeInput.audio.data))).toEqual([1, 0, 2, 0])

    stream.sendPcm(new Uint8Array([3, 0]))
    expect((socket.frames()[2] as { realtimeInput: unknown }).realtimeInput).toBeTruthy()
  })

  it('fills the lens with the Korean translation while the other person talks', () => {
    const { stream, socket, h } = start()
    socket.open()
    socket.settleSetup()
    h.onStatus.mockClear()

    socket.server({ interimInputTranscription: { text: 'Xin chào' } })
    socket.server({ outputTranscription: { text: '안녕' } })
    expect(h.onInterim).toHaveBeenCalledTimes(1)
    const first = h.onInterim.mock.calls[0]
    expect(first[0]).toMatchObject({ language: 'vi', original: 'Xin chào', translation: '안녕' })

    socket.server({ outputTranscription: { text: '하세요' } })
    expect(h.onInterim.mock.calls[1][0].translation).toBe('안녕 하세요')

    // The authoritative transcript of the same sentence replaces the guess.
    socket.server({ inputTranscription: { text: 'Xin chào.', languageCode: 'vi-VN' } })
    socket.server({ turnComplete: true })
    expect(h.onFinal).toHaveBeenCalledTimes(1)
    const [result, key] = h.onFinal.mock.calls[0]
    expect(result).toEqual({ language: 'vi', original: 'Xin chào.', translation: '안녕 하세요' })
    // The last subtitle of the turn replaced its own provisional line.
    expect(key).toBe(first[1])
    expect(h.onStatus).toHaveBeenCalledWith('live')
    stream.close()
  })

  it('reads Blob frames when a host ignores binaryType (1.3.11)', async () => {
    const { stream, socket, h } = start()
    expect(socket.binaryType).toBe('arraybuffer')
    socket.open()
    // The browser's default (`blob`) or a proxy handing a Blob over anyway.
    socket.onmessage?.({ data: new Blob([JSON.stringify({ setupComplete: {} })]) })
    await settle()
    expect(h.onStatus).toHaveBeenCalledWith('live')

    socket.onmessage?.({
      data: new Blob([
        JSON.stringify({
          serverContent: {
            interimInputTranscription: { text: 'Xin chào' },
            outputTranscription: { text: '안녕하세요' },
            turnComplete: true,
          },
        }),
      ]),
    })
    await settle()
    expect(h.onFinal).toHaveBeenCalledTimes(1)
    expect(h.onFinal.mock.calls[0][0].translation).toBe('안녕하세요')
    stream.close()
  })

  it('finishes a line even if the turn end never arrives', () => {
    vi.useFakeTimers()
    const { stream, socket, h } = start()
    socket.open()
    socket.settleSetup()
    socket.server({ interimInputTranscription: { text: 'Xin chào' } })
    socket.server({ outputTranscription: { text: '안녕하세요' } })
    expect(h.onFinal).not.toHaveBeenCalled()
    vi.advanceTimersByTime(OUTPUT_IDLE_FLUSH_MS)
    expect(h.onFinal).toHaveBeenCalledTimes(1)
    expect(h.onFinal.mock.calls[0][0].translation).toBe('안녕하세요')
    stream.close()
    vi.useRealTimers()
  })

  it('keeps speech in another language off the lens, as the app always has', () => {
    const { stream, socket, h } = start({ targetLang: 'vi' })
    socket.open()
    socket.settleSetup()

    socket.server({ interimInputTranscription: { text: 'Good morning everyone' } })
    socket.server({ outputTranscription: { text: '안녕하세요 여러분' } })
    socket.server({ turnComplete: true })
    expect(h.onInterim).not.toHaveBeenCalled()
    expect(h.onFinal).not.toHaveBeenCalled()

    // The chosen language still arrives afterwards.
    socket.server({ interimInputTranscription: { text: 'Cảm ơn' } })
    socket.server({ outputTranscription: { text: '감사합니다' } })
    socket.server({ turnComplete: true })
    expect(h.onFinal).toHaveBeenCalledTimes(1)
    expect(h.onFinal.mock.calls[0][0].translation).toBe('감사합니다')
    stream.close()
  })

  it('plays the translated voice only when 음성 읽기 is on, and stops it at once', () => {
    const sink = fakeSink()
    const { stream, socket } = start({ playAudio: true, audio: sink })
    socket.open()
    socket.settleSetup()
    expect(stream.handlesOwnVoice).toBe(true)

    const pcm = new Uint8Array(new Int16Array([500, -500]).buffer)
    socket.server({
      interimInputTranscription: { text: 'Xin chào' },
      modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: bytesToBase64(pcm) } }] },
    })
    expect(sink.chunks.length).toBe(1)
    expect(Array.from(sink.chunks[0])).toEqual([500, -500])

    stream.stopAudio()
    expect(sink.stops).toBe(1)
    stream.close()
  })

  it('stays silent on the earpiece when 음성 읽기 is off', () => {
    const sink = fakeSink()
    const { stream, socket } = start({ playAudio: false, audio: sink })
    socket.open()
    socket.settleSetup()
    expect(stream.handlesOwnVoice).toBe(false)
    socket.server({
      interimInputTranscription: { text: 'Xin chào' },
      modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: bytesToBase64(new Uint8Array([1, 0])) } }] },
    })
    expect(sink.chunks.length).toBe(0)
    stream.close()
  })

  it('leaves the reading to the phone when this host has no Web Audio', () => {
    // Node (like a WebView without Web Audio) has no AudioContext: the engine
    // must not claim the voice, so the phone reads the Korean line as before.
    const { stream } = start({ playAudio: true })
    expect(stream.handlesOwnVoice).toBe(false)
    stream.close()
  })

  it('commits my Korean with its translation once I stop talking', async () => {
    vi.useFakeTimers()
    const translateMine = vi.fn(async () => 'Hôm nay trời đẹp')
    const { stream, socket, h } = start({ hearKorean: true, translateMine })
    socket.open()
    socket.settleSetup()

    socket.server({ inputTranscription: { text: '오늘 날씨 좋네요', languageCode: 'ko-KR' } })
    await vi.advanceTimersByTimeAsync(MINE_FLUSH_MS)
    expect(translateMine).toHaveBeenCalledWith('오늘 날씨 좋네요')
    expect(h.onFinal).toHaveBeenCalledTimes(1)
    expect(h.onFinal.mock.calls[0][0]).toEqual({
      language: 'ko',
      original: '오늘 날씨 좋네요',
      translation: 'Hôm nay trời đẹp',
    })
    stream.close()
    vi.useRealTimers()
  })

  it('does not let my Korean swallow the next translated sentence', () => {
    // vnOnly mode: the wearer's Korean is not needed anywhere. It must not stay
    // in the buffer, where it would label (and suppress) the next sentence.
    const { stream, socket, h } = start({ hearKorean: false })
    socket.open()
    socket.settleSetup()
    socket.server({ inputTranscription: { text: '이거 얼마예요?', languageCode: 'ko-KR' } })
    socket.server({ interimInputTranscription: { text: 'Cái này' } })
    socket.server({ outputTranscription: { text: '이거 얼마예요?' } })
    socket.server({ turnComplete: true })
    expect(h.onFinal).toHaveBeenCalledTimes(1)
    expect(h.onFinal.mock.calls[0][0]).toMatchObject({ language: 'vi', translation: '이거 얼마예요?' })
    stream.close()
  })

  it('ignores my Korean when the phone does not need it', async () => {
    vi.useFakeTimers()
    const translateMine = vi.fn(async () => 'x')
    const { stream, socket, h } = start({ hearKorean: false, translateMine })
    socket.open()
    socket.settleSetup()
    socket.server({ inputTranscription: { text: '오늘 날씨 좋네요', languageCode: 'ko-KR' } })
    await vi.advanceTimersByTimeAsync(MINE_FLUSH_MS)
    expect(translateMine).not.toHaveBeenCalled()
    expect(h.onFinal).not.toHaveBeenCalled()
    stream.close()
    vi.useRealTimers()
  })

  it('ends the stream with audioStreamEnd and reopens a fresh session on resume', () => {
    const sink = fakeSink()
    const { sockets, make } = factoryOf()
    const h = handlers()
    const stream = startGeminiLiveStream(
      { apiKey: 'AIza_live', targetLang: 'vi', socketFactory: make, playAudio: true, audio: sink },
      h,
    )
    const socket = sockets[0]!
    socket.open()
    socket.settleSetup()

    stream.setPaused(true)
    const last = socket.frames().at(-1) as { realtimeInput: { audioStreamEnd?: boolean } }
    expect(last.realtimeInput.audioStreamEnd).toBe(true)
    expect(socket.closedWith).toBe(1000)
    expect(sink.stops).toBeGreaterThan(0)

    stream.setPaused(false)
    expect(sockets.length).toBe(2)
    expect(sockets[1]!.url).toContain('BidiGenerateContent')
    stream.close()
  })

  it('opens a fresh session when the server sends GoAway (60-minute cap)', () => {
    vi.useFakeTimers()
    const { sockets, make } = factoryOf()
    const stream = startGeminiLiveStream(
      { apiKey: 'AIza_live', targetLang: 'vi', socketFactory: make, retryMs: 10 },
      handlers(),
    )
    const first = sockets[0]!
    first.open()
    first.settleSetup()
    first.message({ goAway: { timeLeft: '50s' } })
    expect(sockets.length).toBe(1)
    vi.advanceTimersByTime(20)
    expect(sockets.length).toBe(2)
    expect(sockets[1]!.readyState).toBe(0)
    stream.close()
    vi.useRealTimers()
  })

  it('gives up when the setup answer never comes', () => {
    vi.useFakeTimers()
    const { sockets, make } = factoryOf()
    const h = handlers()
    const stream = startGeminiLiveStream(
      { apiKey: 'AIza_live', targetLang: 'vi', socketFactory: make, retryMs: 10 },
      h,
    )
    for (let i = 0; i < 3; i++) {
      expect(sockets[i]).toBeTruthy()
      sockets[i]!.open()
      vi.advanceTimersByTime(GEMINI_LIVE_SETUP_TIMEOUT_MS + 20)
    }
    expect(h.onStatus.mock.calls.some(([, detail]) => (detail ?? '').includes('Groq·Deepgram'))).toBe(true)
    stream.close()
    vi.useRealTimers()
  })

  it('says the free limit in Korean and points at Groq · Deepgram', () => {
    const { stream, socket, h } = start({ targetLang: 'vi', retryMs: 5 })
    socket.open()
    socket.drop(1013, 'Service unavailable')
    const message = h.onStatus.mock.calls.at(-1)?.[1] ?? ''
    expect(message).toContain('Groq·Deepgram')
    stream.close()
  })

  it('gives up after three sockets that never finished setup', () => {
    const { sockets, make } = factoryOf()
    const h = handlers()
    const stream = startGeminiLiveStream(
      { apiKey: 'AIza_live', targetLang: 'vi', socketFactory: make, retryMs: 0 },
      h,
    )
    vi.useFakeTimers()
    for (let i = 0; i < 3; i++) {
      const s = sockets[i]
      expect(s).toBeTruthy()
      s!.open()
      s!.drop(1007, 'Bad setup')
      vi.advanceTimersByTime(1)
    }
    vi.useRealTimers()
    expect(h.onStatus.mock.calls.some(([, detail]) => (detail ?? '').includes('키와 인터넷'))).toBe(true)
    stream.close()
  })

  it('refuses to start without a Gemini key', () => {
    const h = handlers()
    const { make } = factoryOf()
    const stream = startGeminiLiveStream({ apiKey: '  ', socketFactory: make }, h)
    expect(h.onStatus).toHaveBeenCalledWith('error', expect.stringContaining('Gemini API 키'))
    stream.close()
  })
})

describe('checkGeminiLiveKey', () => {
  it('asks the real WebSocket for ArrayBuffer frames (1.3.11)', () => {
    // The browser default is 'blob', which textOf cannot read; the factory must
    // switch it before the setup answer can arrive.
    class FakeWebSocket {
      binaryType = 'blob'
      constructor(readonly url: string) {}
    }
    const g = globalThis as { WebSocket?: unknown }
    const before = g.WebSocket
    g.WebSocket = FakeWebSocket
    try {
      const ws = browserLiveSocket('wss://example.test/ws') as unknown as {
        url: string
        binaryType: string
      }
      expect(ws.url).toBe('wss://example.test/ws')
      expect(ws.binaryType).toBe('arraybuffer')
    } finally {
      g.WebSocket = before
    }
  })

  it('sets binaryType on the check socket and reads an ArrayBuffer setupComplete (1.3.11)', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 1000)
    const s = sockets[0]!
    expect(s.binaryType).toBe('arraybuffer')
    s.open()
    s.onmessage?.({ data: jsonBytes({ setupComplete: {} }) })
    await expect(p).resolves.toContain('실시간 통역')
    expect(s.closedWith).toBe(1000)
  })

  it('still reads a Blob setupComplete when the host ignores binaryType (1.3.11)', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 1000)
    const s = sockets[0]!
    s.open()
    s.onmessage?.({ data: new Blob([JSON.stringify({ setupComplete: {} })]) })
    await expect(p).resolves.toContain('실시간 통역')
  })

  it('reads a Google error that arrives as a Blob frame (1.3.11)', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 1000)
    const s = sockets[0]!
    s.open()
    s.onmessage?.({ data: jsonBytes({ error: { code: 429, message: 'quota exceeded' } }) })
    await expect(p).rejects.toThrow(/무료 한도|Groq·Deepgram/)
  })

  it('resolves when the Live session finishes setup', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 1000)
    const s = sockets[0]!
    s.open()
    const setup = (s.frames()[0] as { setup: { inputAudioTranscription: unknown } }).setup
    expect(setup).toBeTruthy()
    // 1.3.10: the check sends the docs' setup, with no input language hint.
    expect(setup.inputAudioTranscription).toEqual({})
    s.settleSetup()
    await expect(p).resolves.toContain('실시간 통역')
    expect(s.closedWith).toBe(1000)
  })

  it('rejects with an actionable Korean message when the session is refused', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_bad', make, 1000)
    sockets[0]!.open()
    sockets[0]!.drop(1013, 'quota')
    await expect(p).rejects.toThrow(/Groq·Deepgram|무료 한도/)
  })

  it('rejects with the server’s own 1007 reason and no key/network advice (1.3.12)', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 1000)
    const s = sockets[0]!
    s.open()
    s.drop(1007, 'Unknown name "response_modalities" at \'setup.generation_config\'')
    await expect(p).rejects.toThrow(
      'Gemini Live가 설정을 거부했습니다 (1007): Unknown name "response_modalities" at \'setup.generation_config\'',
    )
    await expect(p).rejects.not.toThrow('401/403')
  })

  it('keeps the key/network advice for a close that is not a refused setup (1.3.12)', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 1000)
    const s = sockets[0]!
    s.open()
    s.drop(1008, 'Session closed due to client inactivity.')
    await expect(p).rejects.toThrow('401/403')
  })

  it('blames the WebSocket/network when the socket never opened (1.3.10)', async () => {
    const { make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 20)
    await expect(p).rejects.toThrow(
      'Gemini Live 서버 연결(WebSocket) 시간이 초과됐습니다. 네트워크/VPN 상태를 확인하세요.',
    )
  })

  it('blames setupComplete when the socket opened but the setup was not answered (1.3.10)', async () => {
    const { sockets, make } = factoryOf()
    const p = checkGeminiLiveKey('AIza_live', make, 20)
    sockets[0]!.open()
    await expect(p).rejects.toThrow('Gemini Live 연결은 열렸지만 설정(setupComplete) 응답이 없습니다.')
    expect(sockets[0]!.closedWith).toBe(1000)
  })
})

describe('createAudioSink', () => {
  it('schedules each chunk in order and stops everything at once', () => {
    const started: number[] = []
    const stopped: number[] = []
    const ctx: LiveAudioContextLike = {
      currentTime: 0,
      destination: {},
      createBuffer: (_c, length) => ({ getChannelData: () => new Float32Array(length) }),
      createBufferSource: () => ({
        buffer: null,
        connect: () => undefined,
        start: (when?: number) => started.push(when ?? 0),
        stop: () => stopped.push(1),
      }),
    }
    const sink = createAudioSink(() => ctx)!
    sink.enqueue(new Int16Array(2400)) // 0.1 s at 24 kHz
    sink.enqueue(new Int16Array(2400))
    expect(started.length).toBe(2)
    expect(started[1]).toBeGreaterThan(started[0])
    sink.stop()
    expect(stopped.length).toBe(2)
  })

  it('reports no voice when the host has no Web Audio, so the phone can read', () => {
    expect(createAudioSink(() => null)).toBeNull()
    expect(
      createAudioSink(() => {
        throw new Error('blocked')
      }),
    ).toBeNull()
  })
})

describe('settings · engine', () => {
  it('saves the Gemini 4 Live engine and its model', () => {
    const s = parseSettings(JSON.stringify({ engine: 'gemini-live', geminiKey: ' AIza_1 ' }))
    expect(s.engine).toBe('gemini-live')
    expect(s.geminiKey).toBe('AIza_1')
    expect(s.geminiLiveModel).toBe(GEMINI_LIVE_MODEL)
    expect(parseSettings(JSON.stringify({ engine: 'gemini-live', geminiLiveModel: ' ' })).geminiLiveModel).toBe(
      GEMINI_LIVE_MODEL,
    )
  })

  it('keeps an unknown engine on Groq', () => {
    expect(parseSettings(JSON.stringify({ engine: 'gemini-live-2' })).engine).toBe('groq')
  })

  it('names and keys the new engine like the others', () => {
    const s: Settings = { ...DEFAULT_SETTINGS, engine: 'gemini-live', geminiKey: 'AIza_1' }
    expect(engineKey(s)).toBe('AIza_1')
    expect(engineLabel(s)).toBe('Gemini 4 Live')
    expect(isUtteranceEngine(s)).toBe(false)
    expect(missingKeyMessage({ ...s, geminiKey: '' })).toContain('Gemini API 키')
    expect(DEFAULT_SETTINGS.engine).toBe('groq')
  })
})

// Keep vitest's fake timers from leaking between tests if one fails mid-way.
beforeEach(() => vi.useRealTimers())
afterEach(() => vi.useRealTimers())

describe('friendlyCloseReason (observed at the real endpoint)', () => {
  it('says an invalid key in Korean', () => {
    // The endpoint answered our probe with exactly this close reason.
    expect(friendlyCloseReason(1007, 'API key not valid. Please pass a valid API key.')).toContain(
      '키가 올바르지 않습니다',
    )
  })

  it('shows Google’s own reason for a refused setup (1.3.12)', () => {
    // 1007 covers 400 INVALID_ARGUMENT / FAILED_PRECONDITION: the reason names
    // the field or model that was refused, and that is the diagnosis.
    expect(friendlyCloseReason(1007, 'Unknown name "translation_config" at \'setup\'')).toBe(
      'Gemini Live가 설정을 거부했습니다 (1007): Unknown name "translation_config" at \'setup\'',
    )
    expect(friendlyCloseReason(1007, 'models/gemini-2.5-flash-live is not found')).toBe(
      'Gemini Live가 설정을 거부했습니다 (1007): models/gemini-2.5-flash-live is not found',
    )
  })

  it('keeps one clean line of the reason and still names the model when there is none (1.3.12)', () => {
    expect(friendlyCloseReason(1007, '  Bad\n setup\tparameter  ')).toBe(
      'Gemini Live가 설정을 거부했습니다 (1007): Bad setup parameter',
    )
    expect(friendlyCloseReason(1007, '')).toContain('gemini-4-live-translate')
    expect(friendlyCloseReason(1007, undefined)).not.toContain('(1007):')
  })

  it('keeps the quota advice ahead of the generic close text', () => {
    expect(friendlyCloseReason(1013, 'Service is currently unavailable')).toContain('Groq·Deepgram')
    expect(friendlyCloseReason(1000, '')).toContain('연결이 끊겼습니다')
  })
})
