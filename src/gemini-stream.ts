// Audio stream -> utterances -> Gemini -> results, in speaking order.
// (There is no streaming speech API here on purpose: one request per finished
// sentence keeps a free Gemini key's per-minute quota workable.)

import { GeminiError, translateUtterance, type GeminiResult } from './gemini'
import { SAMPLE_RATE, Segmenter } from './vad'

export type StreamStatus = 'live' | 'error' | 'closed'

export interface StreamHandlers {
  onResult: (r: GeminiResult) => void
  onStatus: (s: StreamStatus, detail?: string) => void
  /** Number of utterances waiting for a Gemini answer. */
  onBusy?: (n: number) => void
}

export interface TranslationStream {
  sendPcm(chunk: Uint8Array): void
  setPaused(p: boolean): void
  close(): void
}

export interface GeminiStreamOptions {
  apiKey: string
  model?: string
  translate?: (pcm: Int16Array) => Promise<GeminiResult>
}

/** Audio shorter than this is a door slam, not a sentence. */
const MIN_SAMPLES = Math.round(SAMPLE_RATE * 0.25)

export function startGeminiStream(opts: GeminiStreamOptions, h: StreamHandlers): TranslationStream {
  const translate = opts.translate ?? ((pcm: Int16Array) => translateUtterance(pcm, opts.apiKey, opts.model))
  let closed = false
  let fatal = false
  let paused = false
  let inFlight = 0
  // Results are applied strictly in speaking order.
  let chain: Promise<void> = Promise.resolve()

  const busy = () => h.onBusy?.(inFlight)

  const segmenter = new Segmenter((pcm) => {
    if (closed || fatal || paused) return
    if (pcm.length < MIN_SAMPLES) return
    inFlight++
    busy()
    const job = translate(pcm).then(
      (r) => ({ ok: true as const, r }),
      (e: unknown) => ({ ok: false as const, e }),
    )
    chain = chain.then(async () => {
      const out = await job
      inFlight--
      busy()
      if (closed) return
      if (out.ok) {
        h.onResult(out.r)
        if (!fatal) h.onStatus('live')
        return
      }
      const err = out.e instanceof GeminiError ? out.e : new GeminiError(String(out.e), false)
      if (err.fatal) fatal = true
      h.onStatus('error', err.message)
    })
  })

  if (!opts.apiKey) {
    fatal = true
    h.onStatus('error', 'Gemini API 키가 없습니다. 휴대폰 화면의 설정에서 입력하세요.')
  } else {
    h.onStatus('live')
  }

  return {
    sendPcm(chunk) {
      if (closed || fatal || paused) return
      segmenter.push(chunk)
    },
    setPaused(p) {
      // Send the sentence in progress before the mic closes, so pausing does
      // not swallow what was just said.
      if (p) segmenter.flush()
      paused = p
    },
    close() {
      segmenter.flush()
      closed = true
    },
  }
}
