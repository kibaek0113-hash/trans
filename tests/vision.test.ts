// Photo translation: request shape, answer parsing, and which saved key serves
// the photo (Groq Llama 4 vision first, then Gemini).

import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '../src/settings'
import {
  GROQ_VISION_MODELS,
  GEMINI_VISION_FALLBACK,
  GEMINI_VISION_MODEL,
  GROQ_VISION_FALLBACK,
  GROQ_VISION_MODEL,
  VisionError,
  VISION_DEDUPE_RULE,
  VISION_MERGE_RULE,
  VISION_PROMPT,
  VISION_SKIP_KOREAN_RULE,
  buildGeminiVisionRequest,
  buildGroqVisionRequest,
  dataUrlParts,
  parseGeminiVision,
  parseGroqVision,
  parseVisionAnswer,
  translatePhoto,
} from '../src/vision'

const DATA = 'data:image/jpeg;base64,/9j/AAABAgM='

function settings(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, ...overrides }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const GROQ_OK = {
  choices: [
    {
      message: {
        content: '```json\n{"source":"Phở bò — 50.000đ","korean":"쌀국수 — 50,000동"}\n```',
      },
    },
  ],
}

const GEMINI_OK = {
  candidates: [
    {
      content: {
        parts: [{ text: '{"source":"Cà phê sữa — 30.000đ","korean":"연유 커피 — 30,000동"}' }],
      },
    },
  ],
}

describe('photo translation request', () => {
  it('builds a Groq vision request with the image data URL and the reading prompt', () => {
    const body = buildGroqVisionRequest(DATA) as {
      model: string
      temperature: number
      max_tokens: number
      messages: { role: string; content: { type: string; image_url?: { url: string }; text?: string }[] }[]
    }
    expect(body.model).toBe(GROQ_VISION_MODEL)
    expect(body.temperature).toBe(0)
    expect(body.max_tokens).toBeGreaterThan(0)
    expect(body.messages[0].role).toBe('user')
    expect(body.messages[0].content[0].type).toBe('text')
    expect(body.messages[0].content[0].text).toContain('Vietnamese')
    expect(body.messages[0].content[0].text).toContain('JSON')
    expect(body.messages[0].content[1]).toEqual({ type: 'image_url', image_url: { url: DATA } })
  })

  it('builds a Gemini request with inline JPEG bytes and a JSON schema', () => {
    const body = buildGeminiVisionRequest(DATA) as {
      contents: { parts: ({ inlineData?: { mimeType: string; data: string }; text?: string })[] }[]
      generationConfig: { responseMimeType: string; responseSchema: { required: string[] } }
    }
    expect(body.contents[0].parts[0].inlineData).toEqual({ mimeType: 'image/jpeg', data: '/9j/AAABAgM=' })
    expect(body.contents[0].parts[1].text).toContain('tiny lens')
    expect(body.generationConfig.responseMimeType).toBe('application/json')
    expect(body.generationConfig.responseSchema.required).toEqual(['source', 'korean'])
  })

  it('splits a data URL and refuses anything else', () => {
    expect(dataUrlParts(DATA)).toEqual({ mimeType: 'image/jpeg', data: '/9j/AAABAgM=' })
    expect(() => dataUrlParts('https://example.com/a.jpg')).toThrow(VisionError)
    expect(() => dataUrlParts('data:image/jpeg,notbase64')).toThrow(VisionError)
  })
})

describe('photo translation answer', () => {
  it('reads the JSON object, keeping one line per menu item', () => {
    const out = parseVisionAnswer('{"source":"Phở bò — 50.000đ\\nBún chả — 40.000đ","korean":"쌀국수 — 50,000동\\n분짜 — 40,000동"}')
    expect(out.source.split('\n')).toEqual(['Phở bò — 50.000đ', 'Bún chả — 40.000đ'])
    expect(out.korean.split('\n')).toEqual(['쌀국수 — 50,000동', '분짜 — 40,000동'])
  })

  it('unwraps a fenced JSON answer and drops blank lines', () => {
    expect(parseVisionAnswer('```json\n{"source":"\\n Xin chào \\n\\n","korean":"\\n 안녕하세요 \\n"}\n```')).toEqual({
      source: 'Xin chào',
      korean: '안녕하세요',
    })
  })

  it('keeps a Korean answer that ignored the JSON rule', () => {
    expect(parseVisionAnswer('메뉴: 쌀국수 50,000동')).toEqual({
      source: '',
      korean: '메뉴: 쌀국수 50,000동',
    })
  })

  it('reads both provider response shapes', () => {
    expect(parseGroqVision(GROQ_OK)).toEqual({ source: 'Phở bò — 50.000đ', korean: '쌀국수 — 50,000동' })
    expect(parseGeminiVision(GEMINI_OK)).toEqual({ source: 'Cà phê sữa — 30.000đ', korean: '연유 커피 — 30,000동' })
    expect(parseGroqVision({})).toEqual({ source: '', korean: '' })
    expect(parseGeminiVision({ candidates: [] })).toEqual({ source: '', korean: '' })
  })
})

describe('translatePhoto', () => {
  it('prefers the saved Groq key and sends the photo to the current Groq vision model', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(GROQ_OK))
    const out = await translatePhoto(DATA, settings({ groqKey: 'gsk_1', geminiKey: 'AIza_1' }), fetchFn)
    expect(out).toMatchObject({ source: 'Phở bò — 50.000đ', korean: '쌀국수 — 50,000동', provider: 'groq' })
    expect(out.model).toBe(GROQ_VISION_MODEL)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('api.groq.com/openai/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer gsk_1')
    expect(JSON.parse(String(init.body)).model).toBe(GROQ_VISION_MODEL)
    // 1.3.4: the Llama 4 names 1.3.3 asked for are gone from Groq, so the first
    // attempt is not one of them.
    expect(GROQ_VISION_MODEL).toBe('qwen/qwen3.8-27b')
  })

  it('retries the other Llama 4 model when the Groq account cannot use the first', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'model_not_found' } }, 404))
      .mockResolvedValueOnce(jsonResponse(GROQ_OK))
    const out = await translatePhoto(DATA, settings({ groqKey: 'gsk_1' }), fetchFn)
    expect(out.provider).toBe('groq')
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String((fetchFn.mock.calls[1] as [string, RequestInit])[1].body)).model).toBe(
      GROQ_VISION_FALLBACK,
    )
  })

  it('falls back to the saved Gemini key when Groq refuses', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'internal error' } }, 500))
      .mockResolvedValueOnce(jsonResponse(GEMINI_OK))
    const out = await translatePhoto(DATA, settings({ groqKey: 'gsk_bad', geminiKey: 'AIza_1' }), fetchFn)
    expect(out).toMatchObject({
      source: 'Cà phê sữa — 30.000đ',
      korean: '연유 커피 — 30,000동',
      provider: 'gemini',
    })
    expect(fetchFn).toHaveBeenCalledTimes(2)
    const [url, init] = fetchFn.mock.calls[1] as [string, RequestInit]
    expect(url).toContain(`/models/${GEMINI_VISION_MODEL}:generateContent`)
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza_1')
    expect(JSON.parse(String(init.body)).contents[0].parts[0].inlineData.data).toBe('/9j/AAABAgM=')
  })

  it('uses Gemini alone when no Groq key is saved', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(GEMINI_OK))
    const out = await translatePhoto(DATA, settings({ geminiKey: 'AIza_1' }), fetchFn)
    expect(out.provider).toBe('gemini')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('retries the fallback Gemini model when the first is not offered', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'models/… is not found' } }, 404))
      .mockResolvedValueOnce(jsonResponse(GEMINI_OK))
    const out = await translatePhoto(DATA, settings({ geminiKey: 'AIza_1' }), fetchFn)
    expect(out.provider).toBe('gemini')
    expect((fetchFn.mock.calls[1] as [string, RequestInit])[0]).toContain(`/${GEMINI_VISION_FALLBACK}:`)
  })

  it('asks for a key when neither is saved, without touching the network', async () => {
    const fetchFn = vi.fn()
    await expect(translatePhoto(DATA, settings(), fetchFn)).rejects.toThrow(/Groq 또는 Gemini 키/)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('refuses a non-image input before any upload', async () => {
    const fetchFn = vi.fn()
    await expect(translatePhoto('https://example.com/a.jpg', settings({ groqKey: 'gsk_1' }), fetchFn)).rejects.toThrow(
      /사진을 읽지 못했습니다/,
    )
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('reports a wrong key clearly', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: { message: 'Invalid API Key' } }, 401))
    await expect(translatePhoto(DATA, settings({ groqKey: 'gsk_bad' }), fetchFn)).rejects.toThrow(
      /Groq API 키가 올바르지 않습니다/,
    )
  })

  it('says when the photo has no readable text', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"source":"","korean":""}' } }] }))
    await expect(translatePhoto(DATA, settings({ groqKey: 'gsk_1' }), fetchFn)).rejects.toThrow(
      /읽을 수 있는 글자를 찾지 못했습니다/,
    )
  })

  it('finds a vision model through the key\'s own list when every known name is gone', async () => {
    // The 1.3.3 failure this fixes: both Llama 4 names were shut down, so the
    // app tried nothing else and the photo simply never translated.
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/models')) {
        return jsonResponse({ data: [{ id: 'whisper-large-v3-turbo' }, { id: 'qwen/qwen3.9-30b' }] })
      }
      const model = JSON.parse(String(init?.body)).model as string
      if (GROQ_VISION_MODELS.includes(model)) {
        return jsonResponse({ error: { message: `The model '${model}' does not exist` } }, 404)
      }
      return jsonResponse(GROQ_OK)
    })
    const out = await translatePhoto(DATA, settings({ groqKey: 'gsk_1' }), fetchFn as unknown as typeof fetch)
    expect(out.provider).toBe('groq')
    expect(out.model).toBe('qwen/qwen3.9-30b')
  })

  it('explains a key with no vision model at all, with the status and the models tried', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('/models')) return jsonResponse({ data: [{ id: 'whisper-large-v3-turbo' }] })
      return jsonResponse({ error: { message: 'model_not_found' } }, 404)
    })
    const err = await translatePhoto(DATA, settings({ groqKey: 'gsk_1' }), fetchFn as unknown as typeof fetch).catch(
      (e: unknown) => e,
    )
    const msg = (err as VisionError).message
    expect(msg).toMatch(/사진을 읽을 수 있는 모델을 찾지 못했습니다/)
    expect(msg).toContain('HTTP 404')
    expect(msg).toContain(GROQ_VISION_MODEL)
    // No Gemini key was saved, so the message says what would fix it.
    expect(msg).toContain('Gemini 키')
    expect(msg).toContain('model_not_found')
  })

  it('reports an offline phone as a connection problem', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(translatePhoto(DATA, settings({ groqKey: 'gsk_1' }), fetchFn)).rejects.toThrow(
      /인터넷 연결을 확인하세요/,
    )
  })
})

describe('reading a sign the way a person reads it (1.3.5)', () => {
  it('asks the model to merge wrapped lines, dedupe a repeated meaning and skip Korean', () => {
    expect(VISION_PROMPT).toContain(VISION_MERGE_RULE)
    expect(VISION_PROMPT).toContain(VISION_DEDUPE_RULE)
    expect(VISION_PROMPT).toContain(VISION_SKIP_KOREAN_RULE)
    // The exact sign that came back as four identical Korean lines in 1.3.4.
    expect(VISION_PROMPT).toContain('KHÔNG HÚT THUỐC')
    expect(VISION_PROMPT).toContain('객실 내 금연')
    // A merged meaning is written once, one line per Korean line.
    expect(VISION_PROMPT).toMatch(/Never write the same meaning twice/)
    expect(VISION_PROMPT).toMatch(/one source line per Korean line/i)
  })

  it('keeps the menu format and the tiny-lens line limit', () => {
    expect(VISION_PROMPT).toContain('음식 이름 — 가격')
    expect(VISION_PROMPT).toContain('at most 8 lines')
  })
})
