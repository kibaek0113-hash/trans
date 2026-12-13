// Tests for the Deepgram live engine: the URL it opens, the key it carries, what
// it lets through to the translator, and how the socket is kept alive, paused,
// dropped and re-opened.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GeminiResult } from '../src/gemini'
import {
  authProtocols,
  buildListenUrl,
  checkDeepgramKey,
  DEEPGRAM_FALLBACK_MODEL,
  DEEPGRAM_MODEL,
  DeepgramError,
  INTERIM_MIN_GAP_MS,
  KEEPALIVE_MS,
  listenConfig,
  makeTextTranslator,
  MIN_CONFIDENCE,
  BROADCAST_MIN_CONFIDENCE,
  minConfidenceFor,
  parseDeepgramMessage,
  startDeepgramStream,
  usableTranscript,
  type DeepgramSocket,
  type SocketFactory,
} from '../src/deepgram'
import { DEFAULT_SETTINGS, type Settings } from '../src/settings'
import { GROQ_FAST_CHAT_MODEL } from '../src/groq'

/** One fake socket: the test decides when it opens, drops or receives. */
class FakeSocket implements DeepgramSocket {
  readyState = 0
  sent: (string | Uint8Array)[] = []
  closedWith: number | null = null
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}

  send(data: string | ArrayBufferLike | ArrayBufferView) {
    this.sent.push(data as string | Uint8Array)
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

  drop(code = 1011) {
    this.readyState = 3
    this.onclose?.({ code })
  }

  get controls(): { type?: string }[] {
    return this.sent.filter((s) => typeof s === 'string').map((s) => JSON.parse(s as string))
  }
}

function harness() {
  const sockets: FakeSocket[] = []
  const factory: SocketFactory = (url, protocols) => {
    const s = new FakeSocket(url, protocols)
    sockets.push(s)
    return s
  }
  return { sockets, factory }
}

function results(text: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'Results',
    is_final: false,
    speech_final: false,
    channel: { alternatives: [{ transcript: text, confidence: 0.95 }] },
    ...extra,
  }
}

interface Collected {
  interims: { r: GeminiResult; key: string }[]
  finals: { r: GeminiResult; key: string }[]
  statuses: { s: string; detail?: string }[]
  busy: number[]
}

function collect() {
  const out: Collected = { interims: [], finals: [], statuses: [], busy: [] }
  return {
    out,
    handlers: {
      onInterim: (r: GeminiResult, key: string) => out.interims.push({ r, key }),
      onFinal: (r: GeminiResult, key: string) => out.finals.push({ r, key }),
      onStatus: (s: string, detail?: string) => out.statuses.push({ s, detail }),
      onBusy: (n: number) => out.busy.push(n),
    },
  }
}

const flush = () => new Promise((r) => setImmediate(r))

afterEach(() => {
  vi.useRealTimers()
})

describe('listen URL', () => {
  it('asks for 16 kHz mono PCM with interim results and sentence endpointing', () => {
    const url = buildListenUrl()
    expect(url.startsWith('wss://api.deepgram.com/v1/listen?')).toBe(true)
    const q = new URL(url).searchParams
    expect(q.get('model')).toBe('nova-3')
    expect(q.get('language')).toBe('vi')
    expect(q.get('encoding')).toBe('linear16')
    expect(q.get('sample_rate')).toBe('16000')
    expect(q.get('channels')).toBe('1')
    expect(q.get('interim_results')).toBe('true')
    expect(q.get('punctuate')).toBe('true')
    expect(q.get('smart_format')).toBe('true')
    expect(q.get('endpointing')).toBe('350')
  })

  it('uses the monolingual Vietnamese model for the lens, multilingual when I speak too', () => {
    expect(listenConfig('vnOnly')).toEqual({ model: DEEPGRAM_MODEL, language: 'vi', languageHint: [] })
    const both = listenConfig('both')
    expect(both).toEqual({ model: DEEPGRAM_MODEL, language: 'multi', languageHint: ['vi', 'ko'] })
    const q = new URL(buildListenUrl(both)).searchParams
    expect(q.get('language')).toBe('multi')
    expect(q.getAll('language_hint')).toEqual(['vi', 'ko'])
    // nova-2 has no Vietnamese multilingual mode: keep it Vietnamese-only.
    expect(listenConfig('both', DEEPGRAM_FALLBACK_MODEL).language).toBe('vi')
  })

  it('asks for Korean too when my Korean goes on the lens', () => {
    expect(listenConfig('vnOnly', DEEPGRAM_MODEL, true)).toEqual({
      model: DEEPGRAM_MODEL,
      language: 'multi',
      languageHint: ['vi', 'ko'],
    })
    // Conversation with nothing of mine on the lens stays monolingual.
    expect(listenConfig('vnOnly', DEEPGRAM_MODEL, false).language).toBe('vi')
  })

  it('listens to the chosen language, and to multi only when it must (1.3.4)', () => {
    // A chosen language is asked for monolingually: the more accurate model.
    expect(listenConfig('vnOnly', DEEPGRAM_MODEL, false, 'de')).toEqual({
      model: DEEPGRAM_MODEL,
      language: 'de',
      languageHint: [],
    })
    expect(listenConfig('vnOnly', DEEPGRAM_MODEL, false, 'ru').language).toBe('ru')
    // auto: Deepgram detects; the transcript's script names it afterwards.
    expect(listenConfig('vnOnly', DEEPGRAM_MODEL, false, 'auto')).toEqual({
      model: DEEPGRAM_MODEL,
      language: 'multi',
      languageHint: [],
    })
    // … plus Korean when my own speech has to be recognised too.
    expect(listenConfig('both', DEEPGRAM_MODEL, false, 'auto').languageHint).toEqual(['ko'])
    // Both directions in German -> multilingual with both languages hinted.
    expect(listenConfig('both', DEEPGRAM_MODEL, false, 'de')).toEqual({
      model: DEEPGRAM_MODEL,
      language: 'multi',
      languageHint: ['de', 'ko'],
    })
    // nova-2's multi is Spanish + English only, so it stays on the language.
    expect(listenConfig('both', DEEPGRAM_FALLBACK_MODEL, false, 'de').language).toBe('de')
    expect(listenConfig('both', DEEPGRAM_FALLBACK_MODEL, false, 'auto').language).toBe('en')
    // A saved nova-2 is raised to nova-3 only where nova-2 cannot listen.
    expect(listenConfig('vnOnly', DEEPGRAM_FALLBACK_MODEL, false, 'ar')).toEqual({
      model: 'nova-3',
      language: 'ar',
      languageHint: [],
    })
    expect(listenConfig('vnOnly', DEEPGRAM_FALLBACK_MODEL, false, 'vi').model).toBe('nova-2')
  })

  it('carries the key as the token subprotocol a WebView can send', () => {
    expect(authProtocols('dg_KEY')).toEqual(['token', 'dg_KEY'])
  })
})

describe('messages', () => {
  it('reads a transcript, its confidence and both flags', () => {
    expect(parseDeepgramMessage(JSON.stringify(results('Xin chào', { is_final: true, speech_final: true })))).toEqual({
      kind: 'results',
      text: 'Xin chào',
      confidence: 0.95,
      isFinal: true,
      speechFinal: true,
    })
  })

  it('treats a result without alternatives as empty speech', () => {
    const ev = parseDeepgramMessage(JSON.stringify({ type: 'Results', channel: { alternatives: [] } }))
    expect(ev).toEqual({ kind: 'results', text: '', confidence: 1, isFinal: false, speechFinal: false })
  })

  it('reads metadata, errors and binary frames', () => {
    expect(parseDeepgramMessage('{"type":"Metadata"}')).toEqual({ kind: 'metadata' })
    expect(parseDeepgramMessage('{"type":"Error","message":"bad model"}')).toEqual({
      kind: 'error',
      message: 'bad model',
    })
    expect(parseDeepgramMessage('{"type":"UtteranceEnd"}')).toEqual({ kind: 'other' })
    const bytes = new TextEncoder().encode('{"type":"Metadata"}').buffer
    expect(parseDeepgramMessage(bytes)).toEqual({ kind: 'metadata' })
    expect(parseDeepgramMessage('not json')).toBeNull()
    expect(parseDeepgramMessage(123)).toBeNull()
  })
})

describe('what is worth translating', () => {
  it('keeps Vietnamese sentences, with or without tone marks', () => {
    expect(usableTranscript('Cái này bao nhiêu tiền?', 0.9)).toBe(true)
    expect(usableTranscript('bao nhieu tien', 0.9)).toBe(true)
  })

  it('keeps my Korean too, so both-languages mode still works', () => {
    expect(usableTranscript('이거 얼마예요?', 0.9)).toBe(true)
  })

  it('drops noise, filler, non-Vietnamese and very low confidence', () => {
    expect(usableTranscript('', 1)).toBe(false)
    expect(usableTranscript('a', 1)).toBe(false)
    expect(usableTranscript('thank you', 1)).toBe(false)
    expect(usableTranscript('你好', 1)).toBe(false)
    expect(usableTranscript('một hai ba', 1)).toBe(false)
    expect(usableTranscript('Bao nhiêu tiền?', MIN_CONFIDENCE - 0.01)).toBe(false)
    expect(usableTranscript('Bao nhiêu tiền?', MIN_CONFIDENCE)).toBe(true)
  })

  it('keeps faint broadcast lines that a conversation would throw away', () => {
    // A TV across the room scores 0.2–0.4 on Deepgram even when the line is
    // clear Vietnamese: conversation mode drops it, broadcast mode keeps it.
    expect(usableTranscript('Bao nhiêu tiền?', 0.3)).toBe(false)
    expect(usableTranscript('Bao nhiêu tiền?', 0.3, minConfidenceFor('broadcast'))).toBe(true)
    expect(usableTranscript('Bao nhiêu tiền?', BROADCAST_MIN_CONFIDENCE, minConfidenceFor('broadcast'))).toBe(true)
    expect(usableTranscript('Bao nhiêu tiền?', 0.1, minConfidenceFor('broadcast'))).toBe(false)
    // Noise rules are unchanged: a faint line still has to be Vietnamese.
    expect(usableTranscript('thank you', 0.9, minConfidenceFor('broadcast'))).toBe(false)
  })

  it('has one confidence floor per listening scene', () => {
    expect(minConfidenceFor()).toBe(MIN_CONFIDENCE)
    expect(minConfidenceFor('conversation')).toBe(0.45)
    expect(minConfidenceFor('broadcast')).toBe(0.2)
    expect(BROADCAST_MIN_CONFIDENCE).toBeLessThan(MIN_CONFIDENCE)
  })
})

describe('live stream', () => {
  function live(overrides: Partial<Parameters<typeof startDeepgramStream>[0]> = {}) {
    const { sockets, factory } = harness()
    const { out, handlers } = collect()
    const translate = vi.fn(async (text: string) => `번역:${text}`)
    const stream = startDeepgramStream(
      { apiKey: 'dg_KEY', translate, socketFactory: factory, ...overrides },
      handlers,
    )
    return { stream, sockets, out, translate, handlers }
  }

  it('opens one socket with the key and sends mic audio as raw bytes', () => {
    const { stream, sockets } = live()
    expect(sockets).toHaveLength(1)
    expect(sockets[0].protocols).toEqual(['token', 'dg_KEY'])
    expect(sockets[0].url).toContain('language=vi')
    sockets[0].open()
    const chunk = new Uint8Array([0, 1, 2, 3])
    stream.sendPcm(chunk)
    expect(sockets[0].sent).toContain(chunk)
    stream.close()
  })

  it('holds the first moments of audio while the socket is still connecting', () => {
    const { stream, sockets } = live()
    const early = new Uint8Array([7, 7])
    stream.sendPcm(early)
    expect(sockets[0].sent).toHaveLength(0)
    sockets[0].open()
    expect(sockets[0].sent[0]).toBe(early)
    stream.close()
  })

  it('translates an interim line once and throttles the next updates', async () => {
    let clock = 10_000
    const { stream, sockets, out, translate } = live({ now: () => clock })
    sockets[0].open()

    sockets[0].message(results('Xin chào'))
    await flush()
    expect(out.interims).toHaveLength(1)
    expect(out.interims[0].r).toMatchObject({ language: 'vi', original: 'Xin chào', translation: '번역:Xin chào' })
    expect(translate).toHaveBeenCalledTimes(1)

    // Same text, and a revision after 300 ms: both skip.
    sockets[0].message(results('Xin chào'))
    clock += 300
    sockets[0].message(results('Xin chào bạn'))
    await flush()
    expect(translate).toHaveBeenCalledTimes(1)

    // Grown text after the minimum gap goes out, and replaces the same line.
    clock += INTERIM_MIN_GAP_MS
    sockets[0].message(results('Xin chào bạn ơi'))
    await flush()
    expect(translate).toHaveBeenCalledTimes(2)
    expect(out.interims[1].key).toBe(out.interims[0].key)
    expect(out.interims[1].r.translation).toBe('번역:Xin chào bạn ơi')
    stream.close()
  })

  it('never has two interim translations in flight', async () => {
    let release: ((t: string) => void) | undefined
    const translate = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve
        }),
    )
    const { sockets, out } = live({ translate, now: (() => { let t = 1000; return () => (t += 1000) })() })
    sockets[0].open()

    sockets[0].message(results('Xin chào'))
    sockets[0].message(results('Xin chào bạn'))
    await flush()
    expect(translate).toHaveBeenCalledTimes(1)
    release?.('안녕하세요')
    await flush()
    expect(out.interims).toHaveLength(1)
  })

  it('does not translate interim lines when the live preview is off', async () => {
    const { stream, sockets, translate, out } = live()
    stream.setLivePreview(false)
    sockets[0].open()
    sockets[0].message(results('Xin chào'))
    await flush()
    expect(translate).not.toHaveBeenCalled()
    expect(out.interims).toHaveLength(0)
    stream.close()
  })

  it('commits final sentences with their translation, in speaking order', async () => {
    const { stream, sockets, out } = live()
    sockets[0].open()

    sockets[0].message(results('Xin chào', { is_final: true }))
    sockets[0].message(results('Cảm ơn', { is_final: true, speech_final: true }))
    await flush()
    await flush()

    expect(out.finals.map((f) => f.r.translation)).toEqual(['번역:Xin chào', '번역:Cảm ơn'])
    expect(out.finals.map((f) => f.r.language)).toEqual(['vi', 'vi'])
    // The waiter sees the busy count go up and back down.
    expect(out.busy[0]).toBe(1)
    expect(out.busy[out.busy.length - 1]).toBe(0)
    stream.close()
  })

  it('drops a very low confidence final line before translating it', async () => {
    const { stream, sockets, out, translate } = live()
    sockets[0].open()
    sockets[0].message(results('Cái này', { is_final: true, channel: { alternatives: [{ transcript: 'Cái này', confidence: 0.2 }] } }))
    await flush()
    expect(translate).not.toHaveBeenCalled()
    expect(out.finals[0].r).toEqual({ language: 'other', original: 'Cái này', translation: '' })
    stream.close()
  })

  it('keeps the same faint line in broadcast mode', async () => {
    const { stream, sockets, out, translate } = live({ scene: 'broadcast' })
    sockets[0].open()
    // A TV across the room: clear Vietnamese, low confidence.
    sockets[0].message(
      results('Bao nhiêu tiền?', {
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: 'Bao nhiêu tiền?', confidence: 0.3 }] },
      }),
    )
    await flush()
    expect(translate).toHaveBeenCalledWith('Bao nhiêu tiền?', 'final')
    expect(out.finals[0].r).toMatchObject({ language: 'vi', translation: '번역:Bao nhiêu tiền?' })
    stream.close()
  })

  it('keeps the translation on a sentence when the Groq key hits its limit (1.3.14)', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED' }
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).includes('api.groq.com')) {
        return new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 })
      }
      return new Response(JSON.stringify([[['얼마예요?', 'Bao nhiêu tiền?', null, null]]]), { status: 200 })
    })
    const { stream, sockets, out } = live({
      translate: makeTextTranslator(s, fetchFn as unknown as typeof fetch),
    })
    sockets[0].open()
    sockets[0].message(results('Bao nhiêu tiền?', { is_final: true, speech_final: true }))
    await flush()
    await flush()
    expect(out.finals).toHaveLength(1)
    expect(out.finals[0].r).toMatchObject({
      language: 'vi',
      original: 'Bao nhiêu tiền?',
      translation: '얼마예요?',
    })
    expect(out.statuses.some((x) => x.s === 'error')).toBe(false)
    stream.close()
  })

  it('filters noise that Deepgram heard as Vietnamese', async () => {
    const { stream, sockets, translate } = live()
    sockets[0].open()
    sockets[0].message(results('thank you', { is_final: true }))
    sockets[0].message(results('你好', { is_final: true }))
    await flush()
    expect(translate).not.toHaveBeenCalled()
    stream.close()
  })

  it('starts a new line after the speaker pauses', async () => {
    const { stream, sockets, out } = live()
    sockets[0].open()
    sockets[0].message(results('Xin chào', { is_final: true, speech_final: true }))
    sockets[0].message(results('Bao nhiêu tiền', { is_final: true, speech_final: true }))
    await flush()
    const keys = new Set(out.finals.map((f) => f.key))
    expect(keys.size).toBe(2)
    stream.close()
  })

  it('keeps an idle socket alive every five seconds', () => {
    vi.useFakeTimers()
    const { stream, sockets } = live()
    sockets[0].open()
    vi.advanceTimersByTime(KEEPALIVE_MS)
    expect(sockets[0].controls).toContainEqual({ type: 'KeepAlive' })
    stream.close()
  })

  it('does not keep-alive while audio is flowing', () => {
    vi.useFakeTimers()
    const { stream, sockets } = live()
    sockets[0].open()
    vi.advanceTimersByTime(KEEPALIVE_MS - 1000)
    stream.sendPcm(new Uint8Array([1, 2]))
    vi.advanceTimersByTime(KEEPALIVE_MS - 1000)
    expect(sockets[0].controls.filter((c) => c.type === 'KeepAlive')).toHaveLength(0)
    stream.close()
  })

  it('stops a stale "…" line when the socket dies', async () => {
    const { stream, sockets, out } = live()
    sockets[0].open()
    sockets[0].message(results('Xin chào'))
    await flush()
    const key = out.interims[0].key
    sockets[0].drop()
    expect(out.finals[0]).toMatchObject({ key, r: { original: '', translation: '' } })
    stream.close()
  })

  it('closes the stream on pause and opens a fresh one on resume', () => {
    vi.useFakeTimers()
    const { stream, sockets } = live()
    sockets[0].open()
    stream.setPaused(true)
    expect(sockets[0].controls).toContainEqual({ type: 'CloseStream' })
    // A paused stream that loses its socket must not reconnect.
    sockets[0].drop(1000)
    vi.advanceTimersByTime(5000)
    expect(sockets).toHaveLength(1)

    stream.setPaused(false)
    expect(sockets).toHaveLength(2)
    expect(sockets[1].protocols).toEqual(['token', 'dg_KEY'])
    stream.close()
  })

  it('reconnects by itself after a transient drop, keeping the model that worked', () => {
    vi.useFakeTimers()
    const { stream, sockets, out } = live()
    sockets[0].open()
    sockets[0].drop(1011)
    vi.advanceTimersByTime(1000)
    expect(sockets).toHaveLength(2)
    expect(sockets[1].url).toContain('model=nova-3')
    sockets[1].open()
    expect(out.statuses.some((s) => s.s === 'live')).toBe(true)
    stream.close()
  })

  it('asks for nova-2 on the next try when the first connect never opened', () => {
    vi.useFakeTimers()
    const { stream, sockets } = live()
    sockets[0].drop(1006)
    vi.advanceTimersByTime(1000)
    expect(sockets).toHaveLength(2)
    expect(sockets[1].url).toContain('model=nova-2')
    stream.close()
  })

  it('reports a refused key in Korean and stops after three connects that never opened', () => {
    vi.useFakeTimers()
    const { sockets, out, stream } = live()
    sockets[0].drop(1006)
    vi.advanceTimersByTime(1000)
    sockets[1].drop(1006)
    vi.advanceTimersByTime(1000)
    sockets[2].drop(1006)
    vi.advanceTimersByTime(5000)
    expect(sockets).toHaveLength(3)
    const last = out.statuses[out.statuses.length - 1]
    expect(last.s).toBe('error')
    expect(last.detail).toContain('401/403')
    expect(last.detail).toContain('Deepgram에 연결하지 못했습니다')
    stream.close()
  })

  it('explains a missing key instead of opening a socket', () => {
    const { sockets } = harness()
    const { out, handlers } = collect()
    const stream = startDeepgramStream({ apiKey: '   ', translate: async () => '', socketFactory: sockets as never }, handlers)
    expect(out.statuses[0]).toEqual({ s: 'error', detail: 'Deepgram API 키를 입력하세요 (설정 · 실시간 Deepgram).' })
    stream.sendPcm(new Uint8Array([1]))
    stream.close()
  })
})

describe('key check', () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

  it('reads the project list the key can see', async () => {
    const fetchFn = vi.fn(async () => ok({ projects: [{ project_id: 'a' }, { project_id: 'b' }] }))
    await expect(checkDeepgramKey(' dg_KEY ', fetchFn)).resolves.toBe('키가 정상입니다 · 프로젝트 2개')
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.headers).toEqual({ Authorization: 'Token dg_KEY' })
  })

  it('answers a rejected key in Korean', async () => {
    const fetchFn = vi.fn(async () => new Response('{"err_msg":"INVALID_AUTH"}', { status: 401 }))
    await expect(checkDeepgramKey('dg_BAD', fetchFn)).rejects.toThrow('Deepgram API 키가 올바르지 않습니다')
  })

  it('checks over the WebSocket when the REST call is blocked by CORS', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const { sockets, factory } = harness()
    const probe = checkDeepgramKey('dg_KEY', fetchFn, factory)
    await flush()
    expect(sockets).toHaveLength(1)
    expect(sockets[0].protocols).toEqual(['token', 'dg_KEY'])
    sockets[0].open()
    await expect(probe).resolves.toBe('키가 정상입니다 · 실시간 연결 확인')
    expect(sockets[0].closedWith).toBe(1000)
  })

  it('rejects a key the WebSocket refuses before it opens', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const { sockets, factory } = harness()
    const probe = checkDeepgramKey('dg_BAD', fetchFn, factory)
    await flush()
    sockets[0].drop(1006)
    await expect(probe).rejects.toBeInstanceOf(DeepgramError)
    await expect(probe).rejects.toThrow('401/403')
  })

  it('will not check an empty key', async () => {
    await expect(checkDeepgramKey('')).rejects.toThrow('Deepgram API 키를 입력하세요')
  })
})

describe('translation of a transcript line', () => {
  it('uses the Groq key the user already saved', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED', groqChatModel: 'llama-3.1-8b-instant' }
    const fetchFn = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: '얼마예요?' } }] }), { status: 200 }),
    )
    const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
    await expect(translate('Bao nhiêu tiền?', 'final')).resolves.toBe('얼마예요?')
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer gsk_SAVED')
  })

  it('uses the fast model for an interim line and the saved one for the final', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED' }
    const models: string[] = []
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      models.push((JSON.parse(String(init?.body)) as { model: string }).model)
      return new Response(JSON.stringify({ choices: [{ message: { content: '얼마예요?' } }] }), { status: 200 })
    })
    const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
    await translate('Bao nhiêu tiền?', 'interim')
    await translate('Bao nhiêu tiền?', 'final')
    expect(models).toEqual([GROQ_FAST_CHAT_MODEL, DEFAULT_SETTINGS.groqChatModel])
  })

  it('translates my Korean into Vietnamese with the same key', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED' }
    const fetchFn = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'Cái này bao nhiêu tiền?' } }] }), { status: 200 }),
    )
    const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
    await translate('이거 얼마예요?', 'final')
    const body = JSON.parse((fetchFn.mock.calls[0][1] as RequestInit).body as string)
    expect(body.messages[1].content).toContain('Translate to Vietnamese:')
  })

  it('translates my Korean into the selected language', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED', targetLang: 'de' }
    const fetchFn = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'Was kostet das?' } }] }), {
          status: 200,
        }),
    )
    const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
    await translate('이거 얼마예요?', 'final')
    const body = JSON.parse((fetchFn.mock.calls[0][1] as RequestInit).body as string)
    expect(body.messages[1].content).toContain('Translate to German:')
  })

  it('translates German speech into Korean for the lens', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED', targetLang: 'de' }
    const fetchFn = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ choices: [{ message: { content: '얼마예요?' } }] }), { status: 200 }),
    )
    const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
    await translate('Was kostet das?', 'final')
    const body = JSON.parse((fetchFn.mock.calls[0][1] as RequestInit).body as string)
    expect(body.messages[1].content).toContain('Translate to Korean (해요체):')
    expect(body.messages[1].content).toContain('Was kostet das?')
  })

  it('still translates with no Groq key, through the free public service', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: '' }
    const fetchFn = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify([[['안녕하세요', 'Xin chào', null, null]]]), { status: 200 }),
    )
    const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
    await expect(translate('Xin chào', 'final')).resolves.toBe('안녕하세요')
    expect((fetchFn.mock.calls[0][0] as string).startsWith('https://translate.googleapis.com/translate_a/single')).toBe(true)
  })

  it('falls back to MyMemory when Google answers nothing', async () => {
    const s: Settings = { ...DEFAULT_SETTINGS, groqKey: '' }
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).includes('translate.googleapis.com')) return new Response('', { status: 429 })
      return new Response(JSON.stringify({ responseData: { translatedText: '감사합니다' }, responseStatus: 200 }), {
        status: 200,
      })
    })
    const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
    await expect(translate('Cảm ơn', 'final')).resolves.toBe('감사합니다')
  })

  // 1.3.14: a Groq fault (429, model, key, network) used to reach the lens as an
  // empty line, so every sentence showed only `…` on the phone.
  describe('Groq fails with a key saved (1.3.14)', () => {
    const googleSays = (korean: string) =>
      new Response(JSON.stringify([[[korean, 'x', null, null]]]), { status: 200 })

    it('translates through Google when Groq answers 429', async () => {
      const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED' }
      const fetchFn = vi.fn(async (url: string) => {
        if (String(url).includes('api.groq.com')) {
          return new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 })
        }
        return googleSays('감사합니다')
      })
      const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
      await expect(translate('Cảm ơn', 'final')).resolves.toBe('감사합니다')
      expect(String(fetchFn.mock.calls[0][0])).toContain('api.groq.com')
      expect(String(fetchFn.mock.calls[1][0])).toContain('translate.googleapis.com')
    })

    it('translates through Google when the Groq call cannot reach the network', async () => {
      const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED' }
      const fetchFn = vi.fn(async (url: string) => {
        if (String(url).includes('api.groq.com')) throw new TypeError('Failed to fetch')
        return googleSays('안녕하세요')
      })
      const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
      await expect(translate('Xin chào', 'final')).resolves.toBe('안녕하세요')
    })

    it('translates through Google when the Groq model gives nothing back', async () => {
      const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED' }
      let googleCalls = 0
      const fetchFn = vi.fn(async (url: string) => {
        if (String(url).includes('api.groq.com/chat/completions')) {
          return new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 })
        }
        // The model list is down too, so translateText has no other model left.
        if (String(url).includes('api.groq.com')) return new Response('', { status: 500 })
        googleCalls++
        return googleSays('얼마예요?')
      })
      const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
      await expect(translate('Bao nhiêu tiền?', 'final')).resolves.toBe('얼마예요?')
      expect(googleCalls).toBe(1)
    })

    it('translates my Korean into the selected language through Google too', async () => {
      const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED', targetLang: 'de' }
      const fetchFn = vi.fn(async (url: string) => {
        if (String(url).includes('api.groq.com')) {
          return new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 })
        }
        return googleSays('Was kostet das?')
      })
      const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
      await expect(translate('이거 얼마예요?', 'final')).resolves.toBe('Was kostet das?')
      const free = String(fetchFn.mock.calls[1][0])
      expect(free).toContain('sl=ko')
      expect(free).toContain('tl=de')
    })

    it('still reports the reason when the free translators are empty too', async () => {
      const s: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_SAVED' }
      const fetchFn = vi.fn(async (url: string) => {
        if (String(url).includes('api.groq.com')) {
          return new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 })
        }
        return new Response('', { status: 429 })
      })
      const translate = makeTextTranslator(s, fetchFn as unknown as typeof fetch)
      await expect(translate('Cảm ơn', 'final')).rejects.toThrow('한도')
      // A snapshot is dropped instead: its failure must never stop the stream.
      await expect(translate('Cảm ơn', 'interim')).resolves.toBe('')
    })
  })
})
