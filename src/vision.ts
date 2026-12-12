// Reads text out of a photo (a menu, a sign, a label, a screen) in any language
// and translates it into Korean for the lens and the phone.
//
// The photo never goes to a new service: it uses the Groq key the wearer already
// has (a multimodal model), and falls back to their Gemini key when Groq refuses
// or no Groq key is saved. Both endpoints are already in app.json's network
// whitelist for the speech engines.
//
// 1.3.4 — why this file changed shape: the two Llama 4 vision models 1.3.3 asked
// for were shut down by Groq (Maverick on 2026-03-09, Scout on 2026-07-17), so
// every photo translation on a Groq-only install failed with "번역이 안되" and no
// explanation. The model list below is a wish list that is checked against what
// the key actually offers (`GET /models`), so a rename on Groq's side degrades
// to "a model this key has" instead of failing, and every failure carries the
// HTTP status and Groq's own message so the phone can show the real reason.

import type { Settings } from './settings'

/** Best first. Checked against the key's own model list before it is believed. */
export const GROQ_VISION_MODELS = [
  'qwen/qwen3.8-27b',
  'meta-models/muse-spark-open',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
]
export const GROQ_VISION_MODEL = GROQ_VISION_MODELS[0]
export const GROQ_VISION_FALLBACK = GROQ_VISION_MODELS[1]
export const GEMINI_VISION_MODEL = 'gemini-2.5-flash'
export const GEMINI_VISION_FALLBACK = 'gemini-flash-latest'
export const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions'
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'
export const VISION_MAX_TOKENS = 1600
/** How many discovered models are tried after the wish list is exhausted. */
export const MAX_DISCOVERED_MODELS = 3

export type PhotoProvider = 'groq' | 'gemini'

export interface PhotoTranslation {
  /** Text found in the photo, line by line. May be empty. */
  source: string
  /** Korean translation, line by line, in the same order. */
  korean: string
  provider: PhotoProvider
  /** The model that actually answered (shown on the phone when it fails). */
  model?: string
}

export class VisionError extends Error {
  constructor(
    message: string,
    /** Retrying the same request will not help (no key, wrong key, no text). */
    readonly fatal = false,
    /** The account cannot use this model name; another vision model may work. */
    readonly modelMissing = false,
    /** HTTP status from the provider, when there was an answer at all. */
    readonly status?: number,
  ) {
    super(message)
  }
}

/**
 * The reading prompt. The photo may be in any language, and the wearer is always
 * a Korean speaker, so the answer is Korean whatever was photographed.
 */
export const VISION_PROMPT = `You are a translator running inside smart glasses worn by a Korean traveler abroad.
The photo shows text in some language: a restaurant menu, a shop sign, a label, a ticket or a phone screen. The language may be Vietnamese, English, Japanese, Chinese, Korean, Thai, German, Russian, French, Spanish or any other — read whatever is printed.

Read the sign the way a person reads it, not line by line, and answer with ONE JSON object, nothing else:
{"source":"...","korean":"..."}

How to read it:
- MERGE: a sentence wrapped over several lines is ONE line. "KHÔNG HÚT THUỐC / TRONG PHÒNG" is a single instruction: 객실 내 금연.
- DEDUPLICATE: when the sign says the same thing in several languages (the local language, English and Korean) or repeats it, output it ONCE as one Korean line. Never write the same meaning twice. Example: "KHÔNG HÚT THUỐC TRONG PHÒNG / NO SMOKING IN THE ROOM / 객실 내 금연" → one line: 객실 내 금연.
- SKIP KOREAN: text already printed in Korean needs no translation, so leave it out — unless the photo has no other text, in which case copy that Korean once so the wearer still sees it.
- KEEP what a traveler acts on: menu items with prices, warnings and rules, opening hours, ticket and room prices, addresses, phone numbers. Skip logos, decorative letters, brand names that carry no information, and text too blurry to read.

- "source": the text exactly as printed, in its own script and spelling, keeping prices and numbers. When several lines were merged or deduplicated into one meaning, write that meaning once, in the most informative language on the sign (the local language first). One source line per Korean line, in the same order.
- "korean": the Korean translation of each source line, in the same order and on the same line, so a Korean reader can match them one to one. For a menu write "음식 이름 — 가격" using the price as printed (e.g. "쌀국수 — 50,000동"). Keep it short: this is read on a tiny lens — at most 8 lines, one line per item or rule. No commentary, no romanization, no notes.
- If the photo has no readable text, answer {"source":"","korean":""}.
- Never answer in English. Translate into natural Korean.`

/**
 * The rules the prompt leans on, named for the tests: a sign read line by line
 * repeated one Korean sentence four times on the lens (1.3.4), so the prompt
 * has to ask for a merge, a dedupe and a skip of Korean text.
 */
export const VISION_MERGE_RULE = 'MERGE: a sentence wrapped over several lines is ONE line.'
export const VISION_DEDUPE_RULE =
  'DEDUPLICATE: when the sign says the same thing in several languages'
export const VISION_SKIP_KOREAN_RULE = 'SKIP KOREAN: text already printed in Korean needs no translation'

function tidyLines(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

/** Pulls the first JSON object out of an answer, fenced or not. */
function jsonObject(raw: string): { source?: unknown; korean?: unknown } | null {
  const text = raw.trim()
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = fenced ? [fenced[1], text] : [text]
  for (const c of candidates) {
    const start = c.indexOf('{')
    const end = c.lastIndexOf('}')
    if (start < 0 || end <= start) continue
    try {
      const o = JSON.parse(c.slice(start, end + 1)) as unknown
      if (o && typeof o === 'object') return o as { source?: unknown; korean?: unknown }
    } catch {
      /* the next candidate */
    }
  }
  return null
}

/** Turns a model answer into the two lens lines; prose is kept as Korean. */
export function parseVisionAnswer(raw: string): { source: string; korean: string } {
  const o = jsonObject(raw)
  if (o) {
    const source = typeof o.source === 'string' ? tidyLines(o.source) : ''
    const korean = typeof o.korean === 'string' ? tidyLines(o.korean) : ''
    return { source, korean }
  }
  // A model that ignored the JSON rule still read the photo: keep its Korean
  // rather than lose the translation, with no original to pair it.
  return { source: '', korean: tidyLines(raw.replace(/```/g, '')) }
}

/** Groq vision request: one data-URL image plus the reading prompt. */
export function buildGroqVisionRequest(dataUrl: string, model = GROQ_VISION_MODEL): Record<string, unknown> {
  return {
    model,
    temperature: 0,
    max_tokens: VISION_MAX_TOKENS,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: VISION_PROMPT },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
  }
}

export function parseGroqVision(json: unknown): { source: string; korean: string } {
  const content = (json as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message
    ?.content
  return parseVisionAnswer(typeof content === 'string' ? content : '')
}

export function dataUrlParts(dataUrl: string): { mimeType: string; data: string } {
  const m = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl.trim())
  if (!m) throw new VisionError('사진을 읽지 못했습니다. 다시 선택해 주세요.', false)
  return { mimeType: m[1], data: m[2] }
}

/** Gemini vision request: inline image bytes plus the same prompt. */
export function buildGeminiVisionRequest(dataUrl: string): Record<string, unknown> {
  const { mimeType, data } = dataUrlParts(dataUrl)
  return {
    contents: [
      {
        role: 'user',
        parts: [{ inlineData: { mimeType, data } }, { text: VISION_PROMPT }],
      },
    ],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: { source: { type: 'STRING' }, korean: { type: 'STRING' } },
        required: ['source', 'korean'],
      },
    },
  }
}

export function parseGeminiVision(json: unknown): { source: string; korean: string } {
  const text = (json as { candidates?: { content?: { parts?: { text?: string }[] } }[] })?.candidates?.[0]
    ?.content?.parts?.map((p) => p.text ?? '')
    .join('')
  return parseVisionAnswer(typeof text === 'string' ? text : '')
}

const MODEL_UNAVAILABLE =
  /model_not_found|does not exist|do not have access|no access to (this |the )?model|model_permission_blocked|decommissioned|invalid model|model[^.\n]*not found|model is not supported|unsupported model/i

/** A model name that only reads text; asking it for an image is a 400. */
const NOT_VISION = /(whisper|tts|guard|safeguard|embed|moderation|playai|orpheus|distil|rerank)/i
/** Names that look multimodal, for models found through `GET /models`. */
const VISION_LOOKING = /(llama-4|llama-3\.2|qwen.*vl|qwen3\.\d|muse-spark|vision|multimodal|gemma.*vision)/i

/**
 * The vision models this key can actually use, best first: the wish list that is
 * present in `ids`, then anything else whose name looks multimodal.
 */
export function rankVisionModels(ids: string[]): string[] {
  const known = GROQ_VISION_MODELS.filter((m) => ids.includes(m))
  const extra = ids
    .filter((id) => VISION_LOOKING.test(id) && !known.includes(id) && !NOT_VISION.test(id))
    .sort()
  return [...known, ...extra]
}

/** One line per failed attempt, so the phone can show the real reason. */
function attemptNote(model: string, e: unknown): string {
  if (e instanceof VisionError) return `${model}: ${e.message}`
  const msg = e instanceof Error ? e.message : String(e)
  return `${model}: ${msg}`
}

function describeGroqVisionError(status: number, message: string): VisionError {
  const missing = status === 404 || MODEL_UNAVAILABLE.test(message)
  if (missing) {
    return new VisionError(
      `이 사진 번역 모델을 쓸 수 없습니다 (HTTP ${status}: ${message || 'model not found'}).`,
      false,
      true,
      status,
    )
  }
  if (status === 401 || status === 403 || /invalid api key|unauthorized/i.test(message)) {
    return new VisionError(
      `Groq API 키가 올바르지 않습니다 (HTTP ${status}: ${message || 'unauthorized'}). 설정에서 키를 확인하세요.`,
      true,
      false,
      status,
    )
  }
  if (status === 413) {
    return new VisionError(`사진이 너무 큽니다 (HTTP 413). 조금 더 작게 찍어 보세요.`, false, false, status)
  }
  if (status === 429) {
    return new VisionError(
      `Groq 무료 사용량 한도에 걸렸습니다 (HTTP 429: ${message || 'rate limited'}). 잠시 뒤 다시 시도해 주세요.`,
      false,
      false,
      status,
    )
  }
  if (status === 400 && /image|media|content/i.test(message)) {
    return new VisionError(
      `이 사진을 읽지 못했습니다 (HTTP 400: ${message}). 사진을 다시 찍어 주세요.`,
      false,
      false,
      status,
    )
  }
  return new VisionError(`Groq 사진 번역 오류 ${status}: ${message || '알 수 없는 오류'}`, false, false, status)
}

function describeGeminiVisionError(status: number, message: string): VisionError {
  if (/User location is not supported|location is not supported/i.test(message)) {
    return new VisionError(
      'Gemini가 이 지역(베트남)에서는 막혀 있습니다 (User location is not supported). 설정에서 Groq 키를 넣고 다시 시도해 주세요.',
      true,
      false,
      status,
    )
  }
  if (status === 404 || MODEL_UNAVAILABLE.test(message)) {
    return new VisionError(
      `이 사진 번역 모델을 쓸 수 없습니다 (HTTP ${status}: ${message || 'model not found'}).`,
      false,
      true,
      status,
    )
  }
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|API key expired/i.test(message)) {
    return new VisionError(
      `Gemini API 키가 올바르지 않습니다 (HTTP ${status}: ${message || 'invalid key'}). 설정에서 키를 확인하세요.`,
      true,
      false,
      status,
    )
  }
  if (status === 429) {
    return new VisionError(
      `Gemini 무료 사용량 한도에 걸렸습니다 (HTTP 429: ${message || 'rate limited'}). 잠시 뒤 다시 시도해 주세요.`,
      false,
      false,
      status,
    )
  }
  return new VisionError(`Gemini 사진 번역 오류 ${status}: ${message || '알 수 없는 오류'}`, false, false, status)
}

async function groqVisionOnce(
  dataUrl: string,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch,
): Promise<PhotoTranslation> {
  let res: Response
  try {
    res = await fetchFn(GROQ_CHAT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildGroqVisionRequest(dataUrl, model)),
    })
  } catch {
    throw new VisionError('인터넷 연결을 확인하세요. (Groq에 연결하지 못했습니다)', false)
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  if (!res.ok) {
    throw describeGroqVisionError(res.status, json?.error?.message ?? res.statusText)
  }
  const out = parseGroqVision(json)
  return { ...out, provider: 'groq', model }
}

async function geminiVisionOnce(
  dataUrl: string,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch,
): Promise<PhotoTranslation> {
  let res: Response
  try {
    res = await fetchFn(`${GEMINI_BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(buildGeminiVisionRequest(dataUrl)),
    })
  } catch {
    throw new VisionError('인터넷 연결을 확인하세요. (Gemini에 연결하지 못했습니다)', false)
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  if (!res.ok) {
    throw describeGeminiVisionError(res.status, json?.error?.message ?? res.statusText)
  }
  const out = parseGeminiVision(json)
  return { ...out, provider: 'gemini', model }
}

/** The key's own model list; '' when it cannot be read (not fatal here). */
async function listGroqModels(apiKey: string, fetchFn: typeof fetch): Promise<string[]> {
  try {
    const res = await fetchFn('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    if (!res.ok) return []
    const json = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] }
    return Array.isArray(json.data) ? json.data.map((m) => m.id ?? '').filter(Boolean) : []
  } catch {
    return []
  }
}

/**
 * Groq first: the wish list in order, then — when this key has none of those
 * names — the multimodal models its own model list offers. A name that is gone
 * from Groq is therefore no longer a dead end.
 */
export async function groqVision(
  dataUrl: string,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<PhotoTranslation> {
  const tried = new Set<string>()
  const notes: string[] = []
  let lastError: unknown = null

  for (const model of GROQ_VISION_MODELS) {
    tried.add(model)
    try {
      return await groqVisionOnce(dataUrl, apiKey, model, fetchFn)
    } catch (e) {
      notes.push(attemptNote(model, e))
      lastError = e
      // Only a missing model is worth another name; a bad key, a rate limit or
      // an unreadable photo answers the same way for every model.
      if (!(e instanceof VisionError) || !e.modelMissing) throw e
    }
  }

  const discovered = rankVisionModels(await listGroqModels(apiKey, fetchFn)).filter(
    (m) => !tried.has(m),
  )
  for (const model of discovered.slice(0, MAX_DISCOVERED_MODELS)) {
    tried.add(model)
    try {
      return await groqVisionOnce(dataUrl, apiKey, model, fetchFn)
    } catch (e) {
      notes.push(attemptNote(model, e))
      lastError = e
      if (!(e instanceof VisionError) || !e.modelMissing) throw e
    }
  }

  const status = lastError instanceof VisionError ? lastError.status : undefined
  const listed = discovered.length ? ` · 쓸 수 있는 후보: ${discovered.slice(0, 5).join(', ')}` : ''
  throw new VisionError(
    `Groq 키로 사진을 읽을 수 있는 모델을 찾지 못했습니다${status ? ` (마지막 HTTP ${status})` : ''}${listed}. ` +
      'Groq 콘솔(console.groq.com)의 Limits에서 이미지 모델 사용이 켜져 있는지 확인하거나, Gemini 키(aistudio.google.com/apikey)를 넣으면 사진 번역이 그쪽으로 됩니다. ' +
      `시도: ${notes.join(' / ')}`,
    false,
    true,
    status,
  )
}

/** Gemini vision with the same model fallback. */
export async function geminiVision(
  dataUrl: string,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<PhotoTranslation> {
  try {
    return await geminiVisionOnce(dataUrl, apiKey, GEMINI_VISION_MODEL, fetchFn)
  } catch (e) {
    if (e instanceof VisionError && e.modelMissing) {
      return geminiVisionOnce(dataUrl, apiKey, GEMINI_VISION_FALLBACK, fetchFn)
    }
    throw e
  }
}

function ensureText(out: PhotoTranslation): PhotoTranslation {
  if (!out.korean.trim()) {
    throw new VisionError(
      '사진에서 읽을 수 있는 글자를 찾지 못했습니다. 글자가 크게 보이도록 다시 찍어 보세요. (모델은 응답했지만 번역문이 비어 있었습니다)',
      false,
      false,
    )
  }
  return out
}

/**
 * Translates one photo with whichever saved key can do it: Groq (a multimodal
 * model) when a Groq key exists, then Gemini when Groq fails or is absent.
 * Every failure message carries the provider's status and text.
 */
export async function translatePhoto(
  dataUrl: string,
  settings: Settings,
  fetchFn: typeof fetch = fetch,
): Promise<PhotoTranslation> {
  if (!/^data:image\//i.test(dataUrl.trim())) {
    throw new VisionError('사진을 읽지 못했습니다. 다시 선택해 주세요.', false)
  }
  const groqKey = settings.groqKey.trim()
  const geminiKey = settings.geminiKey.trim()
  if (!groqKey && !geminiKey) {
    throw new VisionError(
      '사진 번역에는 Groq 또는 Gemini 키가 필요합니다. 아래 “설정 · 번역 엔진과 API 키”에서 무료 키를 넣어 주세요. (키가 없어 사진을 보낼 곳이 없습니다)',
      true,
    )
  }
  let groqError: unknown = null
  if (groqKey) {
    try {
      return ensureText(await groqVision(dataUrl, groqKey, fetchFn))
    } catch (e) {
      groqError = e
      if (!geminiKey) {
        // No second route: say why Groq failed, and what would fix it.
        const why = e instanceof VisionError ? e.message : String(e)
        throw new VisionError(
          `${why} — 사진 번역을 대신할 Gemini 키가 없습니다. Gemini 키를 넣으면 Gemini로 사진을 읽습니다.`,
          e instanceof VisionError ? e.fatal : false,
          false,
          e instanceof VisionError ? e.status : undefined,
        )
      }
    }
  }
  try {
    return ensureText(await geminiVision(dataUrl, geminiKey, fetchFn))
  } catch (e) {
    // Both routes failed: the Gemini message is the actionable one when it is a
    // key or region problem, otherwise say Groq failed too.
    if (e instanceof VisionError && e.fatal) throw e
    if (groqError instanceof VisionError && groqError.fatal) throw groqError
    if (groqError instanceof VisionError) {
      const gem = e instanceof VisionError ? e.message : String(e)
      throw new VisionError(`Groq: ${groqError.message} / Gemini: ${gem}`, false, false, groqError.status)
    }
    throw e instanceof VisionError ? e : new VisionError('사진 번역에 실패했습니다.', false)
  }
}
