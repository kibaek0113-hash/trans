import { describe, expect, it, vi } from 'vitest'
import {
  SUMMARY_MAX_LINES,
  buildGeminiSummaryRequest,
  buildSummaryRequest,
  buildSummaryPrompt,
  parseSummary,
  summarizeConversation,
  transcriptText,
} from '../src/summary'
import { Transcript } from '../src/transcript'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERROR',
    json: async () => body,
  } as unknown as Response
}

describe('transcriptText', () => {
  it('writes both sides as lines, with the original kept for reference', () => {
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    t.add('ko', '여기 얼마예요?', 'Cái này bao nhiêu tiền?')
    t.add('other', 'hello', '')
    expect(transcriptText(t.view())).toBe(
      '상대: 얼마예요? (원문: Bao nhiêu tiền?)\n나: 여기 얼마예요? (→ Cái này bao nhiêu tiền?)',
    )
  })

  it('skips empty lines and keeps only the newest ones', () => {
    const t = new Transcript()
    for (let i = 1; i <= 5; i++) t.add('vi', `cau ${i}`, `문장${i}`)
    expect(transcriptText(t.view(), 2)).toBe('상대: 문장4 (원문: cau 4)\n상대: 문장5 (원문: cau 5)')
    expect(transcriptText([])).toBe('')
  })
})

describe('summary prompt', () => {
  it('asks for at most six Korean lines with prices and times', () => {
    const prompt = buildSummaryPrompt()
    expect(prompt).toContain('Korean')
    expect(prompt).toContain(`at most ${SUMMARY_MAX_LINES} lines`)
    expect(prompt).toContain('prices')
    expect(prompt).toContain('times')
    expect(prompt).toContain('what to do next')
    expect(SUMMARY_MAX_LINES).toBe(6)
  })

  it('builds both provider requests with the conversation', () => {
    const groq = buildSummaryRequest('상대: 얼마예요?', 'openai/gpt-oss-120b') as {
      model: string
      messages: { content: string }[]
    }
    expect(groq.model).toBe('openai/gpt-oss-120b')
    expect(groq.messages[1].content).toBe('상대: 얼마예요?')
    const gem = buildGeminiSummaryRequest('상대: 얼마예요?') as { contents: { parts: { text: string }[] }[] }
    expect(gem.contents[0].parts[0].text).toContain('상대: 얼마예요?')
  })
})

describe('parseSummary', () => {
  it('keeps the lines and drops fences, bullets and a heading', () => {
    const lines = parseSummary('```\n대화 요약:\n- 쌀국수 2그릇 7만 동\n• 12시에 다시 오기\n```')
    expect(lines).toEqual(['쌀국수 2그릇 7만 동', '12시에 다시 오기'])
  })

  it('caps the card at six lines', () => {
    const raw = Array.from({ length: 9 }, (_, i) => `- 줄${i + 1}`).join('\n')
    expect(parseSummary(raw)).toHaveLength(SUMMARY_MAX_LINES)
    expect(parseSummary('')).toEqual([])
  })
})

describe('summarizeConversation', () => {
  const groqAnswer = { choices: [{ message: { content: '쌀국수 2그릇 7만 동\n12시에 다시 오기' } }] }

  it('uses Groq with the saved model', async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(groqAnswer))
    const lines = await summarizeConversation(
      '상대: 얼마예요?',
      { groqKey: 'gsk_1', groqModel: 'openai/gpt-oss-120b' },
      fetchFn as unknown as typeof fetch,
    )
    expect(lines).toEqual(['쌀국수 2그릇 7만 동', '12시에 다시 오기'])
    expect(fetchFn.mock.calls[0][0]).toContain('api.groq.com')
  })

  it('falls back to Gemini when Groq refuses', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'rate limited' } }, 429))
      .mockResolvedValueOnce(jsonResponse({ candidates: [{ content: { parts: [{ text: '한 줄 요약' }] } }] }))
    const lines = await summarizeConversation(
      '상대: 얼마예요?',
      { groqKey: 'gsk_1', geminiKey: 'AIza_1' },
      fetchFn as unknown as typeof fetch,
    )
    expect(lines).toEqual(['한 줄 요약'])
    expect(fetchFn.mock.calls[1][0]).toContain('generativelanguage.googleapis.com')
  })

  it('answers nothing for an empty conversation', async () => {
    expect(await summarizeConversation('   ', { groqKey: 'gsk_1' })).toEqual([])
  })

  it('says a key is needed when there is none', async () => {
    await expect(summarizeConversation('상대: 얼마예요?', {})).rejects.toThrow(/Groq 또는 Gemini 키/)
  })
})
