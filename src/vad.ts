// Cuts a continuous PCM s16le 16 kHz stream into utterances by loudness, and
// emits in-progress snapshots while someone keeps talking (that is what makes
// the lens update before the sentence ends).
// Pure logic (no timers): time is measured in samples, so it is unit tested.

export const SAMPLE_RATE = 16000

/** How easily quiet speech starts an utterance. */
export type Sensitivity = 'high' | 'normal' | 'low'

/**
 * Where the Vietnamese comes from, which decides how quiet speech may be and
 * how much of it is thrown away as noise.
 * - conversation: someone at the table, a few metres away at most.
 * - broadcast: a TV, a stage or a guide at the far end of the room — much
 *   quieter per sample and mixed with the room's own noise.
 */
export type ListenScene = 'conversation' | 'broadcast'

/** Absolute RMS floor for each sensitivity. People speak at 150–800 in a room. */
export const SENSITIVITY_RMS: Record<Sensitivity, number> = {
  high: 120,
  normal: 260,
  low: 600,
}

/** How far above the measured room noise speech must be. */
export const SENSITIVITY_FACTOR: Record<Sensitivity, number> = {
  high: 1.8,
  normal: 2.5,
  low: 3.5,
}

/**
 * Broadcast/distant speech arrives well under the conversational floor (a TV
 * across a hotel room measures 60–120 RMS), so the floor drops below it and the
 * room-noise multiplier barely rises: faint lines are kept, not filtered.
 */
export const BROADCAST_RMS = 55
export const BROADCAST_NOISE_FACTOR = 1.25

/** Loudness floor and noise margin for a scene (sensitivity only tunes conversation). */
export function scenePreset(
  scene: ListenScene = 'conversation',
  sensitivity: Sensitivity = 'high',
): { minRms: number; noiseFactor: number } {
  if (scene === 'broadcast') return { minRms: BROADCAST_RMS, noiseFactor: BROADCAST_NOISE_FACTOR }
  return { minRms: SENSITIVITY_RMS[sensitivity], noiseFactor: SENSITIVITY_FACTOR[sensitivity] }
}

/**
 * Longest utterance sent as one piece. A film soundtrack, a TV in the room or a
 * long monologue never falls silent long enough for the silence cut, so this is
 * what keeps captions arriving every few seconds instead of after 15 s.
 */
export const DEFAULT_MAX_UTTERANCE_MS = 5000

/** How long a pause ends an utterance. Short enough to cut dialogue between lines. */
export const DEFAULT_END_SILENCE_MS = 600

export interface VadOptions {
  /** Silence that ends an utterance. */
  endSilenceMs?: number
  /** Speech needed before an utterance starts. */
  minSpeechMs?: number
  /** Audio kept from before speech started, so first syllables are not cut. */
  preRollMs?: number
  /** Long monologues are cut here and sent in pieces. */
  maxUtteranceMs?: number
  /** Absolute floor for "speech" loudness (RMS of int16 samples). */
  minRms?: number
  /** Multiplier applied to the learned room noise. */
  noiseFactor?: number
  /** Preset for minRms/noiseFactor. Explicit values win over it. */
  sensitivity?: Sensitivity
  /** Conversation or broadcast: picks the quiet-speech floor. */
  scene?: ListenScene
  /** While speech continues, emit a snapshot this often. 0 disables it. */
  partialMs?: number
  /** How many snapshots one utterance may produce (rate-limit guard). */
  maxPartials?: number
  /** Called when an utterance starts (speech was detected). */
  onStart?: () => void
  /** Called with the audio spoken so far, every partialMs of new speech. */
  onPartial?: (pcm: Int16Array) => void
}

const ms = (v: number) => Math.round((v * SAMPLE_RATE) / 1000)

export function pcmToInt16(bytes: Uint8Array): Int16Array {
  const n = Math.floor(bytes.length / 2)
  const out = new Int16Array(n)
  // Plain indexing (not DataView) so a host that hands us a number[] instead of
  // a real Uint8Array still yields samples instead of throwing.
  for (let i = 0; i < n; i++) {
    const v = (bytes[i * 2] | (bytes[i * 2 + 1] << 8)) & 0xffff
    out[i] = v >= 0x8000 ? v - 0x10000 : v
  }
  return out
}

export function rms(samples: Int16Array): number {
  if (!samples.length) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

export class Segmenter {
  private endSilence: number
  private minSpeech: number
  private preRoll: number
  private maxLen: number
  private minRms: number
  private noiseFactor: number
  private partialLen: number
  private maxPartials: number
  private onPartial?: (pcm: Int16Array) => void
  private onStart?: () => void

  private noise = 120
  private speaking = false
  private speechRun = 0
  private silenceRun = 0
  private pre: Int16Array[] = []
  private preLen = 0
  private cur: Int16Array[] = []
  private curLen = 0
  private lastPartialLen = 0
  private partials = 0

  /** Fires with each finished utterance. */
  constructor(
    private onUtterance: (pcm: Int16Array) => void,
    opts: VadOptions = {},
  ) {
    // A pause this long ends the utterance. It used to be 850 ms, which left a
    // film's dialogue running into one long block.
    this.endSilence = ms(opts.endSilenceMs ?? DEFAULT_END_SILENCE_MS)
    this.minSpeech = ms(opts.minSpeechMs ?? 150)
    this.preRoll = ms(opts.preRollMs ?? 300)
    this.maxLen = ms(opts.maxUtteranceMs ?? DEFAULT_MAX_UTTERANCE_MS)
    const preset = scenePreset(opts.scene ?? 'conversation', opts.sensitivity ?? 'high')
    this.minRms = opts.minRms ?? preset.minRms
    this.noiseFactor = opts.noiseFactor ?? preset.noiseFactor
    this.partialLen = ms(opts.partialMs ?? 0)
    this.maxPartials = opts.maxPartials ?? 8
    this.onPartial = opts.onPartial
    this.onStart = opts.onStart
  }

  get isSpeaking(): boolean {
    return this.speaking
  }

  /** Samples of speech accumulated in the utterance in progress. */
  get spokenSamples(): number {
    return this.speaking ? this.curLen : 0
  }

  push(bytes: Uint8Array): void {
    const samples = pcmToInt16(bytes)
    if (!samples.length) return
    const level = rms(samples)
    const loud = level > Math.max(this.minRms, this.noise * this.noiseFactor)

    if (!this.speaking) {
      if (!loud) this.noise = Math.min(1200, this.noise * 0.95 + level * 0.05)
      this.keepPreRoll(samples)
      this.speechRun = loud ? this.speechRun + samples.length : 0
      if (this.speechRun >= this.minSpeech) {
        this.speaking = true
        this.silenceRun = 0
        this.cur = this.pre
        this.curLen = this.preLen
        this.lastPartialLen = this.curLen
        this.partials = 0
        this.pre = []
        this.preLen = 0
        this.onStart?.()
      }
      return
    }

    this.cur.push(samples)
    this.curLen += samples.length
    this.silenceRun = loud ? 0 : this.silenceRun + samples.length
    if (this.partialLen > 0 && this.shouldEmitPartial()) this.emitPartial()
    if (this.silenceRun >= this.endSilence || this.curLen >= this.maxLen) this.finish()
  }

  /** Sends whatever is being spoken now (e.g. when pausing). */
  flush(): void {
    if (this.speaking) this.finish()
  }

  /** Drops the utterance in progress without sending it. */
  reset(): void {
    this.speaking = false
    this.speechRun = 0
    this.pre = []
    this.preLen = 0
    this.cur = []
    this.curLen = 0
    this.lastPartialLen = 0
    this.partials = 0
  }

  private shouldEmitPartial(): boolean {
    if (this.partials >= this.maxPartials) return false
    if (this.curLen < this.partialLen + this.preRoll) return false
    return this.curLen - this.lastPartialLen >= this.partialLen
  }

  private emitPartial() {
    this.lastPartialLen = this.curLen
    this.partials++
    this.onPartial?.(this.snapshot())
  }

  private keepPreRoll(samples: Int16Array) {
    this.pre.push(samples)
    this.preLen += samples.length
    while (this.pre.length > 1 && this.preLen - this.pre[0].length >= this.preRoll) {
      this.preLen -= this.pre.shift()!.length
    }
  }

  private snapshot(): Int16Array {
    const out = new Int16Array(this.curLen)
    let off = 0
    for (const c of this.cur) {
      out.set(c, off)
      off += c.length
    }
    return out
  }

  private finish() {
    const out = this.snapshot()
    this.reset()
    this.onUtterance(out)
  }
}
