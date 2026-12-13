// Deepgram Live streaming: the microphone audio goes up a WebSocket as it is
// recorded (16 kHz PCM s16le) and the Vietnamese transcript comes back about
// 0.3–0.5 s later, while the other person is still speaking.
//
// Deepgram only does speech recognition here. The Korean translation is the same
// Groq chat call the other engines use (the user's Groq key, already saved), and
// when there is no Groq key the keyless public translators take over — so a
// Deepgram key alone is enough to run the app.
//
// The app's rule still holds at this layer: a transcript that is empty, noisy,
// very low confidence, or not Vietnamese at all is never translated and never
// reaches the lens (see usableTranscript()).
//
// Auth in a WebView cannot send headers, so the key travels in the
// Sec-WebSocket-Protocol header: new WebSocket(url, ['token', apiKey]).

import type { GeminiResult } from './gemini'
import { GROQ_FAST_CHAT_MODEL, translateFree, translateText } from './groq'
import { classify, langOf, usableTranscript } from './classify'
import { deepgramLanguage, deepgramModelFor, isAuto } from './languages'
import type { Mode, Settings } from './settings'
import type { StreamHandlers, TranslationStream } from './stream'
import { SAMPLE_RATE, type ListenScene } from './vad'

// `usableTranscript` and `langOf` now live in classify.ts, where the utterance
// engines use them too; they are re-exported here because this module is where
// the live-stream tests have always found them.
export { usableTranscript, langOf, classify }

export const DEEPGRAM_WS_URL = 'wss://api.deepgram.com/v1/listen'
export const DEEPGRAM_PROJECTS_URL = 'https://api.deepgram.com/v1/projects'
/**
 * Nova-3 knows Vietnamese on both streaming and batch (Deepgram's language
 * expansion, Nov 2025), and its streaming models are the more accurate ones, so
 * nova-3 is the model this app asks for first.
 */
export const DEEPGRAM_MODEL = 'nova-3'
/** Nova-2 also lists `vi`; used when a key or project refuses nova-3. */
export const DEEPGRAM_FALLBACK_MODEL = 'nova-2'
/** How long Deepgram waits for a pause before it ends the sentence. */
export const DEEPGRAM_ENDPOINTING_MS = 350
/** A transcript below this confidence is noise, not speech worth translating. */
export const MIN_CONFIDENCE = 0.45
/**
 * Broadcast/distant listening: a TV across the room comes back at 0.2–0.4 even
 * when the line is clearly Vietnamese, so the floor drops to keep it.
 */
export const BROADCAST_MIN_CONFIDENCE = 0.2

/** Confidence floor for a listening scene. */
export function minConfidenceFor(scene: ListenScene = 'conversation'): number {
  return scene === 'broadcast' ? BROADCAST_MIN_CONFIDENCE : MIN_CONFIDENCE
}
/** At most one in-progress translation request in flight, at least this far apart. */
export const INTERIM_MIN_GAP_MS = 700
/** Idle sockets are kept alive instead of being closed by the server. */
export const KEEPALIVE_MS = 5000
/** How much audio (about 1.5 s) is held while the socket is still connecting. */
export const PRE_OPEN_BUFFER_BYTES = SAMPLE_RATE * 2 * 1.5
/** Backoff before a dropped socket is opened again. */
export const RECONNECT_MS = 800
/** How long a paused socket is given to deliver its last finals. */
export const PAUSE_CLOSE_MS = 1500
/** Connections that never opened before this many tries are a key problem. */
export const MAX_FAILED_CONNECTS = 3
const KEY_CHECK_TIMEOUT_MS = 6000

/** The part of the browser WebSocket this engine uses (a fake one in tests). */
export interface DeepgramSocket {
  readyState: number
  send(data: string | ArrayBufferLike | ArrayBufferView): void
  close(code?: number, reason?: string): void
  onopen: ((ev?: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: ((ev?: unknown) => void) | null
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null
}

export type SocketFactory = (url: string, protocols: string[]) => DeepgramSocket

export const OPEN = 1

/** The real browser/WebView socket. */
export const browserSocket: SocketFactory = (url, protocols) =>
  new WebSocket(url, protocols) as unknown as DeepgramSocket

export class DeepgramError extends Error {
  constructor(
    message: string,
    readonly fatal = true,
  ) {
    super(message)
  }
}

// ── Connection parameters ───────────────────────────────────────────────────

export interface ListenParams {
  model?: string
  language?: string
  /** Repeats `language_hint` (only read when language=multi). */
  languageHint?: string[]
  sampleRate?: number
  endpointing?: number
  tag?: string
}

/**
 * The live endpoint with the settings this app needs: raw 16 kHz mono PCM in,
 * interim results and punctuation out, and a 350 ms pause to end a sentence.
 */
export function buildListenUrl(p: ListenParams = {}): string {
  const q: [string, string][] = [
    ['model', p.model ?? DEEPGRAM_MODEL],
    ['language', p.language ?? 'vi'],
    ['encoding', 'linear16'],
    ['sample_rate', String(p.sampleRate ?? SAMPLE_RATE)],
    ['channels', '1'],
    ['interim_results', 'true'],
    ['punctuate', 'true'],
    ['smart_format', 'true'],
    ['endpointing', String(p.endpointing ?? DEEPGRAM_ENDPOINTING_MS)],
  ]
  for (const hint of p.languageHint ?? []) q.push(['language_hint', hint])
  if (p.tag) q.push(['tag', p.tag])
  return `${DEEPGRAM_WS_URL}?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`
}

/** The key travels as a subprotocol because a WebView cannot set headers. */
export function authProtocols(apiKey: string): string[] {
  return ['token', apiKey]
}

export interface ListenConfig {
  model: string
  language: string
  languageHint: string[]
}

/**
 * A chosen language asks for its own monolingual model, which is the most
 * accurate (and keeps Vietnamese exactly as 1.3.3 ran it: `language=vi` on
 * nova-3). Two cases need nova-3's multilingual model instead:
 *
 * - `auto`: the wearer did not say what they will hear, so `language=multi`
 *   lets Deepgram detect it and the transcript's script names it afterwards.
 * - the wearer's Korean also has to be recognised — "my Korean too" mode, or the
 *   switch that prints their Korean / reads it aloud — so both languages are
 *   hinted and the script tells the two apart. Nova-2's `multi` is Spanish +
 *   English only, so there it stays on the target language.
 */
export function listenConfig(
  mode: Mode = 'vnOnly',
  model = DEEPGRAM_MODEL,
  hearKorean = false,
  targetLang = 'vi',
): ListenConfig {
  const target = deepgramLanguage(targetLang)
  const multilingual = isAuto(targetLang) || mode === 'both' || hearKorean
  if (multilingual && model === DEEPGRAM_MODEL) {
    const hints = isAuto(targetLang) ? (hearKorean || mode === 'both' ? ['ko'] : []) : [target, 'ko']
    return { model, language: 'multi', languageHint: hints }
  }
  if (multilingual && model !== DEEPGRAM_MODEL) {
    // nova-2 cannot do this combination: ask for the language on its own.
    return { model, language: isAuto(targetLang) ? 'en' : target, languageHint: [] }
  }
  return { model: deepgramModelFor(targetLang, model), language: target, languageHint: [] }
}

// ── Messages ────────────────────────────────────────────────────────────────

export interface DeepgramResults {
  kind: 'results'
  text: string
  confidence: number
  /** This segment will not change any more. */
  isFinal: boolean
  /** The speaker stopped (endpointing fired): the sentence is over. */
  speechFinal: boolean
}

export type DeepgramEvent =
  | DeepgramResults
  | { kind: 'metadata' }
  | { kind: 'error'; message: string }
  | { kind: 'other' }

function asText(data: unknown): string | null {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) {
    try {
      return new TextDecoder().decode(new Uint8Array(data))
    } catch {
      return null
    }
  }
  return null
}

/** Reads one WebSocket message. Anything unreadable answers null. */
export function parseDeepgramMessage(raw: unknown): DeepgramEvent | null {
  const text = asText(raw)
  if (text === null) return null
  let obj: unknown
  try {
    obj = JSON.parse(text)
  } catch {
    return null
  }
  const o = obj as {
    type?: unknown
    is_final?: unknown
    speech_final?: unknown
    message?: unknown
    channel?: { alternatives?: { transcript?: unknown; confidence?: unknown }[] }
  }
  if (!o || typeof o !== 'object') return null
  if (o.type === 'Results') {
    const alt = o.channel?.alternatives?.[0]
    return {
      kind: 'results',
      text: typeof alt?.transcript === 'string' ? alt.transcript : '',
      confidence: typeof alt?.confidence === 'number' ? alt.confidence : 1,
      isFinal: o.is_final === true,
      speechFinal: o.speech_final === true,
    }
  }
  if (o.type === 'Metadata') return { kind: 'metadata' }
  if (o.type === 'Error') {
    return { kind: 'error', message: typeof o.message === 'string' ? o.message : '알 수 없는 오류' }
  }
  return { kind: 'other' }
}

// ── Translation of a transcript line ────────────────────────────────────────

export type TextTranslator = (text: string, kind: 'final' | 'interim') => Promise<string>

/**
 * Deepgram's key only covers recognition. This is the translation half: the
 * Groq key the user already saved (about 250 ms), or — with no Groq key — the
 * keyless public translators, so the engine works with a Deepgram key alone.
 *
 * 1.3.14: the Groq call used to be the whole answer. When it failed — a 429 on
 * the free tier, a model this project cannot use, a key the account lost, a
 * dropped connection — its error went straight up to commitFinal(), which has
 * nothing but the original line to show, so the phone piled up `…` on every
 * sentence and not one Korean line ever appeared. Now any Groq failure falls
 * through to the keyless translators, and the error only stands (for a finished
 * sentence) when those are empty too: a slightly plainer line beats no line.
 */
export function makeTextTranslator(s: Settings, fetchFn: typeof fetch = fetch): TextTranslator {
  const key = s.groqKey.trim()
  const target = s.targetLang
  /** The keyless route, never throwing: '' when it has nothing to say. */
  const free = (text: string, lang: string) =>
    translateFree(text, lang, fetchFn, target).catch(() => '')
  return async (text, kind) => {
    const lang = langOf(text, target)
    if (!key) return free(text, lang)
    // An interim line is replaced by the sentence's final translation, so it
    // keeps the fast model while the final sentence gets the best one.
    const model = kind === 'interim' ? GROQ_FAST_CHAT_MODEL : s.groqChatModel
    let groq = ''
    try {
      groq = await translateText(text, lang, key, model, kind === 'interim', fetchFn, false, target)
    } catch (e) {
      // 429, a model the key cannot use, a 401, a dead connection: the free
      // translators answer instead of the sentence failing.
      const out = await free(text, lang)
      if (out) return out
      // A snapshot is dropped by the stream anyway, so its failure stays quiet.
      if (kind === 'interim') return ''
      throw e
    }
    if (groq) return groq
    // Groq answered with nothing. A finished sentence's translateText already
    // ends its own chain with these free translators, so this second ask is a
    // last chance for a route that just came back; a snapshot is dropped.
    if (kind === 'interim') return ''
    return free(text, lang)
  }
}

// ── Key check ───────────────────────────────────────────────────────────────

/**
 * "Deepgram 키 확인": reads the account's project list. Deepgram answers REST
 * calls without CORS headers, so from the app's own page a good key still
 * cannot be read — that is not a key problem, so the check falls back to the
 * WebSocket, which is exactly the endpoint the app will use.
 */
export async function checkDeepgramKey(
  apiKey: string,
  fetchFn: typeof fetch = fetch,
  makeSocket: SocketFactory = browserSocket,
  timeoutMs = KEY_CHECK_TIMEOUT_MS,
): Promise<string> {
  const key = apiKey.trim()
  if (!key) throw new DeepgramError('Deepgram API 키를 입력하세요.')
  let res: Response
  try {
    res = await fetchFn(DEEPGRAM_PROJECTS_URL, { headers: { Authorization: `Token ${key}` } })
  } catch {
    return probeSocket(key, makeSocket, timeoutMs)
  }
  if (res.status === 401 || res.status === 403) {
    throw new DeepgramError('Deepgram API 키가 올바르지 않습니다. 설정에서 키를 확인하세요.')
  }
  const json = (await res.json().catch(() => ({}))) as { projects?: unknown; err_msg?: unknown }
  if (!res.ok) {
    const msg = typeof json?.err_msg === 'string' ? json.err_msg : res.statusText
    throw new DeepgramError(`Deepgram 오류 ${res.status}: ${msg || '알 수 없는 오류'}`, res.status === 400)
  }
  const n = Array.isArray(json?.projects) ? json.projects.length : 0
  return n ? `키가 정상입니다 · 프로젝트 ${n}개` : '키가 정상입니다'
}

/** Opens the real listen endpoint just long enough to prove the key. */
function probeSocket(key: string, makeSocket: SocketFactory, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const cfg = listenConfig('vnOnly', DEEPGRAM_MODEL)
    let settled = false
    let sock: DeepgramSocket
    const finish = (err?: DeepgramError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // No stray connection is left behind, and no audio is sent.
      try {
        sock?.close(1000)
      } catch {
        /* already closed */
      }
      if (err) reject(err)
      else resolve('키가 정상입니다 · 실시간 연결 확인')
    }
    const timer = setTimeout(
      () => finish(new DeepgramError('Deepgram 확인 시간이 초과됐습니다. 인터넷 연결을 확인하세요.', false)),
      timeoutMs,
    )
    try {
      sock = makeSocket(buildListenUrl(cfg), authProtocols(key))
    } catch {
      finish(new DeepgramError('이 기기에서 실시간 연결(WebSocket)을 열 수 없습니다.'))
      return
    }
    sock.onopen = () => finish()
    sock.onerror = () => {
      /* the close that follows carries the answer */
    }
    sock.onclose = () =>
      finish(new DeepgramError('Deepgram API 키가 올바르지 않습니다 (401/403). 설정에서 키를 확인하세요.'))
  })
}

// ── The live stream ─────────────────────────────────────────────────────────

export interface DeepgramStreamOptions {
  apiKey: string
  mode?: Mode
  /** The language the other person speaks (a catalog code, or `auto`). */
  targetLang?: string
  /** The wearer's own Korean must be recognised too (lens shows their Korean). */
  hearKorean?: boolean
  /** Conversation or broadcast: how low a transcript may score and still count. */
  scene?: ListenScene
  model?: string
  translate: TextTranslator
  livePreview?: boolean
  /** Minimum gap between two in-progress translation requests. */
  minGapMs?: number
  keepAliveMs?: number
  socketFactory?: SocketFactory
  now?: () => number
  retryMs?: number
}

function messageOf(e: unknown): string {
  const err = e as { message?: unknown }
  return typeof err?.message === 'string' && err.message ? err.message : String(e)
}

function isRateLimit(message: string): boolean {
  return /한도|429|rate.?limit|too many|quota/i.test(message)
}

/** " (1011)" for a close code worth showing; the ambiguous ones stay quiet. */
function closeNote(ev?: { code?: number }): string {
  const code = ev?.code
  return typeof code === 'number' && code !== 1000 && code !== 1005 && code !== 1006 ? ` (${code})` : ''
}

/**
 * Mic audio in, translated lines out. The returned object has the same shape as
 * the utterance-based stream, so pausing, the mic checks and the lens renderer
 * in main.ts work unchanged whichever engine is selected.
 */
export function startDeepgramStream(opts: DeepgramStreamOptions, h: StreamHandlers): TranslationStream {
  const factory = opts.socketFactory ?? browserSocket
  const now = opts.now ?? (() => Date.now())
  const minGap = opts.minGapMs ?? INTERIM_MIN_GAP_MS
  const keepAliveMs = opts.keepAliveMs ?? KEEPALIVE_MS

  let closed = false
  let paused = false
  let fatal = false
  let livePreview = opts.livePreview !== false
  const minConf = minConfidenceFor(opts.scene ?? 'conversation')
  let model = opts.model?.trim() || DEEPGRAM_MODEL
  let triedFallbackModel = false
  const target = opts.targetLang?.trim() || 'vi'

  let socket: DeepgramSocket | null = null
  let failedConnects = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let pauseTimer: ReturnType<typeof setTimeout> | null = null
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null
  let lastSentAt = 0
  let buffered: Uint8Array[] = []
  let bufferedBytes = 0

  /** Utterance key of the sentence being spoken, so its lens line is replaced. */
  let key = ''
  let seq = 0
  const committed = new Set<string>()

  let chain: Promise<void> = Promise.resolve()
  let inFlight = 0
  const busy = () => h.onBusy?.(inFlight)

  let interimInFlight = false
  let lastInterimAt = 0
  let lastInterimText = ''
  let cooldownUntil = 0

  function config(): ListenConfig {
    return listenConfig(opts.mode ?? 'vnOnly', model, opts.hearKorean === true, target)
  }

  function sendControl(type: 'KeepAlive' | 'CloseStream' | 'Finalize'): void {
    if (!socket || socket.readyState !== OPEN) return
    try {
      socket.send(JSON.stringify({ type }))
    } catch {
      /* the close handler takes over */
    }
  }

  // ── socket ────────────────────────────────────────────────────────────────
  function connect(): void {
    if (closed || paused || fatal || socket) return
    const cfg = config()
    let sock: DeepgramSocket
    try {
      sock = factory(
        buildListenUrl({ model: cfg.model, language: cfg.language, languageHint: cfg.languageHint }),
        authProtocols(opts.apiKey),
      )
    } catch {
      fatal = true
      h.onStatus('error', '이 기기에서 실시간 연결(WebSocket)을 열 수 없습니다. 설정에서 Groq 엔진으로 바꿔 보세요.')
      return
    }
    socket = sock
    let opened = false

    sock.onopen = () => {
      if (socket !== sock) return
      opened = true
      failedConnects = 0
      flushBuffer()
      startKeepAlive()
      h.onStatus('live')
    }
    sock.onmessage = (ev) => {
      if (socket === sock) onData(ev?.data)
    }
    sock.onerror = () => {
      /* onclose follows and carries the decision */
    }
    sock.onclose = (ev) => {
      if (socket !== sock) return
      socket = null
      stopKeepAlive()
      // A provisional line must not keep its "…" once the socket is gone.
      commitOpenKey()
      if (closed || fatal || paused) return
      if (!opened) {
        failedConnects++
        // A key or project that refuses nova-3 for Vietnamese still streams on
        // nova-2 with the same key, so the next try asks for that.
        if (!triedFallbackModel && model === DEEPGRAM_MODEL) {
          triedFallbackModel = true
          model = DEEPGRAM_FALLBACK_MODEL
        }
        if (failedConnects >= MAX_FAILED_CONNECTS) {
          fatal = true
          h.onStatus(
            'error',
            `Deepgram에 연결하지 못했습니다${closeNote(ev)}. 키(401/403)와 인터넷 연결을 확인하세요.`,
          )
          return
        }
        h.onStatus(
          'error',
          `Deepgram 연결이 거부되었습니다${closeNote(ev)}. 키(401/403)를 확인하세요 — 잠시 뒤 다시 시도합니다.`,
        )
      }
      scheduleReconnect()
    }
  }

  function scheduleReconnect(): void {
    if (closed || fatal || paused || retryTimer) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      connect()
    }, opts.retryMs ?? RECONNECT_MS)
  }

  function stopKeepAlive(): void {
    if (keepAliveTimer) clearInterval(keepAliveTimer)
    keepAliveTimer = null
  }

  function clearPauseTimer(): void {
    if (pauseTimer) clearTimeout(pauseTimer)
    pauseTimer = null
  }

  /** Keeps an idle socket open; Deepgram closes silent ones after a few seconds. */
  function startKeepAlive(): void {
    stopKeepAlive()
    keepAliveTimer = setInterval(() => {
      if (closed || paused) return
      if (!socket || socket.readyState !== OPEN) return
      if (now() - lastSentAt < keepAliveMs) return
      sendControl('KeepAlive')
    }, Math.min(1000, keepAliveMs))
  }

  // ── audio out ─────────────────────────────────────────────────────────────
  function buffer(bytes: Uint8Array): void {
    buffered.push(bytes)
    bufferedBytes += bytes.length
    while (bufferedBytes > PRE_OPEN_BUFFER_BYTES && buffered.length > 1) {
      bufferedBytes -= buffered.shift()!.length
    }
  }

  function flushBuffer(): void {
    if (!socket || socket.readyState !== OPEN) return
    for (const chunk of buffered) {
      try {
        socket.send(chunk)
      } catch {
        break
      }
    }
    buffered = []
    bufferedBytes = 0
    lastSentAt = now()
  }

  // ── messages in ───────────────────────────────────────────────────────────
  function onData(data: unknown): void {
    const ev = parseDeepgramMessage(data)
    if (!ev) return
    if (ev.kind === 'metadata') {
      h.onStatus('live')
      return
    }
    if (ev.kind === 'error') {
      h.onStatus('error', `Deepgram: ${ev.message}`)
      return
    }
    if (ev.kind !== 'results') return
    onResult(ev)
  }

  function onResult(ev: DeepgramResults): void {
    const text = ev.text.trim()
    if (!key && text) {
      key = `d${++seq}`
      lastInterimText = ''
    }
    const k = key
    if (ev.isFinal) {
      if (ev.speechFinal) key = ''
      if (!k) return
      commitFinal(k, text, ev.confidence)
      return
    }
    if (!text || !k) return
    if (!usableTranscript(text, ev.confidence, minConf, target)) return
    interim(k, text)
  }

  /** Commits a finished segment in speaking order, after its translation. */
  function commitFinal(k: string, text: string, confidence: number): void {
    if (closed || fatal) return
    const usable = !!text && usableTranscript(text, confidence, minConf, target)
    const language = usable ? langOf(text, target) : 'other'
    if (committed.size > 200) committed.clear()
    committed.add(k)
    inFlight++
    busy()
    const job = usable
      ? opts.translate(text, 'final').then(
          (translation) => ({ ok: true as const, translation }),
          (e: unknown) => ({ ok: false as const, e }),
        )
      : Promise.resolve({ ok: true as const, translation: '' })

    chain = chain.then(async () => {
      const out = await job
      inFlight--
      busy()
      if (closed) return
      if (!out.ok) {
        const msg = messageOf(out.e)
        if (isRateLimit(msg)) cooldownUntil = now() + 15000
        h.onStatus('error', msg)
        // The original line is still worth keeping on the phone.
        h.onFinal({ language: langOf(text, target), original: text, translation: '' }, k)
        return
      }
      const result: GeminiResult = { language, original: text, translation: out.translation }
      h.onFinal(result, k)
      h.onStatus('live')
    })
  }

  /** One in-progress translation at a time, only when the text grew. */
  function interim(k: string, text: string): void {
    if (closed || fatal || paused || !livePreview || !opts.apiKey.trim()) return
    if (interimInFlight || committed.has(k)) return
    const t = now()
    if (t < cooldownUntil) return
    if (t - lastInterimAt < minGap) return
    if (text.length <= lastInterimText.length) return
    interimInFlight = true
    lastInterimAt = t
    lastInterimText = text
    opts.translate(text, 'interim').then(
      (translation) => {
        interimInFlight = false
        if (closed || paused || !translation) return
        // The sentence may have ended while this request was out.
        if (committed.has(k) || key !== k) return
        h.onInterim?.({ language: langOf(text, target), original: text, translation }, k)
      },
      (e: unknown) => {
        interimInFlight = false
        // Snapshots are optional: their failure must never stop the stream.
        if (isRateLimit(messageOf(e))) cooldownUntil = now() + 15000
      },
    )
  }

  /** Stops the "…" on a sentence whose end we will never hear. */
  function commitOpenKey(): void {
    if (!key) return
    const k = key
    key = ''
    committed.add(k)
    if (closed) return
    h.onFinal({ language: 'other', original: '', translation: '' }, k)
  }

  // ── public interface ──────────────────────────────────────────────────────
  if (!opts.apiKey.trim()) {
    fatal = true
    h.onStatus('error', 'Deepgram API 키를 입력하세요 (설정 · 실시간 Deepgram).')
  } else {
    h.onStatus('live')
    connect()
  }

  return {
    sendPcm(chunk: Uint8Array) {
      if (closed || paused || fatal) return
      if (!chunk || !chunk.length) return
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as unknown as ArrayLike<number>)
      lastSentAt = now()
      if (socket && socket.readyState === OPEN) {
        try {
          socket.send(bytes)
        } catch {
          /* a closing socket: the buffered audio and the reconnect cover it */
        }
        return
      }
      buffer(bytes)
      connect()
    },
    setPaused(p: boolean) {
      if (closed) return
      paused = p
      if (p) {
        buffered = []
        bufferedBytes = 0
        stopKeepAlive()
        // Deepgram answers the remaining finals of this sentence and then
        // closes the socket itself; the timer is only there for a server that
        // keeps it open.
        sendControl('CloseStream')
        const sock = socket
        if (sock) {
          pauseTimer = setTimeout(() => {
            pauseTimer = null
            if (socket !== sock) return
            socket = null
            commitOpenKey()
            try {
              sock.close(1000)
            } catch {
              /* already closed */
            }
          }, PAUSE_CLOSE_MS)
        }
        return
      }
      clearPauseTimer()
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      failedConnects = 0
      connect()
    },
    setLivePreview(on: boolean) {
      livePreview = on
    },
    close() {
      if (closed) return
      sendControl('CloseStream')
      closed = true
      stopKeepAlive()
      clearPauseTimer()
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      const sock = socket
      socket = null
      buffered = []
      bufferedBytes = 0
      if (sock) {
        try {
          sock.close(1000)
        } catch {
          /* already closed */
        }
      }
    },
  }
}
