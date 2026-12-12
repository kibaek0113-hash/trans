// Picks the translation engine the settings ask for and hides which service is
// behind it. Both engines return the same shape: language + original + Korean
// (or Vietnamese) translation.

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
  return s.engine === 'gemini' ? s.geminiKey : s.groqKey
}

export function hasEngineKey(s: Settings): boolean {
  return engineKey(s).trim().length > 0
}

export function engineLabel(s: Settings): string {
  return s.engine === 'gemini' ? 'Gemini' : 'Groq'
}

export function missingKeyMessage(s: Settings): string {
  return s.engine === 'gemini'
    ? 'Gemini API 키를 입력하세요 (아래 설정).'
    : 'Groq API 키를 입력하세요 (아래 설정 · 무료).'
}

export async function translateAudio(
  pcm: Int16Array,
  s: Settings,
  opts: TranslateOptions = {},
  fetchFn: typeof fetch = fetch,
): Promise<GeminiResult> {
  if (s.engine === 'gemini') {
    // Gemini reads and translates in one request; partial audio is just a
    // shorter utterance for it.
    return geminiTranslate(pcm, s.geminiKey, s.geminiModel, fetchFn)
  }
  return groqTranslate(
    pcm,
    s.groqKey,
    {
      sttModel: s.groqSttModel,
      chatModel: s.groqChatModel,
      allowKorean: opts.allowKorean,
      partial: opts.partial,
    },
    fetchFn,
  )
}

export async function checkEngineKey(s: Settings, fetchFn: typeof fetch = fetch): Promise<string> {
  if (!engineKey(s).trim()) throw new Error('API 키를 입력하세요.')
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
