// Audio stream -> utterances -> engine -> results, in speaking order, plus
// in-progress snapshots so the lens updates while someone is still talking.
//
// Snapshot rules (Groq/Gemini free tiers are per-minute limited):
//  - at most one snapshot request at a time;
//  - at least minGapMs of wall clock between two snapshot requests;
//  - snapshots that answer after the final translation started are dropped;
//  - a rate-limit answer pauses snapshots for a while instead of retrying.

import { errorInfo } from './engine'
import type { GeminiResult } from './gemini'
import { SAMPLE_RATE, Segmenter, type ListenScene, type Sensitivity } from './vad'

export type StreamStatus = 'live' | 'error' | 'closed'

export interface StreamHandlers {
  /** Provisional translation of speech that is still going on. */
  onInterim?: (r: GeminiResult, key: string) => void
  /** Finished utterance; may replace an interim entry with the same key. */
  onFinal: (r: GeminiResult, key: string) => void
  onStatus: (s: StreamStatus, detail?: string) => void
  /** Number of utterances waiting for an answer. */
  onBusy?: (n: number) => void
  /** Speech started (true right after detection, false when an utterance ends). */
  onSpeech?: (active: boolean) => void
}

export interface TranslationStream {
  sendPcm(chunk: Uint8Array): void
  setPaused(p: boolean): void
  setLivePreview(on: boolean): void
  close(): void
  /**
   * 1.3.9: the engine speaks the translation itself (Gemini 4 Live returns the
   * translated Korean as audio), so the phone must not read the same line again.
   */
  handlesOwnVoice?: boolean
  /** Cuts the engine's own voice at once (⏹ 정지, a double tap). */
  stopAudio?: () => void
}

export interface LiveStreamOptions {
  translate: (pcm: Int16Array, kind: 'final' | 'interim') => Promise<GeminiResult>
  hasKey: boolean
  missingKeyMessage?: string
  sensitivity?: Sensitivity
  /** Conversation or broadcast; broadcast keeps much fainter speech. */
  scene?: ListenScene
  /** New speech needed before another snapshot is taken. */
  partialMs?: number
  /** Minimum wall-clock gap between two snapshot requests. */
  minGapMs?: number
  livePreview?: boolean
}

/** Audio shorter than this is a door slam, not a sentence. */
const MIN_SAMPLES = Math.round(SAMPLE_RATE * 0.25)
/** A snapshot of less than this is too short to translate usefully. */
const MIN_INTERIM_SAMPLES = Math.round(SAMPLE_RATE * 0.9)

export function startLiveStream(opts: LiveStreamOptions, h: StreamHandlers): TranslationStream {
  let closed = false
  let fatal = false
  let paused = false
  let inFlight = 0
  // Results are applied strictly in speaking order.
  let chain: Promise<void> = Promise.resolve()

  let key = ''
  let seq = 0
  let interimInFlight = false
  let lastInterimAt = 0
  let cooldownUntil = 0
  let livePreview = opts.livePreview !== false

  const finalized = new Set<string>()
  const pendingFinal = new Set<string>()

  const busy = () => h.onBusy?.(inFlight)

  function finish(k: string, pcm: Int16Array) {
    if (closed || fatal || paused) return
    if (pcm.length < MIN_SAMPLES) return
    pendingFinal.add(k)
    finalized.add(k)
    inFlight++
    busy()
    const job = opts.translate(pcm, 'final').then(
      (r) => ({ ok: true as const, r }),
      (e: unknown) => ({ ok: false as const, e }),
    )
    chain = chain.then(async () => {
      const out = await job
      inFlight--
      busy()
      pendingFinal.delete(k)
      if (closed) return
      if (out.ok) {
        h.onFinal(out.r, k)
        if (!fatal) h.onStatus('live')
        return
      }
      const info = errorInfo(out.e)
      if (info.fatal) {
        fatal = true
        segmenter.reset()
      }
      if (isRateLimit(info.message)) cooldownUntil = Date.now() + 15000
      h.onStatus('error', info.message)
    })
  }

  function interim(k: string, pcm: Int16Array) {
    if (closed || fatal || paused || !livePreview || !opts.hasKey) return
    if (interimInFlight) return
    if (pcm.length < MIN_INTERIM_SAMPLES) return
    const now = Date.now()
    if (now < cooldownUntil) return
    if (now - lastInterimAt < (opts.minGapMs ?? 1800)) return
    if (finalized.has(k)) return
    interimInFlight = true
    lastInterimAt = now
    opts.translate(pcm, 'interim').then(
      (r) => {
        interimInFlight = false
        if (closed || paused) return
        // The finished sentence already went up, or a new one started.
        if (finalized.has(k) || pendingFinal.has(k) || key !== k) return
        // A Vietnamese utterance without Korean text must not reach the lens.
        if (r.language === 'vi' && !r.translation) return
        h.onInterim?.(r, k)
      },
      (e: unknown) => {
        interimInFlight = false
        const info = errorInfo(e)
        // Snapshots are optional: never let their failure stop the stream.
        if (isRateLimit(info.message)) cooldownUntil = Date.now() + 15000
      },
    )
  }

  const segmenter = new Segmenter(
    (pcm) => {
      const k = key || `u${++seq}`
      key = ''
      h.onSpeech?.(false)
      finish(k, pcm)
    },
    {
      sensitivity: opts.sensitivity,
      scene: opts.scene,
      partialMs: opts.partialMs ?? 1900,
      maxPartials: 8,
      onStart: () => {
        if (!key) key = `u${++seq}`
        h.onSpeech?.(true)
      },
      onPartial: (pcm) => {
        const k = key || `u${++seq}`
        key = k
        interim(k, pcm)
      },
    },
  )

  if (!opts.hasKey) {
    fatal = true
    h.onStatus('error', opts.missingKeyMessage ?? 'API 키가 없습니다. 휴대폰 화면의 설정에서 입력하세요.')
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
    setLivePreview(on) {
      livePreview = on
    },
    close() {
      segmenter.flush()
      closed = true
    },
  }
}

function isRateLimit(message: string): boolean {
  return /한도|429|rate.?limit|too many/i.test(message)
}
