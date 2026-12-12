import { describe, expect, it } from 'vitest'
import {
  buildPrompt,
  buildRequest,
  checkApiKey,
  describeGeminiError,
  GeminiError,
  GEMINI_DEFAULT_MODEL,
  parseResponse,
  PROMPT,
  toBase64,
  toWav,
  translateUtterance,
} from '../src/gemini'
import { SAMPLE_RATE } from '../src/vad'

const reply = (value: unknown) => ({
  candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }],
})

describe('toWav', () => {
  it('writes a 16 kHz mono s16le WAV header', () => {
    const pcm = new Int16Array(SAMPLE_RATE).fill(1000)
    const wav = toWav(pcm)
    const v = new DataView(wav.buffer)
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...wav.subarray(8, 12))).toBe('WAVE')
    expect(v.getUint16(22, true)).toBe(1) // mono
    expect(v.getUint32(24, true)).toBe(16000)
    expect(v.getUint16(34, true)).toBe(16)
    expect(wav.length).toBe(44 + pcm.length * 2)
    expect(toBase64(new Uint8Array([104, 105]))).toBe('aGk=')
  })
})

describe('request body', () => {
  it('asks for a language label plus original and translation', () => {
    const req = buildRequest('AAA') as {
      contents: { parts: { text?: string; inlineData?: { mimeType: string } }[] }[]
      generationConfig: { responseSchema: { properties: { language: { type: string } } }; temperature: number }
    }
    expect(req.contents[0].parts[0].inlineData?.mimeType).toBe('audio/wav')
    expect(req.contents[0].parts[1].text).toBe(PROMPT)
    // 1.3.4: a free string, because the wearer may listen to any language; the
    // prompt names the selected one and `other` for everything else.
    expect(req.generationConfig.responseSchema.properties.language.type).toBe('STRING')
    expect(req.generationConfig.temperature).toBe(0)
  })

  it('tells the model not to label Korean as the foreign language', () => {
    expect(PROMPT).toMatch(/never by expectation/)
    expect(PROMPT).toMatch(/Korean said into the glasses is "ko", not "vi"/)
  })

  it('builds the prompt for the selected language, and for auto', () => {
    const de = buildRequest('AAA', 'de') as {
      contents: { parts: { text?: string }[] }[]
    }
    const text = de.contents[0].parts[1].text ?? ''
    expect(text).toContain('"de": German (독일어)')
    expect(text).toContain('de -> natural, short spoken Korean')
    expect(text).toContain('ko -> natural, short spoken German')
    expect(text).not.toContain('"vi": Vietnamese')

    const auto = buildPrompt('auto')
    expect(auto).toContain('the language code of what you heard')
    expect(auto).toContain('ja')
    expect(auto).toContain('ko -> natural, short spoken English')
  })
})

describe('parseResponse', () => {
  it('reads a Vietnamese answer', () => {
    expect(parseResponse(reply({ language: 'vi', original: 'Bao nhiêu tiền?', translation: '얼마예요?' }))).toEqual({
      language: 'vi',
      original: 'Bao nhiêu tiền?',
      translation: '얼마예요?',
    })
  })

  it('reads Korean and other', () => {
    expect(parseResponse(reply({ language: 'ko', original: '감사합니다', translation: 'Cảm ơn' })).language).toBe('ko')
    expect(parseResponse(reply({ language: 'other', original: 'hello', translation: '' })).language).toBe('other')
  })

  it('treats a broken or empty answer as nothing to show', () => {
    expect(parseResponse({})).toEqual({ language: 'other', original: '', translation: '' })
    expect(parseResponse({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] })).toEqual({
      language: 'other',
      original: '',
      translation: '',
    })
  })

  it('drops a "vi" label that carries no Korean translation', () => {
    expect(parseResponse(reply({ language: 'vi', original: 'Xin chào', translation: '' }))).toEqual({
      language: 'other',
      original: 'Xin chào',
      translation: '',
    })
  })
})

describe('translateUtterance', () => {
  it('posts the wav with the api key header', async () => {
    let seen: { url: string; init: RequestInit } | null = null
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return new Response(JSON.stringify(reply({ language: 'vi', original: 'Cảm ơn', translation: '감사합니다' })), {
        status: 200,
      })
    }) as unknown as typeof fetch

    const r = await translateUtterance(new Int16Array(800).fill(500), 'KEY', GEMINI_DEFAULT_MODEL, fetchFn)
    expect(r.language).toBe('vi')
    expect(seen!.url).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_DEFAULT_MODEL}:generateContent`,
    )
    expect((seen!.init.headers as Record<string, string>)['x-goog-api-key']).toBe('KEY')
  })

  it('turns HTTP errors into Korean messages and marks bad keys fatal', async () => {
    const forbidden = (async () =>
      new Response(JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }), {
        status: 403,
      })) as unknown as typeof fetch
    await expect(translateUtterance(new Int16Array(800), 'bad', undefined, forbidden)).rejects.toMatchObject({
      fatal: true,
    })

    const limited = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch
    await expect(translateUtterance(new Int16Array(800), 'k', undefined, limited)).rejects.toMatchObject({
      fatal: false,
    })
  })
})

describe('checkApiKey', () => {
  it('reports the model name when the key works', async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ displayName: 'Gemini Flash Lite' }), { status: 200 })) as
      unknown as typeof fetch
    expect(await checkApiKey('k', undefined, fetchFn)).toContain('Gemini Flash Lite')
  })

  it('explains a rejected key', async () => {
    const fetchFn = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
    const err = await checkApiKey('k', undefined, fetchFn).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GeminiError)
    expect((err as GeminiError).message).toContain('API 키')
  })
})

describe('describeGeminiError', () => {
  it('marks quota errors as recoverable', () => {
    expect(describeGeminiError(429, '').fatal).toBe(false)
    expect(describeGeminiError(500, 'boom').message).toContain('500')
  })

  it('sends a geo-blocked user to the Groq engine', () => {
    const err = describeGeminiError(400, 'User location is not supported for the API use.')
    expect(err.fatal).toBe(true)
    expect(err.message).toContain('Groq')
    expect(err.message).toContain('베트남')
  })
})
