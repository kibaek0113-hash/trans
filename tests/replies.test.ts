import { describe, expect, it, vi } from 'vitest'
import {
  REPLY_COUNT,
  buildGeminiReplyRequest,
  buildReplyRequest,
  buildReplyUserMessage,
  groqReplies,
  parseReplies,
  replyLangName,
  replyLangNameKo,
  replySystemPrompt,
  suggestReplies,
} from '../src/replies'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERROR',
    json: async () => body,
  } as unknown as Response
}

describe('reply prompt', () => {
  it('names the language the reply is written in', () => {
    expect(replyLangName('vi')).toBe('Vietnamese')
    expect(replyLangName('ja')).toBe('Japanese')
    expect(replyLangName('auto')).toBe('English')
    expect(replyLangNameKo('vi')).toBe('베트남어')
    expect(replyLangNameKo('auto')).toBe('영어')
  })

  it('asks for exactly two lines of reply | 한글 발음 | 뜻', () => {
    const prompt = replySystemPrompt('vi')
    expect(prompt).toContain('exactly 2 short replies')
    expect(prompt).toContain('Vietnamese')
    expect(prompt).toContain('한글 발음')
    expect(prompt).toContain(' | ')
  })

  it('sends what the person said, in both languages', () => {
    expect(buildReplyUserMessage('Bao nhiêu tiền?', '얼마예요?')).toBe(
      'They said (original): Bao nhiêu tiền?\nKorean meaning: 얼마예요?',
    )
    expect(buildReplyUserMessage('Xin chào', 'Xin chào')).toBe('They said: Xin chào')
    expect(buildReplyUserMessage('', '안녕하세요')).toBe('They said: 안녕하세요')
  })

  it('builds a Groq request with the chosen model', () => {
    const body = buildReplyRequest('Bao nhiêu tiền?', '얼마예요?', 'openai/gpt-oss-120b', 'vi') as {
      model: string
      messages: { role: string; content: string }[]
      max_tokens: number
    }
    expect(body.model).toBe('openai/gpt-oss-120b')
    expect(body.messages[0].role).toBe('system')
    expect(body.messages[1].content).toContain('Bao nhiêu tiền?')
    expect(body.max_tokens).toBeGreaterThan(0)
    expect(REPLY_COUNT).toBe(2)
  })

  it('builds a Gemini request with the same prompt', () => {
    const body = buildGeminiReplyRequest('Bao nhiêu tiền?', '얼마예요?', 'vi') as {
      contents: { parts: { text: string }[] }[]
    }
    expect(body.contents[0].parts[0].text).toContain('Vietnamese')
    expect(body.contents[0].parts[0].text).toContain('Bao nhiêu tiền?')
  })
})

describe('parseReplies', () => {
  it('reads the three fields of each line', () => {
    const out = parseReplies('Bao nhiêu tiền? | 바오 니에우 띠엔 | 얼마예요?\nĐắt quá | 닷 꽈 | 너무 비싸요')
    expect(out).toEqual([
      { text: 'Bao nhiêu tiền?', pron: '바오 니에우 띠엔', meaning: '얼마예요?' },
      { text: 'Đắt quá', pron: '닷 꽈', meaning: '너무 비싸요' },
    ])
  })

  it('drops numbering, bullets and code fences', () => {
    const out = parseReplies('```\n1. Cảm ơn | 깜 언 | 고마워요\n2. Không, cảm ơn | 콤, 깜 언 | 아니요, 괜찮아요\n```')
    expect(out.map((r) => r.text)).toEqual(['Cảm ơn', 'Không, cảm ơn'])
  })

  it('keeps a line the model answered without a pronunciation', () => {
    const out = parseReplies('Cảm ơn | 고마워요')
    expect(out[0]).toEqual({ text: 'Cảm ơn', pron: '', meaning: '고마워요' })
  })

  it('understands the parenthesised form', () => {
    const out = parseReplies('Cảm ơn (깜 언) - 고마워요')
    expect(out[0]).toEqual({ text: 'Cảm ơn', pron: '깜 언', meaning: '고마워요' })
  })

  it('accepts a JSON array too', () => {
    const out = parseReplies('[{"reply":"Cảm ơn","pron":"깜 언","meaning":"고마워요"}]')
    expect(out[0]).toMatchObject({ text: 'Cảm ơn', pron: '깜 언' })
  })

  it('never returns more than two, and nothing for an empty answer', () => {
    const many = parseReplies('a | b | c\nd | e | f\ng | h | i')
    expect(many).toHaveLength(REPLY_COUNT)
    expect(parseReplies('')).toEqual([])
    expect(parseReplies('   ')).toEqual([])
  })

  it('treats "없음" as a missing field', () => {
    const out = parseReplies('Cảm ơn | 없음 | 고마워요')
    expect(out[0]).toEqual({ text: 'Cảm ơn', pron: '', meaning: '고마워요' })
  })
})

describe('suggestReplies', () => {
  const answer = {
    choices: [{ message: { content: 'Cảm ơn | 깜 언 | 고마워요\nBao nhiêu? | 바오 니에우 | 얼마예요?' } }],
  }

  it('asks Groq first', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(answer))
    const out = await suggestReplies(
      { original: 'Cảm ơn', korean: '고마워요', targetLang: 'vi', groqKey: 'gsk_1' },
      fetchFn as unknown as typeof fetch,
    )
    expect(out).toHaveLength(2)
    expect(fetchFn.mock.calls[0][0]).toContain('api.groq.com')
  })

  it('falls back to Gemini when Groq refuses', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'rate limited' } }, 429))
      .mockResolvedValueOnce(
        jsonResponse({ candidates: [{ content: { parts: [{ text: 'Cảm ơn | 깜 언 | 고마워요' }] } }] }),
      )
    const out = await suggestReplies(
      { original: 'Cảm ơn', korean: '고마워요', targetLang: 'vi', groqKey: 'gsk_1', geminiKey: 'AIza_1' },
      fetchFn as unknown as typeof fetch,
    )
    expect(out[0].text).toBe('Cảm ơn')
    expect(fetchFn.mock.calls[1][0]).toContain('generativelanguage.googleapis.com')
  })

  it('says a key is needed when there is none', async () => {
    await expect(
      suggestReplies({ original: 'a', korean: 'b', targetLang: 'vi' }, vi.fn() as unknown as typeof fetch),
    ).rejects.toThrow(/Groq 또는 Gemini 키/)
  })

  it('reports Groq\'s own refusal when there is no second key', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({ error: { message: 'unauthorized' } }, 401))
    await expect(
      groqReplies('a', 'b', 'gsk_bad', 'm', fetchFn as unknown as typeof fetch),
    ).rejects.toThrow(/Groq API 키/)
  })
})
