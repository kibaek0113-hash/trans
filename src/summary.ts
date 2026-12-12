// 📝 Conversation summary: the few things worth remembering from a talk —
// what was agreed, the prices, the times, and what happens next.
//
// The conversation log can be sixty bubbles long; a traveler standing at a
// counter needs four lines. This asks the same free key the app already uses
// (Groq first, Gemini second) for at most six Korean lines and parses them
// defensively, because the answer is shown on a card and, if the wearer asks,
// on the lens where a stray "```" or "대화 요약:" would be in the way.

import type { Utterance } from './transcript'

export const SUMMARY_MAX_LINES = 6
/** How many recent utterances go into one request (the long tail is noise). */
export const SUMMARY_MAX_UTTERANCES = 40
export const SUMMARY_MAX_TOKENS = 700
export const GROQ_SUMMARY_URL = 'https://api.groq.com/openai/v1/chat/completions'
export const GEMINI_SUMMARY_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'

/**
 * The conversation as plain lines for the model: what the other person said in
 * Korean (with its original when it adds anything), and my Korean with the
 * translation the other person heard.
 */
export function transcriptText(list: Utterance[], limit = SUMMARY_MAX_UTTERANCES): string {
  const rows: string[] = []
  for (const u of list.slice(-limit)) {
    if (u.lang === 'other') continue
    if (u.lang === 'ko') {
      const mine = u.original.trim()
      if (!mine) continue
      const back = u.translation.trim()
      rows.push(back ? `나: ${mine} (→ ${back})` : `나: ${mine}`)
    } else {
      const ko = u.translation.trim()
      const original = u.original.trim()
      const said = ko || original
      if (!said) continue
      rows.push(original && original !== said ? `상대: ${said} (원문: ${original})` : `상대: ${said}`)
    }
  }
  return rows.join('\n')
}

/** The prompt: Korean, short lines, only what the conversation actually says. */
export function buildSummaryPrompt(): string {
  return `You are summarizing a conversation a Korean traveler had abroad. The summary is read on a phone card and on a tiny smart-glasses lens.
Write it in Korean, at most ${SUMMARY_MAX_LINES} lines, one fact per line.
No heading, no bullet characters, no numbering, no preamble, no closing remark.
Keep, in this order when they exist:
- what was agreed or decided
- prices and amounts exactly as said, with the currency
- times, dates and places
- what to do next
Skip greetings and small talk. Never invent a fact that is not in the conversation. If there is nothing worth keeping, answer with one line: 정리할 내용이 없습니다.
Output only those lines.`
}

export function buildSummaryRequest(history: string, model: string): Record<string, unknown> {
  return {
    model,
    temperature: 0,
    max_tokens: SUMMARY_MAX_TOKENS,
    messages: [
      { role: 'system', content: buildSummaryPrompt() },
      { role: 'user', content: history },
    ],
  }
}

export function buildGeminiSummaryRequest(history: string): Record<string, unknown> {
  return {
    contents: [{ role: 'user', parts: [{ text: `${buildSummaryPrompt()}\n\n${history}` }] }],
    generationConfig: { temperature: 0, maxOutputTokens: SUMMARY_MAX_TOKENS },
  }
}

/** Fences, headings and bullet markers are removed: the card draws plain lines. */
export function parseSummary(raw: string): string[] {
  let text = (raw ?? '').replace(/\r\n?/g, '\n').trim()
  if (!text) return []
  const fence = text.match(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/)
  if (fence) text = fence[1].trim()
  const out: string[] = []
  for (const line of text.split('\n')) {
    const clean = line
      .replace(/^\s*(?:[-*•·]|\d{1,2}[.)])\s*/, '')
      .replace(/^\s*(?:대화\s*)?요약\s*[:：]\s*/, '')
      .replace(/\*\*/g, '')
      .trim()
    if (!clean) continue
    out.push(clean.slice(0, 120))
    if (out.length >= SUMMARY_MAX_LINES) break
  }
  return out
}

async function readError(res: Response): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  return json?.error?.message ?? res.statusText
}

async function groqSummary(
  history: string,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch,
): Promise<string[]> {
  let res: Response
  try {
    res = await fetchFn(GROQ_SUMMARY_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildSummaryRequest(history, model)),
    })
  } catch {
    throw new Error('요약을 만들지 못했습니다. 인터넷 연결을 확인하세요.')
  }
  if (!res.ok) {
    const why = await readError(res)
    if (res.status === 429) throw new Error('요약: Groq 무료 사용량 한도에 걸렸습니다. 잠시 뒤 다시 시도합니다.')
    if (res.status === 401 || res.status === 403) throw new Error('요약: Groq API 키를 확인하세요.')
    throw new Error(`요약 오류 ${res.status}: ${why || '알 수 없는 오류'}`)
  }
  const json = (await res.json().catch(() => ({}))) as {
    choices?: { message?: { content?: unknown } }[]
  }
  const content = json?.choices?.[0]?.message?.content
  return parseSummary(typeof content === 'string' ? content : '')
}

async function geminiSummary(
  history: string,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch,
): Promise<string[]> {
  let res: Response
  try {
    res = await fetchFn(`${GEMINI_SUMMARY_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(buildGeminiSummaryRequest(history)),
    })
  } catch {
    throw new Error('요약을 만들지 못했습니다. 인터넷 연결을 확인하세요.')
  }
  if (!res.ok) {
    const why = await readError(res)
    if (/location is not supported/i.test(why)) {
      throw new Error('요약: Gemini가 이 지역에서는 막혀 있습니다. Groq 키를 넣어 주세요.')
    }
    throw new Error(`요약 오류 ${res.status}: ${why || '알 수 없는 오류'}`)
  }
  const json = (await res.json().catch(() => ({}))) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[]
  }
  const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  return parseSummary(text)
}

export interface SummaryOptions {
  groqKey?: string
  groqModel?: string
  geminiKey?: string
  geminiModel?: string
}

/** The summary from whichever saved key answers: Groq, then Gemini. */
export async function summarizeConversation(
  history: string,
  opts: SummaryOptions,
  fetchFn: typeof fetch = fetch,
): Promise<string[]> {
  const text = history.trim()
  if (!text) return []
  const groqKey = (opts.groqKey ?? '').trim()
  const geminiKey = (opts.geminiKey ?? '').trim()
  let firstError: unknown = null
  if (groqKey) {
    try {
      const got = await groqSummary(text, groqKey, opts.groqModel || 'openai/gpt-oss-120b', fetchFn)
      if (got.length) return got
    } catch (e) {
      firstError = e
      if (!geminiKey) throw e
    }
  }
  if (geminiKey) {
    const got = await geminiSummary(text, geminiKey, opts.geminiModel || 'gemini-2.5-flash', fetchFn)
    if (got.length) return got
  }
  if (firstError) throw firstError
  if (!groqKey && !geminiKey) throw new Error('요약은 Groq 또는 Gemini 키가 있어야 만들 수 있습니다.')
  throw new Error('요약을 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
}
