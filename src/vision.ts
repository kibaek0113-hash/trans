// Reads Vietnamese text out of a photo (a menu, a sign, a screen) and translates
// it into Korean for the lens and the phone.
//
// The photo never goes to a new service: it uses the Groq key the wearer already
// has (Llama 4 vision), and falls back to their Gemini key when Groq refuses or
// no Groq key is saved. Both endpoints are already in app.json's network
// whitelist for the speech engines.

import type { Settings } from './settings'

export const GROQ_VISION_MODEL = 'meta-llama/llama-4-maverick-17b-128e-instruct'
export const GROQ_VISION_FALLBACK = 'meta-llama/llama-4-scout-17b-16e-instruct'
export const GEMINI_VISION_MODEL = 'gemini-2.5-flash'
export const GEMINI_VISION_FALLBACK = 'gemini-flash-latest'
export const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions'
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'
export const VISION_MAX_TOKENS = 1200

export type PhotoProvider = 'groq' | 'gemini'

export interface PhotoTranslation {
  /** Vietnamese text found in the photo, line by line. May be empty. */
  source: string
  /** Korean translation, line by line, in the same order. */
  korean: string
  provider: PhotoProvider
}

export class VisionError extends Error {
  constructor(
    message: string,
    /** Retrying the same request will not help (no key, wrong key, no text). */
    readonly fatal = false,
    /** The account cannot use this model name; another vision model may work. */
    readonly modelMissing = false,
  ) {
    super(message)
  }
}

export const VISION_PROMPT = `You are a translator running inside smart glasses worn by a Korean traveler in Vietnam.
The photo shows Vietnamese text: a restaurant menu, a shop sign, a label, a ticket or a phone screen.

Read the Vietnamese text and answer with ONE JSON object, nothing else:
{"source":"...","korean":"..."}

- "source": the Vietnamese text exactly as printed, keeping diacritics, prices and numbers. Put each menu item, sign line or sentence on its own line. At most 8 lines: if the photo has more text, keep the 8 lines a traveler needs most (main dishes with prices, warnings, opening hours). Skip text that is too blurry to read, logos and decorative letters.
- "korean": the Korean translation of each source line, in the same order and on the same line, so a Korean reader can match them one to one. For a menu write "음식 이름 — 가격" using the price as printed (e.g. "Pho bo — 50,000동"). Keep it short: this is read on a tiny lens. No commentary, no romanization, no notes.
- If the photo has no readable Vietnamese text, answer {"source":"","korean":""}.
- Never answer in English. Translate into natural Korean.`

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
  // rather than lose the translation, with no Vietnamese original to pair it.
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

function describeGroqVisionError(status: number, message: string): VisionError {
  const missing = status === 404 || MODEL_UNAVAILABLE.test(message)
  if (missing) return new VisionError('이 사진 번역 모델을 쓸 수 없습니다. 다른 모델로 다시 시도합니다.', false, true)
  if (status === 401 || status === 403 || /invalid api key|unauthorized/i.test(message)) {
    return new VisionError('Groq API 키가 올바르지 않습니다. 설정에서 키를 확인하세요.', true)
  }
  if (status === 413) return new VisionError('사진이 너무 큽니다. 조금 더 작게 찍어 보세요.', false)
  if (status === 429) {
    return new VisionError('Groq 무료 사용량 한도에 걸렸습니다. 잠시 뒤 다시 시도해 주세요.', false)
  }
  if (status === 400 && /image|media|content/i.test(message)) {
    return new VisionError('이 사진을 읽지 못했습니다. 사진을 다시 찍어 주세요.', false)
  }
  return new VisionError(`Groq 사진 번역 오류 ${status}: ${message || '알 수 없는 오류'}`, false)
}

function describeGeminiVisionError(status: number, message: string): VisionError {
  if (/User location is not supported|location is not supported/i.test(message)) {
    return new VisionError(
      'Gemini가 이 지역(베트남)에서는 막혀 있습니다. 설정에서 Groq 키를 넣고 다시 시도해 주세요.',
      true,
    )
  }
  if (status === 404 || MODEL_UNAVAILABLE.test(message)) {
    return new VisionError('이 사진 번역 모델을 쓸 수 없습니다. 다른 모델로 다시 시도합니다.', false, true)
  }
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|API key expired/i.test(message)) {
    return new VisionError('Gemini API 키가 올바르지 않습니다. 설정에서 키를 확인하세요.', true)
  }
  if (status === 429) {
    return new VisionError('Gemini 무료 사용량 한도에 걸렸습니다. 잠시 뒤 다시 시도해 주세요.', false)
  }
  return new VisionError(`Gemini 사진 번역 오류 ${status}: ${message || '알 수 없는 오류'}`, false)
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
    throw new VisionError('인터넷 연결을 확인하세요.', false)
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  if (!res.ok) {
    throw describeGroqVisionError(res.status, json?.error?.message ?? res.statusText)
  }
  const out = parseGroqVision(json)
  return { ...out, provider: 'groq' }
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
    throw new VisionError('인터넷 연결을 확인하세요.', false)
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  if (!res.ok) {
    throw describeGeminiVisionError(res.status, json?.error?.message ?? res.statusText)
  }
  const out = parseGeminiVision(json)
  return { ...out, provider: 'gemini' }
}

/** Groq first; a model this key cannot use falls back to the other Llama 4. */
export async function groqVision(
  dataUrl: string,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<PhotoTranslation> {
  try {
    return await groqVisionOnce(dataUrl, apiKey, GROQ_VISION_MODEL, fetchFn)
  } catch (e) {
    if (e instanceof VisionError && e.modelMissing) {
      return groqVisionOnce(dataUrl, apiKey, GROQ_VISION_FALLBACK, fetchFn)
    }
    throw e
  }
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
      '사진에서 읽을 수 있는 베트남어 글자를 찾지 못했습니다. 글자가 크게 보이도록 다시 찍어 보세요.',
      false,
    )
  }
  return out
}

/**
 * Translates one photo with whichever saved key can do it: Groq (Llama 4
 * vision) when a Groq key exists, then Gemini when Groq fails or is absent.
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
      '사진 번역에는 Groq 또는 Gemini 키가 필요합니다. 아래 “설정 · 번역 엔진과 API 키”에서 무료 키를 넣어 주세요.',
      true,
    )
  }
  let groqError: unknown = null
  if (groqKey) {
    try {
      return ensureText(await groqVision(dataUrl, groqKey, fetchFn))
    } catch (e) {
      groqError = e
      if (!geminiKey) throw e
    }
  }
  try {
    return ensureText(await geminiVision(dataUrl, geminiKey, fetchFn))
  } catch (e) {
    // Both routes failed: the Gemini message is the actionable one when it is a
    // key or region problem, otherwise say Groq failed too.
    if (e instanceof VisionError && e.fatal) throw e
    if (groqError instanceof VisionError && groqError.fatal) throw groqError
    throw e instanceof VisionError ? e : new VisionError('사진 번역에 실패했습니다.', false)
  }
}
