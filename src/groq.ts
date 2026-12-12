// Groq (OpenAI-compatible) engine: Whisper speech recognition + Llama
// translation, both on Groq's free tier. Works from anywhere a Gemini key
// cannot be used ("User location is not supported" in Vietnam).
//
// The app's whole point lives in the `language` field: only Vietnamese
// utterances are allowed onto the glasses lens. Whisper's detected language is
// checked twice — against the API answer and against the text itself — and
// broadcast filler / hallucinated noise is dropped before any translation call.

import type { DetectedLang, GeminiResult } from './gemini'
import { toWav } from './gemini'

export const GROQ_BASE = 'https://api.groq.com/openai/v1'
export const GROQ_STT_MODEL = 'whisper-large-v3-turbo'
export const GROQ_CHAT_MODEL = 'llama-3.3-70b-versatile'
/** Fastest model, used for the in-progress snapshots of simultaneous mode. */
export const GROQ_FAST_CHAT_MODEL = 'llama-3.1-8b-instant'

export class GroqError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean,
  ) {
    super(message)
  }
}

export interface Transcription {
  text: string
  /** Language as the API named it (code or name), if it sent one. */
  language?: string
  noSpeechProb?: number
  avgLogprob?: number
}

export const CHAT_SYSTEM = `You are a live interpreter in the phone of a Korean traveler in Vietnam. You receive the transcript of ONE short utterance, spoken either by a Vietnamese person ("vi") or by the traveler ("ko"), plus a progress flag.

Return ONLY a JSON object: {"translation": "..."}

- vi -> natural, short spoken Korean in 해요체 for a tiny glasses lens. At most about 12 words. Never add commentary, never romanize.
- ko -> natural, short spoken Vietnamese with full diacritics, the way a Vietnamese person would actually say it.
- The transcript may be cut off mid-sentence (progress: "partial"). Translate what is there; do not invent the rest.
- Keep names, numbers, prices and times exactly; write numbers as digits.
- If the transcript is empty, noise, music, or not understandable speech, return {"translation": ""}.
- No explanations, no notes, no markdown.`

const NOISE_PATTERNS: RegExp[] = [
  /^thank(s| you)?[.!]*$/i,
  /^thanks? for watching/i,
  /^thank you for watching/i,
  /^you$/i,
  /^(bye+|good ?bye)[.!]*$/i,
  /^subscribe/i,
  /^(mbc|sbs|kbs|ebs|jtbc|ytn|tvn)[.!]*$/i,
  /(자막|번역)\s*(제공|by|:)/i,
  /시청해\s*주셔서\s*감사/i,
  /^구독과\s*좋아요/,
  /^[.\s]*$/,
  /^[♪♫*#\-\s]+$/,
]

const VI_CHARS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i
const KO_CHARS = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/
const CJK_CHARS = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\u0E00-\u0E7F\u0400-\u04FF]/

/** Common Vietnamese syllables, used when Whisper writes without diacritics. */
const VI_WORDS = new Set(
  (
    'khong duoc bao nhieu tien gia cua toi ban anh chi em cam on xin chao ' +
    'nay kia do day nao gi sao mot hai ba bon nam sau bay tam chin muoi ' +
    'di den an uong mua ban nha cua hang cho pho duong o trong ngoai tren duoi ' +
    'rat qua lam the la co voi nhe a da vang phai can muon thich biet hieu ' +
    'hom nay mai ngay gio phut thang nam tuan le trai phai tren duoi'
  ).split(/\s+/),
)

const COUNTING = new Set(['một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín', 'mười'])

export function isNoise(text: string): boolean {
  const t = text.normalize('NFC').trim()
  if (!t) return true
  if (NOISE_PATTERNS.some((re) => re.test(t))) return true
  // Whisper often answers silence with "một hai ba …" counting.
  const words = t.toLowerCase().replace(/[.,!?]/g, '').split(/\s+/).filter(Boolean)
  return words.length >= 2 && words.every((w) => COUNTING.has(w))
}

export function looksVietnamese(text: string): boolean {
  return VI_CHARS.test(text)
}

export function looksKorean(text: string): boolean {
  return KO_CHARS.test(text)
}

/** Drops repeated-token garbage Whisper emits on silence or music. */
export function isRepetitive(text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length < 8) return false
  const unique = new Set(words)
  return unique.size / words.length < 0.35
}

const VI_NAMES = /^(vi|vie|vietnamese|tiếng việt|tieng viet)$/i
const KO_NAMES = /^(ko|kor|korean|한국어|한국)$/i

/**
 * Decides which language was spoken. Only "vi" may reach the glasses lens, so
 * anything uncertain falls to "other" (or "ko" when Hangul is present).
 */
export function classify(text: string, language?: string, noSpeechProb?: number): DetectedLang {
  const t = text.trim()
  if (!t) return 'other'
  if ((noSpeechProb ?? 0) > 0.6) return 'other'
  if (isNoise(t) || isRepetitive(t)) return 'other'
  if (CJK_CHARS.test(t)) return 'other'
  if (looksKorean(t)) return 'ko'
  const lang = (language ?? '').trim()
  if (KO_NAMES.test(lang)) return 'ko'
  if (looksVietnamese(t)) return 'vi'
  if (VI_NAMES.test(lang)) return 'vi'
  // Plain ASCII: accept it as Vietnamese only with Vietnamese evidence.
  if (/^[\x20-\x7E]+$/.test(t)) {
    const words = t.toLowerCase().match(/[a-z]+/g) ?? []
    if (words.some((w) => VI_WORDS.has(w))) return 'vi'
    return 'other'
  }
  return 'other'
}

export function parseTranscription(json: unknown): Transcription {
  const o = (json ?? {}) as {
    text?: unknown
    language?: unknown
    segments?: { no_speech_prob?: unknown; avg_logprob?: unknown }[]
  }
  const text = typeof o.text === 'string' ? o.text.normalize('NFC').trim() : ''
  const language = typeof o.language === 'string' ? o.language : undefined
  let noSpeechProb: number | undefined
  const seg = Array.isArray(o.segments) ? o.segments[0] : undefined
  if (seg && typeof seg.no_speech_prob === 'number') noSpeechProb = seg.no_speech_prob
  const avg = seg && typeof seg.avg_logprob === 'number' ? seg.avg_logprob : undefined
  return { text, language, noSpeechProb, avgLogprob: avg }
}

export function buildTranscriptionForm(wav: Uint8Array, model = GROQ_STT_MODEL): FormData {
  const form = new FormData()
  const blob = new Blob([wav as unknown as BlobPart], { type: 'audio/wav' })
  form.append('file', blob, 'utterance.wav')
  form.append('model', model)
  form.append('response_format', 'verbose_json')
  form.append('temperature', '0')
  return form
}

export function buildChatRequest(original: string, lang: 'vi' | 'ko', model: string, partial = false) {
  return {
    model,
    messages: [
      { role: 'system', content: CHAT_SYSTEM },
      { role: 'user', content: `language: ${lang}\nprogress: ${partial ? 'partial' : 'final'}\ntranscript: ${original}` },
    ],
    temperature: 0,
    max_tokens: 200,
    response_format: { type: 'json_object' },
  }
}

export function parseChat(json: unknown): string {
  const content =
    (json as { choices?: { message?: { content?: string } }[] })?.choices?.[0]?.message?.content ?? ''
  if (!content.trim()) return ''
  try {
    const o = JSON.parse(content) as { translation?: unknown }
    if (typeof o.translation === 'string') return o.translation.trim()
  } catch {
    /* fall through: some models answer with the bare sentence */
  }
  return content.replace(/^["'`\s]+|["'`\s]+$/g, '').trim()
}

export function describeGroqError(status: number, message: string): GroqError {
  if (status === 401 || status === 403 || /invalid api key|unauthorized/i.test(message)) {
    return new GroqError('Groq API 키가 올바르지 않습니다. 설정에서 키를 확인하세요.', true)
  }
  if (status === 429) {
    return new GroqError('Groq 무료 사용량 한도에 걸렸습니다. 잠시 뒤 자동으로 다시 됩니다.', false)
  }
  if (status === 413) return new GroqError('녹음이 너무 깁니다. 짧게 나눠 말해 주세요.', false)
  if (status === 400 && /model/i.test(message)) {
    return new GroqError(`모델 이름을 확인하세요. (${message})`, true)
  }
  if (status === 404) return new GroqError(`Groq 모델을 찾을 수 없습니다. (${message})`, true)
  return new GroqError(`Groq 오류 ${status}: ${message || '알 수 없는 오류'}`, false)
}

async function readError(res: Response): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
  return json?.error?.message ?? res.statusText
}

export interface GroqOptions {
  sttModel?: string
  chatModel?: string
  /** Translate Korean speech into Vietnamese too (both-languages mode). */
  allowKorean?: boolean
  /** This audio is still being spoken; ask for a shorter, provisional answer. */
  partial?: boolean
}

export async function transcribeAudio(
  pcm: Int16Array,
  apiKey: string,
  model = GROQ_STT_MODEL,
  fetchFn: typeof fetch = fetch,
): Promise<Transcription> {
  let res: Response
  try {
    res = await fetchFn(`${GROQ_BASE}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: buildTranscriptionForm(toWav(pcm), model),
    })
  } catch {
    throw new GroqError('인터넷 연결을 확인하세요.', false)
  }
  if (!res.ok) throw describeGroqError(res.status, await readError(res))
  return parseTranscription(await res.json().catch(() => ({})))
}

export async function translateText(
  text: string,
  lang: 'vi' | 'ko',
  apiKey: string,
  model = GROQ_CHAT_MODEL,
  partial = false,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  let res: Response
  try {
    res = await fetchFn(`${GROQ_BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildChatRequest(text, lang, model, partial)),
    })
  } catch {
    throw new GroqError('인터넷 연결을 확인하세요.', false)
  }
  if (!res.ok) throw describeGroqError(res.status, await readError(res))
  return parseChat(await res.json().catch(() => ({})))
}

/**
 * One utterance in, language + transcript + translation out.
 * Recognises, classifies, and only then translates — a non-Vietnamese
 * utterance never reaches the lens and costs no second request.
 */
export async function translateUtterance(
  pcm: Int16Array,
  apiKey: string,
  opts: GroqOptions = {},
  fetchFn: typeof fetch = fetch,
): Promise<GeminiResult> {
  const stt = await transcribeAudio(pcm, apiKey, opts.sttModel ?? GROQ_STT_MODEL, fetchFn)
  const language = classify(stt.text, stt.language, stt.noSpeechProb)
  const original = stt.text.trim()
  if (language === 'other') {
    // Keep recognisable non-Vietnamese speech on the phone log only.
    return { language: 'other', original: original.slice(0, 120), translation: '' }
  }
  if (language === 'ko' && !opts.allowKorean) return { language: 'ko', original, translation: '' }
  // Snapshots use the fastest model; the finished sentence gets the accurate one.
  const chatModel = opts.partial ? GROQ_FAST_CHAT_MODEL : (opts.chatModel ?? GROQ_CHAT_MODEL)
  const translation = await translateText(original, language, apiKey, chatModel, opts.partial ?? false, fetchFn)
  if (language === 'vi' && !translation) return { language: 'other', original, translation: '' }
  return { language, original, translation }
}

/** Cheap key check: lists models instead of sending audio. */
export async function checkApiKey(apiKey: string, fetchFn: typeof fetch = fetch): Promise<string> {
  if (!apiKey.trim()) throw new GroqError('API 키를 입력하세요.', true)
  let res: Response
  try {
    res = await fetchFn(`${GROQ_BASE}/models`, { headers: { Authorization: `Bearer ${apiKey}` } })
  } catch {
    throw new GroqError('인터넷 연결을 확인하세요.', false)
  }
  if (!res.ok) throw describeGroqError(res.status, await readError(res))
  const json = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] }
  const ids = Array.isArray(json.data) ? json.data.map((m) => m.id ?? '') : []
  const whisper = ids.includes(GROQ_STT_MODEL)
  const chat = ids.includes(GROQ_CHAT_MODEL)
  if (!whisper && !chat && ids.length) return 'Groq 키는 정상입니다 (모델 목록 확인 필요)'
  return `Groq 키가 정상입니다 · ${whisper ? '음성인식' : ''}${whisper && chat ? ' + ' : ''}${chat ? '번역' : ''}`.trim()
}
