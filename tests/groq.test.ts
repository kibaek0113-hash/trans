import { describe, expect, it } from 'vitest'
import {
  buildChatRequest,
  buildTranscriptionForm,
  CHAT_SYSTEM,
  checkApiKey,
  classify,
  GROQ_CHAT_MODEL,
  GROQ_FAST_CHAT_MODEL,
  GROQ_STT_MODEL,
  GroqError,
  isNoise,
  isRepetitive,
  parseChat,
  parseTranscription,
  translateUtterance,
  translateText,
  transcribeAudio,
} from '../src/groq'
import { engineKey, hasEngineKey, errorInfo, translateAudio, checkEngineKey } from '../src/engine'
import { DEFAULT_SETTINGS, type Settings } from '../src/settings'

const stt = (body: Record<string, unknown>) => new Response(JSON.stringify(body), { status: 200 })
const chat = (translation: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translation }) } }] }), {
    status: 200,
  })

describe('classify', () => {
  it('accepts Vietnamese with or without diacritics', () => {
    expect(classify('Cái này bao nhiêu tiền?', 'Vietnamese')).toBe('vi')
    expect(classify('Cái này bao nhiêu tiền?')).toBe('vi')
    expect(classify('bao nhieu tien', 'vi')).toBe('vi')
    expect(classify('khong duoc')).toBe('vi')
  })

  it('keeps Korean as Korean', () => {
    expect(classify('얼마예요?', 'ko')).toBe('ko')
    expect(classify('감사합니다')).toBe('ko')
    expect(classify('Thank you', 'Korean')).toBe('other')
  })

  it('drops broadcast and hallucinated noise', () => {
    expect(classify('Thank you.')).toBe('other')
    expect(classify('MBC')).toBe('other')
    expect(classify('시청해 주셔서 감사합니다')).toBe('other')
    expect(classify('')).toBe('other')
    expect(classify('Thank you for watching!')).toBe('other')
    expect(classify('một hai ba')).toBe('other')
    expect(classify('cảm ơn nhiều', 'vi')).toBe('vi')
  })

  it('drops other languages', () => {
    expect(classify('你好，多少钱', 'zh')).toBe('other')
    expect(classify('สวัสดีครับ', 'th')).toBe('other')
    expect(classify('Hello, how much is this?', 'en')).toBe('other')
  })

  it('drops a Whisper no-speech segment', () => {
    expect(classify('Xin chào', 'vi', 0.9)).toBe('other')
  })

  it('drops repetitive garbage', () => {
    expect(isRepetitive('cảm ơn cảm ơn cảm ơn cảm ơn cảm ơn cảm ơn cảm ơn cảm ơn cảm ơn')).toBe(true)
    expect(isNoise('Xin chào bạn')).toBe(false)
  })
})

describe('transcription parsing', () => {
  it('reads text, language and no_speech probability', () => {
    const t = parseTranscription({
      text: ' Bao nhiêu tiền? ',
      language: 'Vietnamese',
      segments: [{ no_speech_prob: 0.01 }],
    })
    expect(t.text).toBe('Bao nhiêu tiền?')
    expect(t.language).toBe('Vietnamese')
    expect(t.noSpeechProb).toBe(0.01)
  })

  it('survives an empty answer', () => {
    expect(parseTranscription({})).toMatchObject({ text: '' })
  })
})

describe('requests', () => {
  it('posts wav audio as a multipart form with the turbo model and verbose json', () => {
    const form = buildTranscriptionForm(new Uint8Array(100), GROQ_STT_MODEL)
    expect(form.get('model')).toBe('whisper-large-v3-turbo')
    expect(form.get('response_format')).toBe('verbose_json')
    const file = form.get('file') as File
    expect(file).toBeTruthy()
    expect(file.type).toBe('audio/wav')
  })

  it('asks for a JSON translation and numbers the progress flag', () => {
    const req = buildChatRequest('Bao nhiêu tiền?', 'vi', GROQ_CHAT_MODEL) as {
      model: string
      messages: { content: string }[]
      response_format: { type: string }
    }
    expect(req.model).toBe(GROQ_CHAT_MODEL)
    expect(req.response_format.type).toBe('json_object')
    expect(req.messages[0].content).toBe(CHAT_SYSTEM)
    expect(req.messages[1].content).toContain('language: vi')
    expect(req.messages[1].content).toContain('progress: final')
  })

  it('parses the chat answer, tolerating a bare sentence', () => {
    expect(
      parseChat({ choices: [{ message: { content: '{"translation":"얼마예요?"}' } }] }),
    ).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '"얼마예요?"' } }] })).toBe('얼마예요?')
    expect(parseChat({})).toBe('')
  })
})

describe('translateUtterance', () => {
  const pcm = new Int16Array(800).fill(500)

  it('recognises, classifies, then translates and returns Korean', async () => {
    const calls: string[] = []
    let auth = ''
    let userContent = ''
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push(url)
      if (url.endsWith('/audio/transcriptions')) {
        auth = (init.headers as Record<string, string>).Authorization
        return stt({ text: 'Cái này bao nhiêu tiền?', language: 'Vietnamese', segments: [{ no_speech_prob: 0.01 }] })
      }
      const body = JSON.parse(String(init.body)) as { messages: { content: string }[] }
      userContent = body.messages[1].content
      return chat('이거 얼마예요?')
    }) as unknown as typeof fetch

    const r = await translateUtterance(pcm, 'gsk_test', { allowKorean: true }, fetchFn)
    expect(r).toEqual({ language: 'vi', original: 'Cái này bao nhiêu tiền?', translation: '이거 얼마예요?' })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('api.groq.com/openai/v1/audio/transcriptions')
    expect(calls[1]).toContain('/chat/completions')
    expect(auth).toBe('Bearer gsk_test')
    expect(userContent.normalize('NFC').toLowerCase()).toContain('bao nhiêu tiền?'.normalize('NFC'))
  })

  it('never translates or shows a non-Vietnamese utterance', async () => {
    let chatCalls = 0
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Thank you.', language: 'English' })
      chatCalls++
      return chat('감사합니다')
    }) as unknown as typeof fetch
    const r = await translateUtterance(pcm, 'k', {}, fetchFn)
    expect(r.language).toBe('other')
    expect(r.translation).toBe('')
    expect(chatCalls).toBe(0)
  })

  it('does not spend a translation on Korean in Vietnamese-only mode', async () => {
    let chatCalls = 0
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: '얼마예요?', language: 'Korean' })
      chatCalls++
      return chat('Bao nhiêu tiền?')
    }) as unknown as typeof fetch
    const off = await translateUtterance(pcm, 'k', {}, fetchFn)
    expect(off).toEqual({ language: 'ko', original: '얼마예요?', translation: '' })
    expect(chatCalls).toBe(0)

    const on = await translateUtterance(pcm, 'k', { allowKorean: true }, fetchFn)
    expect(on.translation).toBe('Bao nhiêu tiền?')
    expect(chatCalls).toBe(1)
  })

  it('uses the fast model for snapshots and the accurate one for the sentence', async () => {
    const models: string[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      models.push((JSON.parse(String(init.body)) as { model: string }).model)
      return chat('얼마예요?')
    }) as unknown as typeof fetch
    await translateUtterance(pcm, 'k', { partial: true }, fetchFn)
    await translateUtterance(pcm, 'k', {}, fetchFn)
    expect(models).toEqual([GROQ_FAST_CHAT_MODEL, GROQ_CHAT_MODEL])
  })

  it('turns HTTP failures into Korean messages and marks a bad key fatal', async () => {
    const unauthorised = (async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 })) as unknown as typeof fetch
    await expect(transcribeAudio(pcm, 'bad', GROQ_STT_MODEL, unauthorised)).rejects.toMatchObject({
      fatal: true,
    })

    const limited = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch
    await expect(transcribeAudio(pcm, 'k', GROQ_STT_MODEL, limited)).rejects.toMatchObject({ fatal: false })
  })

  it('reports a broken connection in Korean', async () => {
    const offline = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    const err = await translateText('xin chào', 'vi', 'k', GROQ_CHAT_MODEL, false, offline).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GroqError)
    expect((err as GroqError).message).toContain('인터넷')
  })
})

describe('checkApiKey', () => {
  it('lists models with the bearer key and reports what is usable', async () => {
    let seen: RequestInit | null = null
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seen = init
      return new Response(
        JSON.stringify({ data: [{ id: 'whisper-large-v3-turbo' }, { id: 'llama-3.3-70b-versatile' }] }),
        { status: 200 },
      )
    }) as unknown as typeof fetch
    const msg = await checkApiKey('gsk_abc', fetchFn)
    expect(msg).toContain('정상')
    expect(msg).toContain('음성인식')
    expect((seen!.headers as Record<string, string>).Authorization).toBe('Bearer gsk_abc')
  })

  it('explains a rejected key', async () => {
    const fetchFn = (async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 })) as unknown as typeof fetch
    const err = await checkApiKey('bad', fetchFn).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GroqError)
    expect((err as GroqError).message).toContain('Groq API 키')
  })
})

describe('engine selection', () => {
  const base: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_1', geminiKey: 'AIza_1' }

  it('picks the key of the chosen engine', () => {
    expect(engineKey({ ...base, engine: 'groq' })).toBe('gsk_1')
    expect(engineKey({ ...base, engine: 'gemini' })).toBe('AIza_1')
    expect(hasEngineKey({ ...base, engine: 'gemini', geminiKey: '' })).toBe(false)
  })

  it('routes audio to Groq by default', async () => {
    const urls: string[] = []
    const fetchFn = (async (url: string) => {
      urls.push(url)
      return url.includes('audio/transcriptions')
        ? stt({ text: 'Xin chào', language: 'vi' })
        : chat('안녕하세요')
    }) as unknown as typeof fetch
    const r = await translateAudio(new Int16Array(800), base, {}, fetchFn)
    expect(r.translation).toBe('안녕하세요')
    expect(urls[0]).toContain('api.groq.com')
  })

  it('checks the key of the chosen engine', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ displayName: 'Gemini Flash Lite' }), { status: 200 })) as
      unknown as typeof fetch
    expect(await checkEngineKey({ ...base, engine: 'gemini' }, fetchFn)).toContain('Gemini Flash Lite')
  })

  it('reads fatal flags from either engine error', () => {
    expect(errorInfo(new GroqError('x', true))).toEqual({ message: 'x', fatal: true })
    expect(errorInfo(new Error('plain'))).toEqual({ message: 'plain', fatal: false })
  })
})
