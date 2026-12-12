// Picks the translation engine the settings ask for and hides which service is
// behind it. Every engine returns the same shape: language + original + Korean
// (or Vietnamese) translation.
//
// Deepgram is the odd one out: it recognises speech continuously over a
// WebSocket (startDeepgramStream in deepgram.ts), so here it only supplies the
// key check and the labels. The other two translate one finished utterance.

import { checkDeepgramKey } from './deepgram'
import {
  checkApiKey as geminiCheckKey,
  translateUtterance as geminiTranslate,
  type GeminiResult,
} from './gemini'
import { checkApiKey as groqCheckKey, translateUtterance as groqTranslate } from './groq'
import type { Settings } from './settings'

export interface TranslateOptions {
  /** This audio is still being spoken (simultaneous mode snapshot). */
  partial?: boolean
  /** Translate Korean speech into Vietnamese (both-languages mode). */
  allowKorean?: boolean
}

export function engineKey(s: Settings): string {
  if (s.engine === 'deepgram') return s.deepgramKey
  return s.engine === 'gemini' ? s.geminiKey : s.groqKey
}

export function hasEngineKey(s: Settings): boolean {
  return engineKey(s).trim().length > 0
}

export function engineLabel(s: Settings): string {
  if (s.engine === 'deepgram') return 'Deepgram'
  return s.engine === 'gemini' ? 'Gemini' : 'Groq'
}

export function missingKeyMessage(s: Settings): string {
  if (s.engine === 'deepgram') return 'Deepgram API 키를 입력하세요 (아래 설정 · console.deepgram.com).'
  return s.engine === 'gemini'
    ? 'Gemini API 키를 입력하세요 (아래 설정).'
    : 'Groq API 키를 입력하세요 (아래 설정 · 무료).'
}

/** What the lens says when the selected engine has no key yet. */
export function missingKeyLens(s: Settings): string {
  if (s.engine === 'deepgram') return '휴대폰에서 Deepgram 키를 입력하세요'
  return s.engine === 'gemini' ? '휴대폰에서 Gemini 키를 입력하세요' : '휴대폰에서 Groq 키를 입력하세요'
}

/** True when the engine works on audio one finished sentence at a time. */
export function isUtteranceEngine(s: Settings): boolean {
  return s.engine !== 'deepgram'
}

export async function translateAudio(
  pcm: Int16Array,
  s: Settings,
  opts: TranslateOptions = {},
  fetchFn: typeof fetch = fetch,
): Promise<GeminiResult> {
  if (s.engine === 'deepgram') {
    // Audio never comes here: the Deepgram engine is a live WebSocket stream.
    throw new Error('Deepgram 실시간 엔진은 스트리밍으로 번역합니다.')
  }
  if (s.engine === 'gemini') {
    // Gemini reads and translates in one request; partial audio is just a
    // shorter utterance for it.
    return geminiTranslate(pcm, s.geminiKey, s.geminiModel, fetchFn, s.targetLang, opts.allowKorean)
  }
  return groqTranslate(
    pcm,
    s.groqKey,
    {
      sttModel: s.groqSttModel,
      chatModel: s.groqChatModel,
      allowKorean: opts.allowKorean,
      partial: opts.partial,
      targetLang: s.targetLang,
    },
    fetchFn,
  )
}

export async function checkEngineKey(s: Settings, fetchFn: typeof fetch = fetch): Promise<string> {
  if (!engineKey(s).trim()) throw new Error('API 키를 입력하세요.')
  if (s.engine === 'deepgram') return checkDeepgramKey(s.deepgramKey, fetchFn)
  if (s.engine === 'gemini') return geminiCheckKey(s.geminiKey, s.geminiModel, fetchFn)
  return groqCheckKey(s.groqKey, fetchFn)
}

/** Reads the fatal flag both engine errors carry; anything else is temporary. */
export function errorInfo(e: unknown): { message: string; fatal: boolean } {
  const err = e as { message?: string; fatal?: boolean }
  return {
    message: typeof err?.message === 'string' && err.message ? err.message : String(e),
    fatal: err?.fatal === true,
  }
}
