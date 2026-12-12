import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildChatRequest,
  buildTranscriptionForm,
  cachedChatModel,
  CHAT_EMPTY_REMINDER,
  CHAT_PLAIN_REMINDER,
  CHAT_SYSTEM,
  checkApiKey,
  classify,
  cleanAnswer,
  describeGroqError,
  GROQ_CHAT_MODEL,
  GROQ_FAST_CHAT_MODEL,
  GROQ_STT_MODEL,
  GroqError,
  isJsonValidateFailure,
  isModelMissing,
  isNoise,
  isRepetitive,
  parseChat,
  parseTranscription,
  rankChatModels,
  rankSttModels,
  resetModelCache,
  suggestedChatModel,
  translateUtterance,
  translateFree,
  translateText,
  translateWithGoogle,
  translateWithMyMemory,
  transcribeAudio,
} from '../src/groq'
import { engineKey, hasEngineKey, errorInfo, translateAudio, checkEngineKey } from '../src/engine'
import { DEFAULT_SETTINGS, type Settings } from '../src/settings'

const stt = (body: Record<string, unknown>) => new Response(JSON.stringify(body), { status: 200 })
const chat = (translation: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: translation } }] }), {
    status: 200,
  })
const jsonChat = (translation: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translation }) } }] }), {
    status: 200,
  })
const models = (ids: string[]) => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 })
const blocked = (model: string) =>
  new Response(
    JSON.stringify({ error: { message: `The model '${model}' does not exist or you do not have access to it.` } }),
    { status: 400 },
  )

// Each test starts with an empty model cache, like a freshly opened app.
beforeEach(() => resetModelCache())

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
    expect(classify('Cái này bao nhiêu tiền?', 'vi', 0.95)).toBe('other')
  })

  it('keeps film dialogue that background music scored as uncertain speech', () => {
    // A movie's music and effects push real dialogue to 0.6–0.85; the old 0.6
    // cutoff dropped every such line before it could be translated.
    expect(classify('Cái này bao nhiêu tiền?', 'vi', 0.62)).toBe('vi')
    expect(classify('Anh ấy đang ở đâu?', 'vi', 0.8)).toBe('vi')
    expect(classify('Anh ấy đang ở đâu?', 'vi', 0.85)).toBe('vi')
    expect(classify('Anh ấy đang ở đâu?', 'vi', 0.86)).toBe('other')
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
    // Forcing a language would transcribe the wearer's Korean as Vietnamese.
    expect(form.get('language')).toBeNull()
    const file = form.get('file') as File
    expect(file).toBeTruthy()
    expect(file.type).toBe('audio/wav')
  })

  it('asks for the bare sentence and never for a JSON response format', () => {
    const req = buildChatRequest('Bao nhiêu tiền?', 'vi', GROQ_CHAT_MODEL) as {
      model: string
      messages: { role: string; content: string }[]
      response_format?: unknown
    }
    expect(req.model).toBe(GROQ_CHAT_MODEL)
    // 1.3.4: Groq shut down the Llama 4 names this app used to ask for (Maverick
    // on 2026-03-09, Scout on 2026-07-17) and llama-3.1/3.3 on 2026-08-16, so the
    // default is the model Groq recommends instead.
    expect(GROQ_CHAT_MODEL).toBe('openai/gpt-oss-120b')
    expect(GROQ_FAST_CHAT_MODEL).toBe('openai/gpt-oss-20b')
    // Groq validates JSON mode server-side and rejected small models' output.
    expect(req.response_format).toBeUndefined()
    expect(req.messages[0].content).toBe(CHAT_SYSTEM)
    expect(CHAT_SYSTEM).toContain('Output ONLY the translated sentence')
    expect(CHAT_SYSTEM).not.toContain('json_object')
    // An empty answer used to be allowed for anything that looked like noise or
    // a fragment, which is what left the lens on "번역 중…" during a film.
    expect(CHAT_SYSTEM).not.toContain('answer with nothing at all')
    expect(CHAT_SYSTEM.toLowerCase()).toContain('never answer with an empty message')
    // A metadata prompt (`language:` / `progress:` / `transcript:`) confused
    // small models into answering with nothing; the ask is now one plain line.
    expect(CHAT_SYSTEM).toMatch(/^You are a translator\. Translate the given text accurately/)
    // Natural spoken Korean for the lens, with obvious STT slips read as meant.
    expect(CHAT_SYSTEM).toContain('해요체')
    expect(CHAT_SYSTEM).toContain('natural')
    expect(CHAT_SYSTEM).toContain('typos')
    expect(req.messages[1].content).toBe('Translate to Korean (해요체):\nBao nhiêu tiền?')
    expect(req.messages[1].content).not.toContain('language: vi')
    expect(req.messages[1].content).not.toContain('progress:')
    expect(req.messages[1].content).not.toContain('transcript:')
  })

  it('asks for Vietnamese when the wearer spoke Korean', () => {
    const req = buildChatRequest('얼마예요?', 'ko', GROQ_CHAT_MODEL) as {
      messages: { role: string; content: string }[]
    }
    expect(req.messages[1].content).toBe('Translate to Vietnamese:\n얼마예요?')
    // The system prompt names the same target, so both halves agree.
    expect(req.messages[0].content).toContain('spoken Vietnamese if the language is Korean')
  })

  it('follows the selected language for my Korean (1.3.4 multilingual)', () => {
    const de = buildChatRequest('얼마예요?', 'ko', GROQ_CHAT_MODEL, false, false, false, 'de') as {
      messages: { role: string; content: string }[]
    }
    expect(de.messages[1].content).toBe('Translate to German:\n얼마예요?')
    expect(de.messages[0].content).toContain('spoken German if the language is Korean')
    // Anything the other person says is still Korean for the wearer.
    const fromDe = buildChatRequest('Was kostet das?', 'de', GROQ_CHAT_MODEL, false, false, false, 'de') as {
      messages: { role: string; content: string }[]
    }
    expect(fromDe.messages[1].content).toBe('Translate to Korean (해요체):\nWas kostet das?')
    // auto: my Korean becomes English, which every reader and free translator has.
    const auto = buildChatRequest('얼마예요?', 'ko', GROQ_CHAT_MODEL, false, false, false, 'auto') as {
      messages: { role: string; content: string }[]
    }
    expect(auto.messages[1].content).toBe('Translate to English:\n얼마예요?')
  })

  it('leaves room for a reasoning block before the sentence', () => {
    // 200 tokens ran out inside `<think>` on qwen3/gpt-oss and content came back "".
    const req = buildChatRequest('Bao nhiêu tiền?', 'vi', GROQ_CHAT_MODEL) as { max_tokens: number }
    expect(req.max_tokens).toBe(1024)
  })

  it('adds the plain-text reminder only on the retry', () => {
    const plain = buildChatRequest('Bao nhiêu tiền?', 'vi', GROQ_CHAT_MODEL, true) as {
      messages: { role: string; content: string }[]
    }
    const reminded = buildChatRequest('Bao nhiêu tiền?', 'vi', GROQ_CHAT_MODEL, true, true) as {
      messages: { role: string; content: string }[]
    }
    expect(plain.messages).toHaveLength(2)
    expect(reminded.messages).toHaveLength(3)
    expect(reminded.messages[2]).toEqual({ role: 'system', content: CHAT_PLAIN_REMINDER })
  })

  it('parses a plain sentence and unwraps JSON, fences and quotes anyway', () => {
    expect(parseChat({ choices: [{ message: { content: '얼마예요?' } }] })).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '  얼마예요?\n' } }] })).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '{"translation":"얼마예요?"}' } }] })).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '"얼마예요?"' } }] })).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '“얼마예요?”' } }] })).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '```json\n{"translation": "얼마예요?"}\n```' } }] })).toBe(
      '얼마예요?',
    )
    expect(parseChat({ choices: [{ message: { content: '```\n얼마예요?\n```' } }] })).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: 'translation: 얼마예요?' } }] })).toBe('얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '이거\n얼마예요?' } }] })).toBe('이거 얼마예요?')
    expect(parseChat({ choices: [{ message: { content: '{"translation":""}' } }] })).toBe('')
    expect(parseChat({})).toBe('')
    expect(parseChat({ choices: [{ message: { content: null } }] })).toBe('')
  })

  it('leaves a sentence that merely contains braces alone', () => {
    expect(cleanAnswer('{phở} 한 그릇 얼마예요?')).toBe('{phở} 한 그릇 얼마예요?')
  })

  it('strips a reasoning model thinking block instead of showing it', () => {
    expect(cleanAnswer('<think>người dùng hỏi giá</think>\n얼마예요?')).toBe('얼마예요?')
    expect(cleanAnswer('<THINK>reason</THINK>얼마예요?')).toBe('얼마예요?')
    expect(cleanAnswer('얼마예요?<think>done</think>')).toBe('얼마예요?')
    // Only the closing tag, and a block cut off before it closed.
    expect(cleanAnswer('why I chose this</think>얼마예요?')).toBe('얼마예요?')
    expect(cleanAnswer('<think>thinking and then the budget ran out')).toBe('')
    expect(
      parseChat({ choices: [{ message: { content: '<think>a</think>\n이거 얼마예요?' } }] }),
    ).toBe('이거 얼마예요?')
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

  it('uses the fast model for snapshots and the configured one for the sentence', async () => {
    const models: string[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      models.push((JSON.parse(String(init.body)) as { model: string }).model)
      return chat('얼마예요?')
    }) as unknown as typeof fetch
    await translateUtterance(pcm, 'k', { partial: true }, fetchFn)
    await translateUtterance(pcm, 'k', { chatModel: 'llama-3.3-70b-versatile' }, fetchFn)
    expect(models).toEqual([GROQ_FAST_CHAT_MODEL, 'llama-3.3-70b-versatile'])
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

  it('reads a JSON answer that a model produced anyway', async () => {
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      return jsonChat('이거 얼마예요?')
    }) as unknown as typeof fetch
    const r = await translateUtterance(pcm, 'k', {}, fetchFn)
    expect(r).toEqual({ language: 'vi', original: 'Bao nhiêu tiền?', translation: '이거 얼마예요?' })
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

describe('an empty answer to a valid transcript', () => {
  const pcm = new Int16Array(800).fill(500)

  it('is asked once more, with the empty-answer rule spelled out', async () => {
    let chatCalls = 0
    const bodies: { messages: { role: string; content: string }[] }[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      bodies.push(JSON.parse(String(init.body)))
      chatCalls++
      return chatCalls === 1 ? chat('') : chat('얼마예요?')
    }) as unknown as typeof fetch

    const r = await translateUtterance(pcm, 'k', {}, fetchFn)
    expect(r).toEqual({ language: 'vi', original: 'Bao nhiêu tiền?', translation: '얼마예요?' })
    expect(chatCalls).toBe(2)
    expect(bodies[1].messages[bodies[1].messages.length - 1]).toEqual({
      role: 'system',
      content: CHAT_EMPTY_REMINDER,
    })
  })

  it('never drops the sentence: the transcript goes up when every route is empty', async () => {
    const urls: string[] = []
    const gtx = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
    const fetchFn = (async (url: string) => {
      urls.push(url)
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Cái này bao nhiêu tiền?', language: 'vi' })
      if (url.endsWith('/models')) return models(['llama-3.1-8b-instant', 'openai/gpt-oss-20b'])
      if (url.includes('translate.googleapis.com')) return gtx([[]])
      return chat('')
    }) as unknown as typeof fetch

    const r = await translateUtterance(pcm, 'k', {}, fetchFn)
    expect(r.language).toBe('vi')
    expect(r.translation).toBe('[원문] Cái này bao nhiêu tiền?')
    // The same model with the reminder, a second model, then the public route.
    expect(urls.filter((u) => u.endsWith('/chat/completions'))).toHaveLength(3)
    expect(urls.some((u) => u.includes('translate.googleapis.com'))).toBe(true)
  })

  it('takes another chat model before giving up on Groq', async () => {
    const chatModels: string[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      if (url.endsWith('/models')) return models(['llama-3.1-8b-instant', 'openai/gpt-oss-20b'])
      if (url.includes('translate.googleapis.com')) throw new TypeError('blocked')
      const model = (JSON.parse(String(init.body)) as { model: string }).model
      chatModels.push(model)
      // The reasoning model on this key answers with nothing at all.
      return model === 'openai/gpt-oss-20b' ? chat('') : chat('이거 얼마예요?')
    }) as unknown as typeof fetch

    const out = await translateText('Bao nhiêu tiền?', 'vi', 'gsk_empty', 'openai/gpt-oss-20b', false, fetchFn)
    expect(out).toBe('이거 얼마예요?')
    expect(chatModels).toEqual(['openai/gpt-oss-20b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant'])
  })

  it('uses the free public translation before the Vietnamese original', async () => {
    const seen: string[] = []
    const fetchFn = (async (url: string) => {
      seen.push(url)
      if (url.includes('translate.googleapis.com')) {
        // The shape Google's gtx endpoint really answers with.
        return new Response(
          JSON.stringify([[["이거 얼마예요?", 'Bao nhiêu tiền?', null, null, 1]], null, 'vi']),
          { status: 200 },
        )
      }
      if (url.endsWith('/models')) return models(['llama-3.1-8b-instant'])
      return chat('')
    }) as unknown as typeof fetch

    const out = await translateText('Bao nhiêu tiền?', 'vi', 'gsk_gtx', GROQ_CHAT_MODEL, false, fetchFn)
    expect(out).toBe('이거 얼마예요?')
    const gtx = seen.find((u) => u.includes('translate.googleapis.com'))
    expect(gtx).toContain('sl=vi')
    expect(gtx).toContain('tl=ko')
    expect(gtx).toContain(`q=${encodeURIComponent('Bao nhiêu tiền?')}`)
  })

  it('asks the public route the other way round for Korean speech', async () => {
    let gtx = ''
    const fetchFn = (async (url: string) => {
      if (url.includes('translate.googleapis.com')) {
        gtx = url
        return new Response(JSON.stringify([[["Bao nhiêu tiền?", '얼마예요?']]]), { status: 200 })
      }
      return new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 })
    }) as unknown as typeof fetch

    expect(await translateWithGoogle('얼마예요?', 'ko', fetchFn)).toBe('Bao nhiêu tiền?')
    expect(gtx).toContain('sl=ko')
    expect(gtx).toContain('tl=vi')
  })

  it('survives a blocked, erroring or garbled public route', async () => {
    const refused = (async () => new Response('nope', { status: 403 })) as unknown as typeof fetch
    expect(await translateWithGoogle('Bao nhiêu tiền?', 'vi', refused)).toBe('')
    const offline = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    expect(await translateWithGoogle('Bao nhiêu tiền?', 'vi', offline)).toBe('')
    const garbled = (async () => new Response(JSON.stringify({ nothing: true }), { status: 200 })) as unknown as typeof fetch
    expect(await translateWithGoogle('Bao nhiêu tiền?', 'vi', garbled)).toBe('')
    expect(await translateWithGoogle('   ', 'vi', refused)).toBe('')
  })

  it('reads MyMemory when Google answers 429 for the whole network', async () => {
    const seen: string[] = []
    const fetchFn = (async (url: string) => {
      seen.push(url)
      if (url.includes('translate.googleapis.com')) {
        return new Response('<html><title>Sorry...</title></html>', { status: 429 })
      }
      return new Response(
        JSON.stringify({ responseData: { translatedText: '이거 얼마예요?' }, responseStatus: 200 }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    expect(await translateFree('Bao nhiêu tiền?', 'vi', fetchFn)).toBe('이거 얼마예요?')
    const mm = seen.find((u) => u.includes('api.mymemory.translated.net'))
    expect(mm).toContain(`q=${encodeURIComponent('Bao nhiêu tiền?')}`)
    expect(mm).toContain(encodeURIComponent('vi|ko'))
  })

  it('treats a MyMemory echo, quota notice or quota flag as no answer', async () => {
    const mm = (body: unknown) =>
      (async (url: string) =>
        url.includes('mymemory')
          ? new Response(JSON.stringify(body), { status: 200 })
          : new Response('', { status: 429 })) as unknown as typeof fetch

    expect(await translateWithMyMemory('Bao nhiêu tiền?', 'vi', mm({ responseData: { translatedText: 'Bao nhiêu tiền?' } }))).toBe('')
    expect(
      await translateWithMyMemory('Bao nhiêu tiền?', 'vi', mm({ responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' } })),
    ).toBe('')
    expect(await translateWithMyMemory('Bao nhiêu tiền?', 'vi', mm({ responseData: { translatedText: 'x' }, quotaFinished: true }))).toBe('')
    expect(await translateWithMyMemory('Bao nhiêu tiền?', 'vi', mm({ responseData: { translatedText: 'x' }, responseStatus: 403 }))).toBe('')
  })

  it('does not spend a second request on an empty snapshot', async () => {
    let chatCalls = 0
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      if (url.endsWith('/models')) return models(['llama-3.1-8b-instant', 'openai/gpt-oss-20b'])
      if (url.includes('translate.googleapis.com')) throw new TypeError('should not be fetched')
      chatCalls++
      return chat('')
    }) as unknown as typeof fetch

    const r = await translateUtterance(pcm, 'k', { partial: true }, fetchFn)
    expect(chatCalls).toBe(1)
    expect(r).toMatchObject({ language: 'vi', translation: '' })
  })
})

describe('Groq JSON validator failures', () => {
  const pcm = new Int16Array(800).fill(500)
  // The exact 400 Groq answered on the glasses until response_format was removed.
  const jsonFailure = () =>
    new Response(
      JSON.stringify({
        error: {
          message:
            "Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.",
          type: 'invalid_request_error',
          code: 'json_validate_failed',
        },
      }),
      { status: 400 },
    )

  it('recognises the validator error without blaming the key or the model', () => {
    expect(isJsonValidateFailure(400, "Failed to validate JSON. Please adjust your prompt.")).toBe(true)
    expect(isJsonValidateFailure(400, 'json_validate_failed')).toBe(true)
    expect(isJsonValidateFailure(400, 'Bad request')).toBe(false)
    expect(isJsonValidateFailure(401, 'Failed to validate JSON')).toBe(false)
    expect(describeGroqError(400, 'json_validate_failed')).toMatchObject({ fatal: false, modelMissing: false })
  })

  it('retries once with the plain-text reminder instead of failing the utterance', async () => {
    const bodies: { messages: { role: string; content: string }[]; response_format?: unknown }[] = []
    let chatCalls = 0
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Cái này bao nhiêu tiền?', language: 'vi' })
      bodies.push(JSON.parse(String(init.body)))
      chatCalls++
      return chatCalls === 1 ? jsonFailure() : chat('이거 얼마예요?')
    }) as unknown as typeof fetch

    const r = await translateUtterance(pcm, 'k', {}, fetchFn)
    expect(r).toEqual({ language: 'vi', original: 'Cái này bao nhiêu tiền?', translation: '이거 얼마예요?' })
    expect(chatCalls).toBe(2)
    expect(bodies[0].messages).toHaveLength(2)
    expect(bodies[0].response_format).toBeUndefined()
    expect(bodies[1].messages).toHaveLength(3)
    expect(bodies[1].messages[2]).toEqual({ role: 'system', content: CHAT_PLAIN_REMINDER })
    expect(bodies[1].response_format).toBeUndefined()
  })

  it('retries only once and then says so in Korean, without a model swap', async () => {
    let chatCalls = 0
    let listCalls = 0
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/models')) {
        listCalls++
        return models(['llama-3.1-8b-instant', 'openai/gpt-oss-20b'])
      }
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      chatCalls++
      return jsonFailure()
    }) as unknown as typeof fetch

    const err = await translateUtterance(pcm, 'k', {}, fetchFn).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GroqError)
    expect((err as GroqError).message).toContain('한 번 더')
    expect((err as GroqError).fatal).toBe(false)
    expect(chatCalls).toBe(2)
    expect(listCalls).toBe(0)
  })

  it('does not retry an ordinary 400', async () => {
    let chatCalls = 0
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      chatCalls++
      return new Response(JSON.stringify({ error: { message: 'Bad request' } }), { status: 400 })
    }) as unknown as typeof fetch
    const err = await translateText('Bao nhiêu tiền?', 'vi', 'k', GROQ_CHAT_MODEL, false, fetchFn).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(GroqError)
    expect(chatCalls).toBe(1)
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

  it('names the translation model the key can use and remembers it', async () => {
    const chatModels: string[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/models')) {
        return models(['whisper-large-v3-turbo', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'])
      }
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Xin chào', language: 'vi' })
      const model = (JSON.parse(String(init.body)) as { model: string }).model
      chatModels.push(model)
      return chat('안녕하세요')
    }) as unknown as typeof fetch

    const msg = await checkApiKey('gsk_pick', fetchFn)
    expect(msg).toContain('openai/gpt-oss-120b')
    expect(suggestedChatModel('gsk_pick')).toBe('openai/gpt-oss-120b')

    // The very first utterance then translates without trying a blocked name.
    const r = await translateUtterance(new Int16Array(800).fill(500), 'gsk_pick', {}, fetchFn)
    expect(r.translation).toBe('안녕하세요')
    expect(chatModels).toEqual([GROQ_CHAT_MODEL])
  })

  it('keeps snapshots on the fast model while the sentence gets the best one', async () => {
    const used: string[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/models')) {
        return models(['whisper-large-v3-turbo', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'])
      }
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Bao nhiêu tiền?', language: 'vi' })
      used.push((JSON.parse(String(init.body)) as { model: string }).model)
      return chat('얼마예요?')
    }) as unknown as typeof fetch

    await checkApiKey('gsk_fast', fetchFn)
    await translateUtterance(new Int16Array(800).fill(500), 'gsk_fast', {}, fetchFn)
    await translateUtterance(new Int16Array(800).fill(500), 'gsk_fast', { partial: true }, fetchFn)
    expect(used).toEqual([GROQ_CHAT_MODEL, GROQ_FAST_CHAT_MODEL])
  })

  it('says so when the key sees no usable model', async () => {
    const fetchFn = (async () => models([])) as unknown as typeof fetch
    expect(await checkApiKey('gsk_empty', fetchFn)).toContain('쓸 수 있는 모델이 없습니다')
  })
})

describe('model discovery', () => {
  it('ranks chat models by quality and drops speech, guard and embedding models', () => {
    expect(
      rankChatModels([
        'whisper-large-v3-turbo',
        'openai/gpt-oss-120b',
        'openai/gpt-oss-20b',
        'tts-1',
        'meta-llama/llama-guard-4-12b',
        'gemma2-9b-it',
      ]),
    ).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'gemma2-9b-it'])
    // The best model first, the small fast one after it, older names last.
    expect(
      rankChatModels([
        'openai/gpt-oss-20b',
        'qwen/qwen3.8-27b',
        'openai/gpt-oss-120b',
        'llama-3.3-70b-versatile',
        'gemma2-9b-it',
      ]),
    ).toEqual([
      'openai/gpt-oss-120b',
      'qwen/qwen3.8-27b',
      'openai/gpt-oss-20b',
      'llama-3.3-70b-versatile',
      'gemma2-9b-it',
    ])
    expect(rankChatModels(['openai/gpt-oss-120b'])).toEqual(['openai/gpt-oss-120b'])
    expect(rankChatModels([])).toEqual([])
  })

  it('ranks speech models and never picks the English-only distil one', () => {
    expect(
      rankSttModels(['whisper-large-v3', 'distil-whisper-large-v3-en', 'whisper-large-v3-turbo']),
    ).toEqual(['whisper-large-v3-turbo', 'whisper-large-v3'])
  })

  it('recognises the ways Groq says a model is not available', () => {
    expect(
      isModelMissing(400, "The model 'llama-3.3-70b-versatile' does not exist or you do not have access to it."),
    ).toBe(true)
    expect(isModelMissing(404, 'Not Found')).toBe(true)
    expect(isModelMissing(403, 'model_permission_blocked')).toBe(true)
    expect(isModelMissing(403, 'Invalid API Key')).toBe(false)
    expect(isModelMissing(429, 'Rate limit reached')).toBe(false)
  })

  it('swaps a blocked model for one the key offers, then remembers it', async () => {
    const chatModels: string[] = []
    let listCalls = 0
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/models')) {
        listCalls++
        return models(['whisper-large-v3-turbo', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b'])
      }
      const model = (JSON.parse(String(init.body)) as { model: string }).model
      chatModels.push(model)
      if (model === 'llama-3.3-70b-versatile') return blocked(model)
      return chat('이거 얼마예요?')
    }) as unknown as typeof fetch

    expect(await translateText('Bao nhiêu tiền?', 'vi', 'gsk_swap', 'llama-3.3-70b-versatile', false, fetchFn)).toBe(
      '이거 얼마예요?',
    )
    // The swap takes the best model this key offers, not just the first name.
    expect(chatModels).toEqual(['llama-3.3-70b-versatile', 'openai/gpt-oss-20b'])
    expect(cachedChatModel('gsk_swap', 'llama-3.3-70b-versatile')).toBe('openai/gpt-oss-20b')

    // The dead name is not tried again: the next sentence goes straight to it.
    await translateText('Bao nhiêu tiền?', 'vi', 'gsk_swap', 'llama-3.3-70b-versatile', false, fetchFn)
    expect(chatModels).toEqual(['llama-3.3-70b-versatile', 'openai/gpt-oss-20b', 'openai/gpt-oss-20b'])
    expect(listCalls).toBe(1)
  })

  it('falls back during a whole utterance, so the lens still gets Korean', async () => {
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/audio/transcriptions')) return stt({ text: 'Cái này bao nhiêu tiền?', language: 'vi' })
      if (url.endsWith('/models')) return models(['whisper-large-v3-turbo', 'openai/gpt-oss-20b'])
      const model = (JSON.parse(String(init.body)) as { model: string }).model
      return model === GROQ_CHAT_MODEL ? blocked(model) : chat('이거 얼마예요?')
    }) as unknown as typeof fetch

    const r = await translateUtterance(new Int16Array(800).fill(500), 'gsk_dl', {}, fetchFn)
    expect(r).toEqual({ language: 'vi', original: 'Cái này bao nhiêu tiền?', translation: '이거 얼마예요?' })
  })

  it('says so clearly, without pretending the key is bad, when no chat model works', async () => {
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/models')) return models(['whisper-large-v3-turbo'])
      return blocked((JSON.parse(String(init.body)) as { model: string }).model)
    }) as unknown as typeof fetch

    const err = await translateText('xin chào', 'vi', 'gsk_none', GROQ_CHAT_MODEL, false, fetchFn).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GroqError)
    expect((err as GroqError).message).toContain('번역 모델이 없습니다')
    expect((err as GroqError).fatal).toBe(true)
  })

  it('treats a forbidden model as a model problem, not a bad key', async () => {
    const err = new GroqError('x', false, true)
    expect(err.modelMissing).toBe(true)
    // A 403 model_permission_blocked used to look like an invalid key.
    const said = await translateText('xin chào', 'vi', 'k', GROQ_CHAT_MODEL, false, (async () =>
      new Response(JSON.stringify({ error: { message: 'model_permission_blocked' } }), {
        status: 403,
      })) as unknown as typeof fetch).catch((e: unknown) => e)
    expect(said).toMatchObject({ modelMissing: true, fatal: false })
  })

  it('swaps a missing speech model too', async () => {
    const sttModels: string[] = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/models')) return models(['whisper-large-v3', 'llama-3.1-8b-instant'])
      const form = init.body as FormData
      sttModels.push(String(form.get('model')))
      if (form.get('model') === 'whisper-large-v3-turbo') return blocked('whisper-large-v3-turbo')
      return stt({ text: 'Xin chào', language: 'vi' })
    }) as unknown as typeof fetch

    const t = await transcribeAudio(new Int16Array(800), 'gsk_stt', GROQ_STT_MODEL, fetchFn)
    expect(t.text).toBe('Xin chào')
    expect(sttModels).toEqual(['whisper-large-v3-turbo', 'whisper-large-v3'])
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
