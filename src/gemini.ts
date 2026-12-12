// Google Gemini: one finished utterance (audio) in, language + transcript +
// translation out. Uses the plain generateContent REST call, which allows
// browser requests (CORS) with a free key from aistudio.google.com.
//
// The app's whole point lives in the `language` field: only "vi" utterances are
// allowed onto the glasses lens. Everything else is reported as "other" (or
// "ko" for the wearer) so the caller can keep it off the lens.

import { isAuto, isLanguageCode, koreanTarget, language, languageNameEn } from './languages'
import { SAMPLE_RATE } from './vad'

export const GEMINI_DEFAULT_MODEL = 'gemini-flash-lite-latest'
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models'

/** `ko` for the wearer, a catalog code for the other person, `other` for noise. */
export type DetectedLang = string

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

/**
 * The recognition + translation prompt. The language the other person speaks is
 * the wearer's choice (or `auto`), so only those lines are built per request; the
 * rest is what keeps a tiny lens readable and stops noise from being translated.
 */
export function buildPrompt(targetLang = 'vi'): string {
  const auto = isAuto(targetLang)
  const code = auto ? 'auto' : language(targetLang).code
  const name = auto ? 'the language actually spoken' : `${language(targetLang).nameEn} (${language(targetLang).nameKo})`
  const back = isAuto(targetLang) ? 'English' : languageNameEn(koreanTarget(targetLang))
  const labels = auto
    ? `- the language code of what you heard, from this list: ${DETECTABLE.join(', ')} — or "other".\n- "ko": Korean. Hangul, any dialect.`
    : `- "${code}": ${name}.\n- "ko": Korean. Hangul, any dialect.`
  return `You are a live interpreter running inside smart glasses worn by a Korean traveler abroad.
The audio is ONE short utterance picked up by the glasses microphone.

Step 1 — classify the spoken language:
${labels}
- "other": anything else — music, TV, street noise, silence, a cough, or speech too unclear to understand, and any language that is neither the one above nor Korean.

Step 2 — "original": the exact words in the language you reported, in that language's own script.
- The other language must be written in its own script and spelling, with its diacritics (Vietnamese ế, German ü, Russian я, Japanese かな, Arabic …).
- "ko" in Hangul.
- For "other": give the words only if they are clearly intelligible speech; otherwise an empty string.

Step 3 — "translation":
- ${code === 'auto' ? 'the other language' : code} -> natural, short spoken Korean (해요체). The traveler reads it on a tiny lens, so keep it under about 12 words and never add commentary.
- ko -> natural, short spoken ${back}${isAuto(targetLang) ? '' : ` (${language(koreanTarget(targetLang)).nameKo})`}, the way a native speaker would actually say it.
- other -> always an empty string.

Rules:
- Classify by the language actually spoken, never by expectation. Korean said into the glasses is "ko", not "${code === 'auto' ? 'the other language' : code}".
- Never merge two speakers or two sentences into one answer; you only ever get one utterance.
- Keep names, numbers, prices and times exactly; write numbers as digits.
- If the utterance is partly unclear, still answer with the language you heard and translate your best reading. Only answer "other" when there is nothing understandable at all.
- Output only the JSON object required by the schema. No explanations, no romanization, no notes.`
}

/** Every code the prompt may name when the language is detected automatically. */
const DETECTABLE = ['vi', 'en', 'ja', 'zh', 'th', 'id', 'ms', 'hi', 'de', 'ru', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'tr', 'uk', 'sv', 'no', 'da', 'fi', 'el', 'cs', 'ro', 'hu', 'ar']

/** The Vietnamese build's prompt, kept for callers and tests that expect it. */
export const PROMPT = buildPrompt('vi')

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

export function buildRequest(wavBase64: string, targetLang = 'vi'): Record<string, unknown> {
  return {
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
          { text: buildPrompt(targetLang) },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          // A free string, not an enum: the wearer may listen to any language.
          language: { type: 'STRING' },
          original: { type: 'STRING' },
          translation: { type: 'STRING' },
        },
        required: ['language', 'original', 'translation'],
      },
    },
  }
}

function toLang(value: unknown, targetLang = 'vi'): DetectedLang {
  const code = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (code === 'ko') return 'ko'
  if (code === 'other' || !code) return 'other'
  if (isAuto(targetLang)) return isLanguageCode(code) ? code : 'other'
  const target = language(targetLang).code
  // A model that answers with a name ("German") or a regional tag ("zh-CN")
  // still means the language the wearer selected.
  if (code === target) return target
  if (code.startsWith(target)) return target
  if (code === language(target).nameEn.toLowerCase()) return target
  return 'other'
}

export function parseResponse(json: unknown, targetLang = 'vi'): GeminiResult {
  const text = (json as { candidates?: { content?: { parts?: { text?: string }[] } }[] })?.candidates?.[0]?.content
    ?.parts?.map((p) => p.text ?? '')
    .join('')
  if (!text) return { language: 'other', original: '', translation: '' }
  try {
    const r = JSON.parse(text) as Partial<GeminiResult>
    const language = toLang(r.language, targetLang)
    const original = String(r.original ?? '').trim()
    const translation = String(r.translation ?? '').trim()
    // Guard: a foreign-language answer with no translation is a mislabel.
    if (language !== 'ko' && !translation) return { language: 'other', original, translation: '' }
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
  targetLang = 'vi',
  allowKorean = false,
): Promise<GeminiResult> {
  const body = JSON.stringify(buildRequest(toBase64(toWav(pcm)), targetLang))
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
  const out = parseResponse(json, targetLang)
  // Korean speech the wearer did not ask to translate stays on the phone log.
  if (out.language === 'ko' && !allowKorean) return { language: 'ko', original: out.original, translation: '' }
  return out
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
