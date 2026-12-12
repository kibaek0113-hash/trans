// 💬 Reply suggestions: two short answers the wearer could say back, in the
// other person's language, each with its Korean pronunciation (한글 발음) and
// its Korean meaning.
//
// The traveler's hard part is not understanding — the lens already translates —
// it is answering. This module asks the same key the app already uses (Groq
// first, because Gemini is blocked in Vietnam) for exactly two lines, and parses
// them defensively: models sometimes number them, fence them or drop a field,
// and a broken answer must never reach the phone screen as raw output.
//
// No streaming, no retries: one short request after a finished sentence.

import { isAuto, language, languageNameEn } from './languages'

export interface ReplySuggestion {
  /** The reply as the other person would hear it. */
  text: string
  /** Korean pronunciation, so it can simply be read aloud. */
  pron: string
  /** What it means, in Korean. */
  meaning: string
}

export const REPLY_COUNT = 2
export const REPLY_MAX_TOKENS = 500
export const GROQ_REPLY_URL = 'https://api.groq.com/openai/v1/chat/completions'
export const GEMINI_REPLY_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'

/** The language the reply is written in (English when the language is auto). */
export function replyLangName(targetLang: string): string {
  if (!targetLang || isAuto(targetLang)) return 'English'
  return languageNameEn(targetLang)
}

/** Korean name of the reply language, for the note under the toggle. */
export function replyLangNameKo(targetLang: string): string {
  if (!targetLang || isAuto(targetLang)) return '영어'
  return language(targetLang).nameKo
}

/**
 * The prompt. The three-field line format is what makes the answer cheap to
 * parse and impossible to confuse: no JSON that a small model can break, no
 * markdown that would end up on the phone.
 */
export function replySystemPrompt(targetLang: string): string {
  const name = replyLangName(targetLang)
  return `You help a Korean traveler abroad answer the person in front of them.
The other person just said what is quoted below. Write exactly ${REPLY_COUNT} short replies the traveler could say back, in ${name}.
Each reply must be natural, polite everyday speech a traveler can say out loud, and different from the other one (for example one answer and one polite question).
Answer with ${REPLY_COUNT} lines and nothing else. Each line has exactly three parts separated by " | ":
the reply in ${name} | its pronunciation written in Korean Hangul (한글 발음) | its short meaning in Korean
No numbering, no quotes, no explanation, no markdown, no English unless ${name} is English.`
}

/** The user turn: what was said, in both languages. */
export function buildReplyUserMessage(original: string, korean: string): string {
  const said = original.trim()
  const ko = korean.trim()
  if (!said) return `They said: ${ko}`
  if (ko && ko !== said) return `They said (original): ${said}\nKorean meaning: ${ko}`
  return `They said: ${said}`
}

export function buildReplyRequest(
  original: string,
  korean: string,
  model: string,
  targetLang = 'vi',
): Record<string, unknown> {
  return {
    model,
    temperature: 0.3,
    max_tokens: REPLY_MAX_TOKENS,
    messages: [
      { role: 'system', content: replySystemPrompt(targetLang) },
      { role: 'user', content: buildReplyUserMessage(original, korean) },
    ],
  }
}

export function buildGeminiReplyRequest(original: string, korean: string, targetLang = 'vi'): Record<string, unknown> {
  return {
    contents: [
      {
        role: 'user',
        parts: [{ text: `${replySystemPrompt(targetLang)}\n\n${buildReplyUserMessage(original, korean)}` }],
      },
    ],
    generationConfig: { temperature: 0.3, maxOutputTokens: REPLY_MAX_TOKENS },
  }
}

function jsonReplies(raw: string): ReplySuggestion[] {
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((v) => {
        const o = (v ?? {}) as Record<string, unknown>
        const text = String(o.reply ?? o.text ?? o.answer ?? '').trim()
        const pron = String(o.pron ?? o.pronunciation ?? o.hangul ?? '').trim()
        const meaning = String(o.meaning ?? o.korean ?? o.note ?? '').trim()
        return { text, pron, meaning }
      })
      .filter((r) => !!r.text)
  } catch {
    return []
  }
}

/**
 * Reads the model's answer into at most two suggestions.
 * Accepts `reply | pron | meaning`, a shorter `reply | meaning`, a parenthesised
 * `reply (pron) - meaning`, numbering, bullets and a JSON array.
 */
export function parseReplies(raw: string): ReplySuggestion[] {
  let text = (raw ?? '').replace(/\r\n?/g, '\n').trim()
  if (!text) return []
  const fence = text.match(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/)
  if (fence) text = fence[1].trim()
  const fromJson = jsonReplies(text)
  if (fromJson.length) return fromJson.slice(0, REPLY_COUNT)

  const out: ReplySuggestion[] = []
  for (const line of text.split('\n')) {
    const clean = line
      .replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s*/, '')
      .replace(/^["'`“”‘’]|["'`“”‘’]$/g, '')
      .trim()
    if (!clean) continue
    if (/^\|+$/.test(clean)) continue
    const parts = clean.split('|').map((p) => p.trim().replace(/^["'`“”‘’]|["'`“”‘’]$/g, '').trim())
    let reply: ReplySuggestion
    if (parts.length >= 3) {
      reply = { text: parts[0], pron: parts[1], meaning: parts.slice(2).join(' ') }
    } else if (parts.length === 2) {
      // The model dropped the pronunciation or the meaning. Korean text is the
      // meaning; anything else is the pronunciation.
      const second = parts[1]
      const korean = /[가-힣]/.test(second)
      reply = korean
        ? { text: parts[0], pron: '', meaning: second }
        : { text: parts[0], pron: second, meaning: '' }
    } else {
      // "Xin chào (신 차오) - 안녕하세요": pronunciation in brackets, meaning after.
      const bracketed = clean.match(/^(.+?)\s*[(（]([^)）]+)[)）]\s*(?:[-–—:：]\s*(.+))?$/)
      if (bracketed && /[가-힣]/.test(bracketed[2])) {
        reply = { text: bracketed[1].trim(), pron: bracketed[2].trim(), meaning: (bracketed[3] ?? '').trim() }
      } else {
        reply = { text: clean, pron: '', meaning: '' }
      }
    }
    if (!reply.text) continue
    // `text | pron | meaning`: a model that answered "없음" means no pronunciation.
    if (/^(없음|-|n\/a|none)$/i.test(reply.pron)) reply.pron = ''
    if (/^(없음|-|n\/a|none)$/i.test(reply.meaning)) reply.meaning = ''
    out.push(reply)
    if (out.length >= REPLY_COUNT) break
  }
  return out
}

async function readError(res: Response): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  return json?.error?.message ?? res.statusText
}

/** Groq chat/completions with the key the app already stores. */
export async function groqReplies(
  original: string,
  korean: string,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch = fetch,
  targetLang = 'vi',
): Promise<ReplySuggestion[]> {
  let res: Response
  try {
    res = await fetchFn(GROQ_REPLY_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildReplyRequest(original, korean, model, targetLang)),
    })
  } catch {
    throw new Error('추천 답장을 만들지 못했습니다. 인터넷 연결을 확인하세요.')
  }
  if (!res.ok) {
    const why = await readError(res)
    if (res.status === 429) throw new Error('추천 답장: Groq 무료 사용량 한도에 걸렸습니다. 잠시 뒤 다시 시도합니다.')
    if (res.status === 401 || res.status === 403) {
      throw new Error('추천 답장: Groq API 키를 확인하세요.')
    }
    throw new Error(`추천 답장 오류 ${res.status}: ${why || '알 수 없는 오류'}`)
  }
  const json = (await res.json().catch(() => ({}))) as {
    choices?: { message?: { content?: unknown } }[]
  }
  const content = json?.choices?.[0]?.message?.content
  return parseReplies(typeof content === 'string' ? content : '')
}

/** Gemini fallback: used when no Groq key is saved or Groq refused. */
export async function geminiReplies(
  original: string,
  korean: string,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch = fetch,
  targetLang = 'vi',
): Promise<ReplySuggestion[]> {
  let res: Response
  try {
    res = await fetchFn(`${GEMINI_REPLY_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(buildGeminiReplyRequest(original, korean, targetLang)),
    })
  } catch {
    throw new Error('추천 답장을 만들지 못했습니다. 인터넷 연결을 확인하세요.')
  }
  if (!res.ok) {
    const why = await readError(res)
    if (/location is not supported/i.test(why)) {
      throw new Error('추천 답장: Gemini가 이 지역에서는 막혀 있습니다. Groq 키를 넣어 주세요.')
    }
    throw new Error(`추천 답장 오류 ${res.status}: ${why || '알 수 없는 오류'}`)
  }
  const json = (await res.json().catch(() => ({}))) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[]
  }
  const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  return parseReplies(text)
}

export interface ReplyOptions {
  original: string
  korean: string
  targetLang: string
  groqKey?: string
  groqModel?: string
  geminiKey?: string
  geminiModel?: string
}

/**
 * Two suggestions with whichever saved key can answer, in the same order the app
 * uses everywhere else: Groq (works in Vietnam), then Gemini.
 */
export async function suggestReplies(
  opts: ReplyOptions,
  fetchFn: typeof fetch = fetch,
): Promise<ReplySuggestion[]> {
  const target = opts.targetLang || 'vi'
  const groqKey = (opts.groqKey ?? '').trim()
  const geminiKey = (opts.geminiKey ?? '').trim()
  if (!groqKey && !geminiKey) {
    throw new Error('추천 답장을 만들려면 Groq 또는 Gemini 키가 필요합니다.')
  }
  let firstError: unknown = null
  if (groqKey) {
    try {
      const got = await groqReplies(
        opts.original,
        opts.korean,
        groqKey,
        opts.groqModel || 'openai/gpt-oss-120b',
        fetchFn,
        target,
      )
      if (got.length) return got
    } catch (e) {
      firstError = e
      if (!geminiKey) throw e
    }
  }
  if (geminiKey) {
    const got = await geminiReplies(
      opts.original,
      opts.korean,
      geminiKey,
      opts.geminiModel || 'gemini-2.5-flash',
      fetchFn,
      target,
    )
    if (got.length) return got
  }
  if (firstError) throw firstError
  throw new Error('추천 답장을 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
}
