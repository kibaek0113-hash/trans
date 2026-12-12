// Google Gemini: one finished utterance (audio) in, language + transcript +
// translation out. Uses the plain generateContent REST call, which allows
// browser requests (CORS) with a free key from aistudio.google.com.
//
// The app's whole point lives in the `language` field: only "vi" utterances are
// allowed onto the glasses lens. Everything else is reported as "other" (or
// "ko" for the wearer) so the caller can keep it off the lens.

import { SAMPLE_RATE } from './vad'

export const GEMINI_DEFAULT_MODEL = 'gemini-flash-lite-latest'
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'

export type DetectedLang = 'vi' | 'ko' | 'other'

export interface GeminiResult {
  language: DetectedLang
  original: string
  translation: string
}

export class GeminiError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean,
  ) {
    super(message)
  }
}

export const PROMPT = `You are a live interpreter running inside smart glasses worn by a Korean traveler in Vietnam.
The audio is ONE short utterance picked up by the glasses microphone.

Step 1 — classify the spoken language:
- "vi": Vietnamese. Vietnamese words, Latin script with tone marks (xin chào, bao nhiêu tiền).
- "ko": Korean. Hangul, any dialect.
- "other": anything else — English, Chinese, Japanese, Thai, music, TV, street noise, silence, a cough, or speech too unclear to understand.

Step 2 — "original": the exact words in the language you reported, in that language's own script.
- "vi" must be written in Vietnamese with its diacritics, "ko" in Hangul.
- For "other": give the words only if they are clearly intelligible speech; otherwise an empty string.

Step 3 — "translation":
- vi -> natural, short spoken Korean (해요체). The traveler reads it on a tiny lens, so keep it under about 12 words and never add commentary.
- ko -> natural, short spoken Vietnamese (with diacritics), the way a Vietnamese person would actually say it.
- other -> always an empty string.

Rules:
- Classify by the language actually spoken, never by expectation. Korean said into the glasses is "ko", not "vi".
- Never merge two speakers or two sentences into one answer; you only ever get one utterance.
- Keep names, numbers, prices and times exactly; write numbers as digits.
- If the utterance is Vietnamese but partly unclear, still answer "vi" and translate your best reading. Only use "none-like" empty answers (language "other") when there is no understandable Vietnamese at all.
- Output only the JSON object required by the schema. No explanations, no romanization, no notes.`

/** Wraps PCM s16le mono 16 kHz in a WAV header. */
export function toWav(pcm: Int16Array): Uint8Array {
  const dataLen = pcm.length * 2
  const buf = new ArrayBuffer(44 + dataLen)
  const v = new DataView(buf)
  const str = (off: number, s: string) => [...s].forEach((c, i) => v.setUint8(off + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + dataLen, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, SAMPLE_RATE, true)
  v.setUint32(28, SAMPLE_RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, dataLen, true)
  new Int16Array(buf, 44).set(pcm)
  return new Uint8Array(buf)
}

export function toBase64(bytes: Uint8Array): string {
  let bin = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(bin)
}

export function buildRequest(wavBase64: string): Record<string, unknown> {
  return {
    contents: [
      {
        role: 'user',
        parts: [{ inlineData: { mimeType: 'audio/wav', data: wavBase64 } }, { text: PROMPT }],
      },
    ],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          language: { type: 'STRING', enum: ['vi', 'ko', 'other'] },
          original: { type: 'STRING' },
          translation: { type: 'STRING' },
        },
        required: ['language', 'original', 'translation'],
      },
    },
  }
}

function toLang(value: unknown): DetectedLang {
  return value === 'vi' || value === 'ko' ? value : 'other'
}

export function parseResponse(json: unknown): GeminiResult {
  const text = (json as { candidates?: { content?: { parts?: { text?: string }[] } }[] })?.candidates?.[0]?.content
    ?.parts?.map((p) => p.text ?? '')
    .join('')
  if (!text) return { language: 'other', original: '', translation: '' }
  try {
    const r = JSON.parse(text) as Partial<GeminiResult>
    const language = toLang(r.language)
    const original = String(r.original ?? '').trim()
    const translation = String(r.translation ?? '').trim()
    // Guard: a "vi" answer with no Vietnamese text can only be a mislabel.
    if (language === 'vi' && !translation) return { language: 'other', original, translation: '' }
    return { language, original, translation }
  } catch {
    return { language: 'other', original: '', translation: '' }
  }
}

export function describeGeminiError(status: number, message: string): GeminiError {
  // Vietnam is outside Gemini's supported regions; this is not a key problem,
  // so point the wearer at the engine that does work there.
  if (/User location is not supported|location is not supported/i.test(message)) {
    return new GeminiError(
      'Gemini가 이 지역(베트남)에서는 막혀 있습니다. 설정에서 엔진을 Groq으로 바꾸고 무료 Groq 키를 넣으세요.',
      true,
    )
  }
  if (/API key not valid|API_KEY_INVALID|API key expired/i.test(message) || status === 401 || status === 403) {
    return new GeminiError('Gemini API 키가 올바르지 않습니다. 설정에서 키를 확인하세요.', true)
  }
  if (status === 429) {
    return new GeminiError('무료 사용량 한도에 걸렸습니다. 잠시 뒤 자동으로 다시 됩니다.', false)
  }
  if (status === 400 && /API key/i.test(message)) {
    return new GeminiError('Gemini API 키를 확인하세요.', true)
  }
  if (status === 404) {
    return new GeminiError(`모델을 찾을 수 없습니다. 설정의 모델 이름을 확인하세요. (${message})`, true)
  }
  return new GeminiError(`Gemini 오류 ${status}: ${message || '알 수 없는 오류'}`, false)
}

export async function translateUtterance(
  pcm: Int16Array,
  apiKey: string,
  model = GEMINI_DEFAULT_MODEL,
  fetchFn: typeof fetch = fetch,
): Promise<GeminiResult> {
  const body = JSON.stringify(buildRequest(toBase64(toWav(pcm))))
  let res: Response
  try {
    res = await fetchFn(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body,
    })
  } catch {
    throw new GeminiError('인터넷 연결을 확인하세요.', false)
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = (json as { error?: { message?: string } })?.error?.message ?? res.statusText
    throw describeGeminiError(res.status, msg)
  }
  return parseResponse(json)
}

/** Cheap key check: reads the model description instead of sending audio. */
export async function checkApiKey(
  apiKey: string,
  model = GEMINI_DEFAULT_MODEL,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (!apiKey.trim()) throw new GeminiError('API 키를 입력하세요.', true)
  let res: Response
  try {
    res = await fetchFn(`${ENDPOINT}/${encodeURIComponent(model)}`, {
      headers: { 'x-goog-api-key': apiKey },
    })
  } catch {
    throw new GeminiError('인터넷 연결을 확인하세요.', false)
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = (json as { error?: { message?: string } })?.error?.message ?? res.statusText
    throw describeGeminiError(res.status, msg)
  }
  const name = (json as { displayName?: string }).displayName ?? model
  return `키가 정상입니다 · ${name}`
}
