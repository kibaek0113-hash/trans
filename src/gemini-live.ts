// Gemini 4 Live 통역 (gemini-4-live-translate): the microphone goes up a
// WebSocket as 16 kHz PCM, and the model answers with translated Korean speech
// (24 kHz PCM) plus transcripts of both sides, while the other person is still
// talking — the same real-time engine family the Samsung · Gentle Monster
// glasses use.
//
// Why this engine exists: Deepgram recognises speech and the app then has to
// translate a finished sentence; Groq/Gemini wait for the whole utterance. The
// Live translate model does both in one stream, so the lens starts filling
// about a second after the first words.
//
// What the official docs say (checked 2026-12-13, see README 1.3.9/1.3.10):
// - every server frame arrives as a **binary** UTF-8 frame: binaryType must be
//   'arraybuffer' (1.3.11 — a Blob was being dropped, so setupComplete was
//   never seen and the key check timed out on a working key).
// - WebSocket: wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=API_KEY
// - setup: { setup: { model: "models/gemini-4-live-translate",
//     systemInstruction, inputAudioTranscription: {}, outputAudioTranscription: {},
//     generationConfig: { responseModalities: ["AUDIO"],
//       translationConfig: { targetLanguageCode: "ko", echoTargetLanguage: false } } } }
// - audio in: realtimeInput.audio = { mimeType: "audio/pcm;rate=16000", data: base64 }
// - translated audio out: serverContent.modelTurn.parts[].inlineData (audio/pcm;rate=24000)
// - subtitles out: serverContent.outputTranscription.text (Korean) and
//   serverContent.inputTranscription.text (what the other person said)
// - session: 60 minutes, GoAway ~50 s before the end, 120 s of client silence
//   closes the socket with 1008.
// - close 1007 = the Live API's mapping of `400 INVALID_ARGUMENT` /
//   `400 FAILED_PRECONDITION`: the setup itself was refused (an unsupported or
//   misspelled field, a bad BCP-47 code, a model that cannot take
//   `translationConfig`). The close reason names the offender, so 1.3.12 shows
//   it verbatim instead of only saying "설정을 거부했습니다".
//
// The app's rule is kept here: only speech in the language the wearer chose
// (or Korean, which is theirs) may reach the lens. The translate model will
// happily translate an English TV in the background, so the input transcript is
// classified first and a turn whose source is another language stays off the
// lens and off the earpiece.

import { isNoise, langOf, looksKorean } from './classify'
import type { GeminiResult } from './gemini'
import type { Mode } from './settings'
import type { StreamHandlers, TranslationStream } from './stream'

export const GEMINI_LIVE_MODEL = 'gemini-4-live-translate'
export const GEMINI_LIVE_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
/** The translated voice comes back at this rate (docs: 24 kHz mono PCM). */
export const GEMINI_LIVE_OUTPUT_RATE = 24000
/** The model's own input rate; the app's mic is already 16 kHz. */
export const GEMINI_LIVE_INPUT_RATE = 16000
/** setupComplete must arrive within this long, or the socket is a dead end. */
export const GEMINI_LIVE_SETUP_TIMEOUT_MS = 12000
/** Sockets that never finished setup before this many tries are a key/model problem. */
export const GEMINI_LIVE_MAX_FAILED_CONNECTS = 3
/** Wait before a dropped socket is opened again. */
export const GEMINI_LIVE_RECONNECT_MS = 900
/** Audio held while the socket is still connecting (about 1.5 s). */
export const GEMINI_LIVE_PRE_OPEN_BYTES = GEMINI_LIVE_INPUT_RATE * 2 * 1.5
/** The translated voice may run at most this far ahead of the speaker. */
export const GEMINI_LIVE_MAX_AHEAD_SEC = 8
/** Silence after the wearer's Korean before it is committed on the phone. */
export const MINE_FLUSH_MS = 900
/**
 * If a turn's end is never announced (a lost turnComplete, a stalled socket),
 * the line still goes up after this much silence rather than growing forever.
 */
export const OUTPUT_IDLE_FLUSH_MS = 6000
/** A single lens line longer than this is finished off instead of growing. */
export const OUTPUT_MAX_CHARS = 400

/** The language the translation is delivered in: Korean, for the lens. */
export const LIVE_TRANSLATE_TARGET = 'ko'

/**
 * Guides the interpreter without changing what the API does. Only rules about
 * the translation itself are allowed here (the docs reject instructions that
 * conflict with `targetLanguageCode` or ask for other tasks).
 */
export const LIVE_SYSTEM_INSTRUCTION =
  'You are a live interpreter for a Korean traveller wearing smart glasses. ' +
  'Translate every spoken utterance into short, natural spoken Korean (해요체). ' +
  'Keep names, numbers, prices, times and addresses exactly, and write numbers as digits. ' +
  'Do not summarise, explain, answer, or add any commentary, and do not repeat the original words.'

/** The part of the browser WebSocket this engine uses (a fake one in tests). */
export interface LiveSocket {
  readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  binaryType?: string
  onopen: ((ev?: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: ((ev?: unknown) => void) | null
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null
}

export type LiveSocketFactory = (url: string) => LiveSocket

export const LIVE_OPEN = 1

/**
 * The real browser/WebView socket.
 *
 * Google's Live API answers in UTF-8 **binary** frames. Without
 * `binaryType = 'arraybuffer'` a browser hands every frame to `onmessage` as a
 * `Blob`, which `textOf` cannot read — that is how `{"setupComplete": {}}`
 * vanished and the key check timed out on a working key (1.3.11).
 */
export const browserLiveSocket: LiveSocketFactory = (url) => {
  const ws = new WebSocket(url)
  try {
    ws.binaryType = 'arraybuffer'
  } catch {
    /* a host without the property still sends text frames */
  }
  return ws as unknown as LiveSocket
}

export class GeminiLiveError extends Error {
  constructor(
    message: string,
    readonly fatal = true,
  ) {
    super(message)
  }
}

// ── Connection ─────────────────────────────────────────────────────────────

/** The key travels in the query string: a WebView cannot set WS headers. */
export function buildLiveUrl(apiKey: string): string {
  return `${GEMINI_LIVE_WS_URL}?key=${encodeURIComponent(apiKey.trim())}`
}

/** `models/gemini-4-live-translate`, from whatever the setting holds. */
export function liveModelName(model?: string): string {
  const m = (model ?? '').trim().replace(/^models\//, '')
  return `models/${m || GEMINI_LIVE_MODEL}`
}

export interface LiveSetupOptions {
  model?: string
  /**
   * The language the other person speaks (catalog code or `auto`). Kept for
   * callers, but no longer sent: the docs' setup has no input language field
   * (see `buildLiveSetup`).
   */
  targetLang?: string
  /** The language the translation is spoken in; Korean for this app. */
  translateTo?: string
  systemInstruction?: string
}

/**
 * The first message of a session, exactly as the official live-translate setup
 * has it: `inputAudioTranscription` is an empty object (the model detects the
 * spoken language itself, and a `languageCodes` hint inside it is not part of
 * the spec — 1.3.10 stopped sending one for a chosen language too), while
 * `translationConfig` stays inside `generationConfig`.
 */
export function buildLiveSetup(o: LiveSetupOptions = {}): Record<string, unknown> {
  return {
    setup: {
      model: liveModelName(o.model),
      systemInstruction: { parts: [{ text: (o.systemInstruction ?? LIVE_SYSTEM_INSTRUCTION).trim() }] },
      // Empty objects are what turns the transcripts on.
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      generationConfig: {
        responseModalities: ['AUDIO'],
        translationConfig: {
          targetLanguageCode: o.translateTo ?? LIVE_TRANSLATE_TARGET,
          // Korean spoken by the wearer is not read back to them.
          echoTargetLanguage: false,
        },
      },
    },
  }
}

// ── Messages ───────────────────────────────────────────────────────────────

export interface LiveTranscription {
  text: string
  languageCode?: string
}

export interface LiveServerEvent {
  kind: 'setup' | 'server' | 'goAway' | 'error' | 'other'
  /** What the other person said, finalized. */
  inputFinal?: LiveTranscription
  /** What the other person is saying, still changing. */
  inputInterim?: LiveTranscription
  /** The translated Korean, as it is generated. */
  output?: LiveTranscription
  /** 24 kHz mono PCM, little-endian, already decoded. */
  audio?: Uint8Array
  turnComplete?: boolean
  generationComplete?: boolean
  interrupted?: boolean
  timeLeftMs?: number
  message?: string
  code?: number
}

/** Whether a frame arrived as a Blob (reading one is async). */
function isBlobData(data: unknown): boolean {
  return typeof Blob !== 'undefined' && data instanceof Blob
}

/**
 * Turns whatever `onmessage` handed over into something `parseLiveMessage` can
 * read. `binaryType = 'arraybuffer'` normally makes that an ArrayBuffer, but a
 * host that ignores the setting (or an intermediary that rewraps the frame)
 * still produces a Blob, and reading a Blob is async — so every message path
 * reads this (see `isBlobData`) before parsing. (1.3.11)
 */
export async function liveFrameData(data: unknown): Promise<unknown> {
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    try {
      return await data.arrayBuffer()
    } catch {
      try {
        return await data.text()
      } catch {
        return null
      }
    }
  }
  return data
}

function textOf(data: unknown): string | null {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) {
    try {
      return new TextDecoder().decode(new Uint8Array(data))
    } catch {
      return null
    }
  }
  if (ArrayBuffer.isView(data)) {
    try {
      return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    } catch {
      return null
    }
  }
  return null
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  const g = globalThis as { btoa?: (s: string) => string }
  if (typeof g.btoa === 'function') return g.btoa(bin)
  // Node (tests) has no btoa on very old runtimes; Buffer does the same job.
  const buf = (globalThis as { Buffer?: { from(s: string, enc: string): { toString(enc: string): string } } })
    .Buffer
  return buf ? buf.from(bin, 'binary').toString('base64') : ''
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = (b64 ?? '').trim()
  if (!clean) return new Uint8Array(0)
  try {
    const g = globalThis as { atob?: (s: string) => string }
    if (typeof g.atob === 'function') {
      const bin = g.atob(clean)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
      return out
    }
    const buf = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer
    return buf ? new Uint8Array(buf.from(clean, 'base64')) : new Uint8Array(0)
  } catch {
    return new Uint8Array(0)
  }
}

/** Little-endian bytes → samples. Odd trailing bytes are dropped. */
export function bytesToInt16(bytes: Uint8Array): Int16Array {
  const n = Math.floor(bytes.length / 2)
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    const v = (bytes[2 * i] ?? 0) | ((bytes[2 * i + 1] ?? 0) << 8)
    out[i] = v > 0x7fff ? v - 0x10000 : v
  }
  return out
}

/**
 * Joins transcription pieces. The server sometimes sends a growing transcript
 * (each piece starts with the previous one) and sometimes only the new words;
 * both end up as one line here, and a piece that adds nothing is ignored.
 */
export function mergeTranscript(previous: string, chunk: string): string {
  const raw = chunk ?? ''
  const prev = (previous ?? '').replace(/\s+/g, ' ')
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  if (!trimmed) return prev
  const p = prev.trim()
  if (!p) return trimmed
  if (trimmed.startsWith(p)) return trimmed
  if (p.startsWith(trimmed)) return p
  const glued =
    /\s$/.test(prev) ||
    /^\s/.test(raw) ||
    /^[.,!?;:'")\]}」』、。]/.test(trimmed) ||
    /^[-—]/.test(trimmed)
  return p + (glued ? '' : ' ') + trimmed
}

function durationMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value * 1000
  if (typeof value !== 'string') return 0
  const m = /([\d.]+)\s*s/.exec(value)
  return m ? Math.round(Number(m[1]) * 1000) : 0
}

function transcriptOf(v: unknown): LiveTranscription | undefined {
  const o = v as { text?: unknown; languageCode?: unknown } | null
  if (!o || typeof o.text !== 'string' || !o.text) return undefined
  return {
    text: o.text,
    languageCode: typeof o.languageCode === 'string' ? o.languageCode : undefined,
  }
}

/** Reads one WebSocket message. Anything unreadable answers null. */
export function parseLiveMessage(raw: unknown): LiveServerEvent | null {
  const text = textOf(raw)
  if (text === null || !text.trim()) return null
  let obj: unknown
  try {
    obj = JSON.parse(text)
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object') return null
  const o = obj as Record<string, unknown>
  const err = o.error as { message?: unknown; code?: unknown } | undefined
  if (err && typeof err === 'object') {
    return {
      kind: 'error',
      message: typeof err.message === 'string' && err.message ? err.message : '알 수 없는 오류',
      code: typeof err.code === 'number' ? err.code : undefined,
    }
  }
  if (o.setupComplete) return { kind: 'setup' }
  const away = o.goAway as { timeLeft?: unknown } | undefined
  if (away && typeof away === 'object') return { kind: 'goAway', timeLeftMs: durationMs(away.timeLeft) }
  const sc = o.serverContent as Record<string, unknown> | undefined
  if (!sc || typeof sc !== 'object') return { kind: 'other' }

  const ev: LiveServerEvent = { kind: 'server' }
  ev.inputFinal = transcriptOf(sc.inputTranscription)
  ev.inputInterim = transcriptOf(sc.interimInputTranscription)
  const out = transcriptOf(sc.outputTranscription)
  ev.output = out

  const turn = sc.modelTurn as { parts?: unknown } | undefined
  const parts = Array.isArray(turn?.parts) ? (turn?.parts as unknown[]) : []
  let audioLen = 0
  let textPart = ''
  const blobs: Uint8Array[] = []
  for (const part of parts) {
    const p = part as { text?: unknown; inlineData?: { data?: unknown; mimeType?: unknown } }
    if (typeof p?.text === 'string' && p.text) textPart = mergeTranscript(textPart, p.text)
    const inline = p?.inlineData
    if (inline && typeof inline.data === 'string') {
      const mime = typeof inline.mimeType === 'string' ? inline.mimeType : ''
      // Audio only: a text part is the same content in another shape.
      if (!mime || mime.startsWith('audio/')) {
        const bytes = base64ToBytes(inline.data)
        if (bytes.length) {
          blobs.push(bytes)
          audioLen += bytes.length
        }
      }
    }
  }
  if (audioLen) {
    const all = new Uint8Array(audioLen)
    let at = 0
    for (const b of blobs) {
      all.set(b, at)
      at += b.length
    }
    ev.audio = all
  }
  if (textPart) ev.output = { text: mergeTranscript(ev.output?.text ?? '', textPart) }
  if (sc.turnComplete === true) ev.turnComplete = true
  if (sc.generationComplete === true) ev.generationComplete = true
  if (sc.interrupted === true) ev.interrupted = true
  if (!ev.inputFinal && !ev.inputInterim && !ev.output && !ev.audio && !ev.turnComplete && !ev.generationComplete && !ev.interrupted) {
    return { kind: 'other' }
  }
  return ev
}

// ── The translated voice ────────────────────────────────────────────────────

/** The tiny part of Web Audio used here, so a test can pass a fake one. */
export interface LiveAudioContextLike {
  currentTime: number
  state?: string
  destination: unknown
  resume?: () => Promise<void> | void
  createBuffer(channels: number, length: number, rate: number): { getChannelData(c: number): Float32Array }
  createBufferSource(): {
    buffer: unknown
    connect(dest: unknown): void
    start(when?: number): void
    stop?(when?: number): void
    onended?: (() => void) | null
  }
}

export interface LiveAudioSink {
  enqueue(pcm: Int16Array): void
  stop(): void
}

/**
 * Plays the model's 24 kHz Korean. Chunks are scheduled one after another at
 * the voice's own speed — the model generates faster than it speaks, so the
 * queue is what keeps the interpretation in real time. Nothing is created
 * until the first chunk arrives (a WebView without Web Audio simply stays
 * silent; the subtitles still work).
 */
export function createAudioSink(
  make?: () => LiveAudioContextLike | null,
  rate = GEMINI_LIVE_OUTPUT_RATE,
): LiveAudioSink | null {
  const factory =
    make ??
    ((): LiveAudioContextLike | null => {
      const Ctor = (globalThis as unknown as { AudioContext?: new () => LiveAudioContextLike }).AudioContext
      return Ctor ? new Ctor() : null
    })
  let ctx: LiveAudioContextLike | null = null
  let nextAt = 0
  const playing = new Set<{ stop?: (when?: number) => void }>()

  function ensure(): LiveAudioContextLike | null {
    if (ctx) return ctx
    try {
      ctx = factory()
    } catch {
      ctx = null
    }
    if (ctx && ctx.state === 'suspended') void ctx.resume?.()
    return ctx
  }

  // Built now, not on the first chunk: a host without Web Audio must be known
  // before the stream starts, so the phone's own voice can read the line
  // instead of the translation being swallowed in silence.
  if (!ensure()) return null

  return {
    enqueue(pcm: Int16Array) {
      if (!pcm.length) return
      const c = ensure()
      if (!c) return
      if (nextAt < c.currentTime) nextAt = c.currentTime + 0.02
      // The speaker is far behind the generated voice: skip instead of drifting
      // further and further from what the wearer is hearing.
      if (nextAt - c.currentTime > GEMINI_LIVE_MAX_AHEAD_SEC) return
      const buffer = c.createBuffer(1, pcm.length, rate)
      const data = buffer.getChannelData(0)
      for (let i = 0; i < pcm.length; i++) data[i] = Math.max(-1, Math.min(1, (pcm[i] ?? 0) / 32768))
      const src = c.createBufferSource()
      src.buffer = buffer
      src.connect(c.destination)
      src.onended = () => playing.delete(src)
      src.start(nextAt)
      playing.add(src)
      nextAt += pcm.length / rate
    },
    stop() {
      for (const src of playing) {
        try {
          src.stop?.()
        } catch {
          /* already ended */
        }
      }
      playing.clear()
      nextAt = 0
    },
  }
}

// ── Key check ───────────────────────────────────────────────────────────────

/**
 * Opens a real translation session just long enough for `setupComplete`: the
 * REST key check proves nothing about a Live model, and this is exactly the
 * endpoint the engine will use.
 */
export function checkGeminiLiveKey(
  apiKey: string,
  makeSocket: LiveSocketFactory = browserLiveSocket,
  timeoutMs = GEMINI_LIVE_SETUP_TIMEOUT_MS,
): Promise<string> {
  const key = (apiKey ?? '').trim()
  if (!key) return Promise.reject(new GeminiLiveError('Gemini API 키를 입력하세요.'))
  return new Promise((resolve, reject) => {
    let socket: LiveSocket | null = null
    let settled = false
    /** The server accepted the WebSocket: whatever stalls now is the setup. */
    let opened = false
    const finish = (err?: GeminiLiveError, ok?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket?.close(1000)
      } catch {
        /* already closed */
      }
      if (err) reject(err)
      else resolve(ok ?? '키가 정상입니다')
    }
    // Two stages, two messages: a socket that never opened is a network/VPN
    // problem (a WebView cannot even reach the host), while a socket that did
    // open and was sent `setup` but never answered is about the key or model.
    const timer = setTimeout(
      () =>
        finish(
          new GeminiLiveError(
            opened
              ? 'Gemini Live 연결은 열렸지만 설정(setupComplete) 응답이 없습니다.'
              : 'Gemini Live 서버 연결(WebSocket) 시간이 초과됐습니다. 네트워크/VPN 상태를 확인하세요.',
            false,
          ),
        ),
      timeoutMs,
    )
    try {
      socket = makeSocket(buildLiveUrl(key))
    } catch {
      finish(new GeminiLiveError('이 기기에서 실시간 연결(WebSocket)을 열 수 없습니다.'))
      return
    }
    // The Live API's frames are binary: ask for ArrayBuffer, not the Blob a
    // browser gives by default, or setupComplete is unreadable. (1.3.11)
    try {
      socket.binaryType = 'arraybuffer'
    } catch {
      /* the Blob safety net in onmessage still reads the frame */
    }
    socket.onopen = () => {
      opened = true
      try {
        socket?.send(JSON.stringify(buildLiveSetup({ targetLang: 'vi' })))
      } catch {
        finish(new GeminiLiveError('Gemini Live 연결에 설정을 보내지 못했습니다.', false))
      }
    }
    socket.onmessage = (ev) => {
      const handle = (msg: LiveServerEvent | null) => {
        if (!msg || settled) return
        if (msg.kind === 'setup') finish(undefined, '키가 정상입니다 · 실시간 통역 연결 확인')
        else if (msg.kind === 'error') finish(new GeminiLiveError(friendlyLiveError(msg.message ?? '', msg.code)))
      }
      const data = ev?.data
      // A Blob frame is read asynchronously; `finish` ignores anything after settling.
      if (isBlobData(data)) void (async () => handle(parseLiveMessage(await liveFrameData(data))))()
      else handle(parseLiveMessage(data))
    }
    socket.onerror = () => {
      /* the close that follows carries the answer */
    }
    socket.onclose = (ev) => {
      // A refused setup (1007) is not a 401/403 key or network problem: its own
      // sentence already names what to check, so the generic advice is left off.
      const advice = ev?.code === 1007 ? '' : ' 키(401/403)·무료 한도·인터넷을 확인하세요.'
      finish(new GeminiLiveError(friendlyCloseReason(ev?.code, ev?.reason) + advice, false))
    }
  })
}

// ── Error text ──────────────────────────────────────────────────────────────

function isQuota(message: string): boolean {
  return /429|quota|resource.?exhausted|한도|rate.?limit|too many/i.test(message)
}

/** Google's close reason as it comes off the wire, made safe for one line. */
function closeReasonText(reason?: string): string {
  return (reason ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Reads Google's close code and reason and says it in Korean. */
export function friendlyCloseReason(code?: number, reason?: string): string {
  const why = closeReasonText(reason)
  if (/api key not valid|invalid api key|API_KEY_INVALID/i.test(why)) {
    return 'Gemini API 키가 올바르지 않습니다 (API key not valid). 설정에서 키를 확인하세요.'
  }
  if (isQuota(why)) {
    return 'Gemini Live 무료 한도에 닿았습니다 (429). 잠시 뒤 다시 시도하거나 Groq·Deepgram 엔진으로 바꿔 보세요.'
  }
  if (code === 1007) {
    // 1007 is the Live API's mapping of `400 INVALID_ARGUMENT` /
    // `400 FAILED_PRECONDITION` (docs: WebSocket close codes): a malformed or
    // unsupported setup field, an invalid BCP-47 code, a model that cannot take
    // `translationConfig`, text input on an audio-only model. Google puts the
    // offending name in the close reason (`Unknown name "translation_config"`,
    // `models/… is not found`), so the reason is the diagnosis and is shown as
    // it came instead of being replaced by a guess. (1.3.12)
    if (why) return `Gemini Live가 설정을 거부했습니다 (1007): ${why}`
    return 'Gemini Live가 설정을 거부했습니다 (1007). 모델 칸(gemini-4-live-translate)과 Gemini 4 Live를 쓸 수 있는 키인지 확인하세요.'
  }
  if (code === 1008) {
    return /inactiv/i.test(why)
      ? '대기 시간이 길어 Gemini Live 연결이 닫혔습니다 (1008). 다시 말하면 이어집니다.'
      : 'Gemini Live 세션이 끝났습니다 (1008). 다시 연결합니다.'
  }
  if (code === 1011) return 'Gemini Live 서버 오류로 연결이 끊겼습니다 (1011). 잠시 뒤 다시 시도합니다.'
  if (code === 1013) {
    return 'Gemini Live가 잠시 연결을 받지 않습니다 (1013). 무료 한도일 수 있으니 Groq·Deepgram 엔진도 써 보세요.'
  }
  const note = typeof code === 'number' && code !== 1000 && code !== 1005 && code !== 1006 ? ` (${code})` : ''
  return `Gemini Live 연결이 끊겼습니다${note}. 잠시 뒤 다시 연결합니다.`
}

/** Error events carry Google's own wording; the quota one gets the advice. */
export function friendlyLiveError(message: string, code?: number): string {
  if (code === 429 || isQuota(message)) {
    return 'Gemini Live 무료 한도에 닿았습니다 (429). 잠시 뒤 다시 시도하거나 Groq·Deepgram 엔진으로 바꿔 보세요.'
  }
  const short = message.length > 160 ? `${message.slice(0, 160)}…` : message
  return `Gemini Live 오류: ${short || '알 수 없는 오류'}`
}

// ── The live stream ─────────────────────────────────────────────────────────

export interface GeminiLiveOptions {
  apiKey: string
  model?: string
  /** The language the other person speaks (a catalog code, or `auto`). */
  targetLang?: string
  mode?: Mode
  /** The wearer's Korean must be recognised too (both mode, lens, voice). */
  hearKorean?: boolean
  /** Play the model's translated Korean (the 음성 읽기 setting). */
  playAudio?: boolean
  livePreview?: boolean
  /** My Korean → the other person's language, for the phone card. */
  translateMine?: (text: string) => Promise<string>
  socketFactory?: LiveSocketFactory
  /** Silence after my Korean before it is committed. */
  mineFlushMs?: number
  retryMs?: number
  /** A prepared voice sink; default is created only when audio first arrives. */
  audio?: LiveAudioSink | null
}

/**
 * Mic audio in, translated Korean out. The returned object has the same shape
 * as the other streams, plus two extras: `handlesOwnVoice` (the model speaks
 * the Korean, so the phone must not read it again) and `stopAudio` (a double
 * tap cuts the voice at once).
 */
export function startGeminiLiveStream(
  opts: GeminiLiveOptions,
  h: StreamHandlers,
): TranslationStream & { stopAudio: () => void } {
  const factory = opts.socketFactory ?? browserLiveSocket
  const target = opts.targetLang?.trim() || 'vi'
  const mineFlushMs = opts.mineFlushMs ?? MINE_FLUSH_MS
  const audio = opts.playAudio === true ? (opts.audio ?? createAudioSink()) : null

  let closed = false
  let paused = false
  let fatal = false
  let livePreview = opts.livePreview !== false
  let socket: LiveSocket | null = null
  let sentSetup = false
  let ready = false
  let failed = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let setupTimer: ReturnType<typeof setTimeout> | null = null
  let mineTimer: ReturnType<typeof setTimeout> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let buffered: Uint8Array[] = []
  let bufferedBytes = 0
  /** Frames waiting to be read, in arrival order (a Blob read is async). */
  const inbox: { data: unknown; sock: LiveSocket }[] = []
  let draining = false

  /** The speech segment in progress: what the other person is saying now. */
  let inputText = ''
  let inputHasFinal = false
  let seq = 0

  interface Turn {
    key: string
    original: string
    language: string
    /** Another language (or the wearer's own): nothing goes on the lens. */
    suppressed: boolean
    acc: string
    /** The original came from a finalized transcript (no correction coming). */
    fromFinal: boolean
  }
  let turn: Turn | null = null

  if (!(opts.apiKey ?? '').trim()) {
    fatal = true
    h.onStatus('error', 'Gemini API 키를 입력하세요 (아래 설정 · Gemini 4 Live도 같은 키를 씁니다).')
    return apiWithAudio()
  }

  function apiWithAudio() {
    return {
      sendPcm,
      setPaused,
      setLivePreview(on: boolean) {
        livePreview = on
      },
      close,
      handlesOwnVoice: audio !== null,
      stopAudio() {
        audio?.stop()
      },
    }
  }

  // ── socket ────────────────────────────────────────────────────────────────
  function connect(): void {
    if (closed || paused || fatal || socket) return
    let sock: LiveSocket
    try {
      sock = factory(buildLiveUrl(opts.apiKey))
    } catch {
      fatal = true
      h.onStatus(
        'error',
        '이 기기에서 Gemini Live 연결(WebSocket)을 열 수 없습니다. 설정에서 Groq 엔진으로 바꿔 보세요.',
      )
      return
    }
    socket = sock
    sentSetup = false
    ready = false
    try {
      sock.binaryType = 'arraybuffer'
    } catch {
      /* a host without the property still sends text frames */
    }

    sock.onopen = () => {
      if (socket !== sock) return
      sendSetup()
    }
    sock.onmessage = (ev) => {
      // A frame that needs no await (the normal ArrayBuffer case) is handled in
      // this same tick; only a Blob read suspends, and the queue keeps order.
      inbox.push({ data: ev?.data, sock })
      if (draining) return
      draining = true
      void drainInbox().catch(() => {
        draining = false
      })
    }
    sock.onerror = () => {
      /* onclose follows and carries the decision */
    }
    sock.onclose = (ev) => {
      if (socket !== sock) return
      socket = null
      clearSetupTimer()
      // The sentence in progress ends with the connection.
      finishTurn()
      flushMine()
      if (closed || fatal || paused) return
      if (!ready) {
        failed++
        if (failed >= GEMINI_LIVE_MAX_FAILED_CONNECTS) {
          fatal = true
          h.onStatus('error', `${friendlyCloseReason(ev?.code, ev?.reason)} 키와 인터넷을 확인한 뒤 다시 시작하세요.`)
          return
        }
        h.onStatus('error', `${friendlyCloseReason(ev?.code, ev?.reason)}`)
      } else {
        h.onStatus('error', `${friendlyCloseReason(ev?.code, ev?.reason)}`)
      }
      scheduleReconnect()
    }
  }

  function sendSetup(): void {
    if (!socket || sentSetup) return
    sentSetup = true
    try {
      socket.send(
        JSON.stringify(
          buildLiveSetup({ model: opts.model, targetLang: target, translateTo: LIVE_TRANSLATE_TARGET }),
        ),
      )
    } catch {
      h.onStatus('error', 'Gemini Live에 설정을 보내지 못했습니다. 잠시 뒤 다시 연결합니다.')
      failed++
      closeSocket(1011)
      if (failed < GEMINI_LIVE_MAX_FAILED_CONNECTS) scheduleReconnect()
      else fatal = true
      return
    }
    clearSetupTimer()
    setupTimer = setTimeout(() => {
      setupTimer = null
      if (ready || closed) return
      // A socket that never answered setup is a failed connection, counted the
      // same way as one that closed before setup (a wrong key, a blocked host).
      failed++
      if (failed >= GEMINI_LIVE_MAX_FAILED_CONNECTS) {
        fatal = true
        h.onStatus(
          'error',
          'Gemini Live 설정 응답이 없습니다. 키와 인터넷을 확인한 뒤 다시 시작하거나 Groq·Deepgram 엔진을 써 보세요.',
        )
        closeSocket(4000)
        return
      }
      h.onStatus('error', 'Gemini Live 설정 응답이 없습니다. 인터넷과 키를 확인하세요 — 잠시 뒤 다시 연결합니다.')
      closeSocket(4000)
      scheduleReconnect()
    }, GEMINI_LIVE_SETUP_TIMEOUT_MS)
    ;(setupTimer as unknown as { unref?: () => void }).unref?.()
  }

  function scheduleReconnect(): void {
    if (closed || fatal || paused || retryTimer) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      connect()
    }, opts.retryMs ?? GEMINI_LIVE_RECONNECT_MS)
    ;(retryTimer as unknown as { unref?: () => void }).unref?.()
  }

  function clearSetupTimer(): void {
    if (setupTimer) clearTimeout(setupTimer)
    setupTimer = null
  }

  function clearMineTimer(): void {
    if (mineTimer) clearTimeout(mineTimer)
    mineTimer = null
  }

  function clearIdleTimer(): void {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }

  /** The end of a turn should arrive on its own; this is the safety net. */
  function armIdleTimer(): void {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      idleTimer = null
      finishTurn()
    }, OUTPUT_IDLE_FLUSH_MS)
    ;(idleTimer as unknown as { unref?: () => void }).unref?.()
  }

  function closeSocket(code = 1000): void {
    const sock = socket
    socket = null
    clearSetupTimer()
    if (!sock) return
    try {
      sock.close(code)
    } catch {
      /* already closed */
    }
  }

  function send(obj: Record<string, unknown>): boolean {
    if (!socket || socket.readyState !== LIVE_OPEN) return false
    try {
      socket.send(JSON.stringify(obj))
      return true
    } catch {
      return false
    }
  }

  // ── audio out ─────────────────────────────────────────────────────────────
  function buffer(bytes: Uint8Array): void {
    buffered.push(bytes)
    bufferedBytes += bytes.length
    while (bufferedBytes > GEMINI_LIVE_PRE_OPEN_BYTES && buffered.length > 1) {
      bufferedBytes -= buffered.shift()!.length
    }
  }

  function flushBuffer(): void {
    if (!ready) return
    const chunks = buffered
    buffered = []
    bufferedBytes = 0
    for (const chunk of chunks) sendAudio(chunk)
  }

  function sendAudio(bytes: Uint8Array): void {
    // 16-bit mono PCM at 16 kHz, exactly what the docs ask for.
    const ok = send({
      realtimeInput: {
        audio: { mimeType: `audio/pcm;rate=${GEMINI_LIVE_INPUT_RATE}`, data: bytesToBase64(bytes) },
      },
    })
    if (!ok) buffer(bytes)
  }

  // ── messages in ───────────────────────────────────────────────────────────
  /** A source line that never got an answer must not grow forever either. */
  function capInput(): void {
    if (inputText.length > OUTPUT_MAX_CHARS) inputText = inputText.slice(-OUTPUT_MAX_CHARS)
  }

  /**
   * One piece of what the other person (or the wearer) is saying. The wearer's
   * Korean is either committed to the phone or dropped here — if it stayed in
   * the buffer it would become the original of the next translated sentence and
   * that sentence would be kept off the lens as "my own".
   */
  function noteInput(piece: string, final: boolean): void {
    inputText = mergeTranscript(inputText, piece)
    capInput()
    if (final) inputHasFinal = true
    if (looksKorean(inputText)) {
      if (opts.hearKorean === true) scheduleMineFlush()
      else {
        inputText = ''
        inputHasFinal = false
      }
      return
    }
    // The turn's original was only an interim guess: replace it with the
    // authoritative transcript of the same segment.
    if (final && turn && !turn.fromFinal) {
      turn.original = inputText
      turn.fromFinal = true
      inputText = ''
      inputHasFinal = false
      clearMineTimer()
    }
  }

  /** Reads queued frames in order; a Blob frame suspends only its own turn. */
  async function drainInbox(): Promise<void> {
    try {
      while (inbox.length) {
        const { data, sock } = inbox.shift()!
        const ev = parseLiveMessage(isBlobData(data) ? await liveFrameData(data) : data)
        // The socket was replaced or closed while the frame was being read.
        if (socket !== sock) continue
        try {
          onData(ev)
        } catch {
          /* one bad frame must not stop the frames after it */
        }
      }
    } finally {
      draining = false
    }
  }

  function onData(ev: LiveServerEvent | null): void {
    if (!ev) return
    if (ev.kind === 'setup') {
      ready = true
      failed = 0
      clearSetupTimer()
      flushBuffer()
      h.onStatus('live')
      return
    }
    if (ev.kind === 'error') {
      h.onStatus('error', friendlyLiveError(ev.message ?? '', ev.code))
      return
    }
    if (ev.kind === 'goAway') {
      // 60-minute cap (or maintenance): a fresh session continues the work.
      // Closing our own socket does not fire the close path that reconnects, so
      // the new session is opened here.
      h.onStatus('error', 'Gemini Live 세션을 새로 엽니다 (60분 한도).')
      closeSocket(1000)
      scheduleReconnect()
      return
    }
    if (ev.kind !== 'server') return

    if (ev.inputInterim?.text) noteInput(ev.inputInterim.text, false)
    if (ev.inputFinal?.text) noteInput(ev.inputFinal.text, true)

    const firstOutput = !!(ev.output?.text || ev.audio)
    if (firstOutput && !turn) beginTurn()
    if (ev.output?.text && turn) {
      turn.acc = mergeTranscript(turn.acc, ev.output.text)
      if (!turn.suppressed && livePreview && turn.acc) showInterim(turn)
      if (turn.acc.length > OUTPUT_MAX_CHARS) finishTurn()
      else armIdleTimer()
    }
    if (ev.audio && turn && !turn.suppressed && audio) audio.enqueue(bytesToInt16(ev.audio))

    if (ev.generationComplete || ev.interrupted || ev.turnComplete) finishTurn()
  }

  /** A model answer is starting: decide whose words it belongs to. */
  function beginTurn(): void {
    clearMineTimer()
    clearIdleTimer()
    const original = inputText.trim()
    inputText = ''
    const fromFinal = inputHasFinal
    inputHasFinal = false
    const language = original ? langOf(original, target) : target
    const key = `g${++seq}`
    // My own Korean (echoTargetLanguage is off, so normally there is no
    // answer for it) and anything that is not the chosen language stay off the
    // lens and off the earpiece.
    const mine = language === 'ko'
    const suppressed = language === 'other' || mine
    turn = { key, original: mine ? '' : original, language, suppressed, acc: '', fromFinal }
    if (mine && opts.hearKorean === true && original) void commitMine(key, original)
  }

  function showInterim(t: Turn): void {
    const r: GeminiResult = { language: t.language, original: t.original, translation: t.acc }
    h.onInterim?.(r, t.key)
  }

  function finishTurn(): void {
    const t = turn
    turn = null
    clearIdleTimer()
    if (!t) return
    const text = t.acc.trim()
    if (t.suppressed || !text) return
    h.onFinal({ language: t.language, original: t.original, translation: text }, t.key)
    h.onStatus('live')
  }

  /** My Korean, with its translation to the other person's language. */
  async function commitMine(key: string, text: string): Promise<void> {
    const clean = text.trim()
    if (!clean || isNoise(clean)) return
    let translation = ''
    if (opts.translateMine) {
      try {
        translation = await opts.translateMine(clean)
      } catch {
        translation = ''
      }
    }
    if (closed || paused) return
    h.onFinal({ language: 'ko', original: clean, translation }, key)
    h.onStatus('live')
  }

  function scheduleMineFlush(): void {
    if (opts.hearKorean !== true) return
    clearMineTimer()
    mineTimer = setTimeout(() => {
      mineTimer = null
      flushMine()
    }, mineFlushMs)
    ;(mineTimer as unknown as { unref?: () => void }).unref?.()
  }

  /** My Korean is committed once it stops changing. */
  function flushMine(): void {
    clearMineTimer()
    const text = inputText.trim()
    inputText = ''
    inputHasFinal = false
    if (!text) return
    if (langOf(text, target) !== 'ko') return
    void commitMine(`g${++seq}`, text)
  }

  // ── public interface ──────────────────────────────────────────────────────
  function sendPcm(chunk: Uint8Array): void {
    if (closed || paused || fatal) return
    if (!chunk || !chunk.length) return
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as unknown as ArrayLike<number>)
    if (ready) sendAudio(bytes)
    else {
      buffer(bytes)
      connect()
    }
  }

  function setPaused(p: boolean): void {
    if (closed) return
    paused = p
    if (p) {
      // Say the end of what was being said, then let the session go: a muted
      // session would be closed by the server after 120 seconds anyway.
      send({ realtimeInput: { audioStreamEnd: true } })
      finishTurn()
      flushMine()
      buffered = []
      bufferedBytes = 0
      audio?.stop()
      closeSocket(1000)
      return
    }
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    failed = 0
    connect()
  }

  function close(): void {
    if (closed) return
    send({ realtimeInput: { audioStreamEnd: true } })
    finishTurn()
    flushMine()
    closed = true
    buffered = []
    bufferedBytes = 0
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    audio?.stop()
    closeSocket(1000)
  }

  h.onStatus('live')
  connect()
  return apiWithAudio()
}
