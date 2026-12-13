import { getTextWidth } from '@evenrealities/pretext'
import './styles.css'
import { makeTextTranslator, startDeepgramStream } from './deepgram'
import { startGeminiLiveStream } from './gemini-live'
import {
  checkEngineKey,
  engineLabel,
  errorInfo,
  hasEngineKey,
  makeMineTranslator,
  missingKeyLens,
  missingKeyMessage,
  translateAudio,
} from './engine'
import { bodyGeometry, connectGlasses } from './glasses'
import type { GeminiResult } from './gemini'
import { koreanTarget, suggestedChatModel } from './groq'
import { isAuto } from './languages'
import { LENS_TEXT_MAX, clampLensText, lensMaxLines, renderLens } from './lens'
import { photoToDataUrl } from './photo'
import {
  RELAY_ARM_SECONDS,
  RELAY_POLL_MS,
  armRelay,
  checkRelay,
  disarmRelay,
  fetchRelayPhoto,
  isValidToken,
  normalizeRelayUrl,
  normalizeWebhookUrl,
  pollRelay,
  sendSpeechWebhook,
  sendStopWebhook,
} from './relay'
import { fetchLiveRates } from './currency'
import { suggestReplies } from './replies'
import { summarizeConversation, transcriptText } from './summary'
import {
  SETTINGS_KEY,
  parseSettings,
  type Mode,
  type MicSource,
  type Settings,
} from './settings'
import type { ListenScene } from './vad'
import { TTS_SAMPLES, isSpeaking, speak, stopSpeaking, testSpeak } from './tts'
import { translatePhoto } from './vision'
import { startLiveStream, type TranslationStream } from './stream'
import { Transcript } from './transcript'
import {
  mountUi,
  refreshRateNote,
  renderConversation,
  setMicLevel,
  setMicLive,
  setMode,
  setPauseButton,
  setPhotoStatus,
  setRelayNote,
  setRelayOptions,
  setRelayWaiting,
  setStatus,
  setSummaryBusy,
  setVoiceReading,
  showGroqChatModel,
  showKeyCheck,
  showPhotoError,
  showPhotoResult,
  showRatesNote,
  showRelayCheck,
  showReplyNote,
  showSummary,
  showSummaryError,
  showTtsTest,
} from './ui'
import { pcmToInt16, rms } from './vad'

const RENDER_DELAY_MS = 120
const DEFAULT_BODY = '상대 말이 들리면\n한국어 자막이 여기에 나옵니다.'

const glasses = await connectGlasses()

function readBrowserStorage(): string {
  try {
    return localStorage.getItem(SETTINGS_KEY) ?? ''
  } catch {
    return ''
  }
}

// The Even app keeps its own storage; window.localStorage is the fallback (and
// what the browser preview uses). The API key lives only here, on this device.
async function loadSettings(): Promise<Settings> {
  const fromBridge = await glasses.getItem(SETTINGS_KEY)
  return parseSettings(fromBridge || readBrowserStorage())
}

function persist(s: Settings) {
  const raw = JSON.stringify(s)
  void glasses.setItem(SETTINGS_KEY, raw)
  try {
    localStorage.setItem(SETTINGS_KEY, raw)
  } catch {
    /* private mode */
  }
}

let settings: Settings = await loadSettings()

const transcript = new Transcript()
let stream: TranslationStream | null = null
let paused = false
let micOn = false
let micVia: 'bridge' | 'browser' = 'bridge'
let micStartedAt = 0
let lensStatus = ''
let lensBody = ''
let pendingCount = 0
/** Lines the body container is currently built for (1.3.8). */
let pageLines = lensMaxLines(settings.lensDensity)

/**
 * The lens body area for the chosen density. 1.3.8: the height is the wearer's
 * choice of a 4-line or a 9-line window, not the whole area under the status
 * bar, because a shorter window keeps the newest 4 lines airy while the recent
 * conversation still sits below it for a temple swipe.
 */
function lensGeo() {
  return bodyGeometry(lensMaxLines(settings.lensDensity))
}

// ── Lens ────────────────────────────────────────────────────────────────────
async function showLensStatus(text: string) {
  if (text === lensStatus) return
  lensStatus = text
  await glasses.setStatus(text)
}

let renderTimer: ReturnType<typeof setTimeout> | null = null
let renderQueued = false

function scheduleRender() {
  renderQueued = true
  if (renderTimer) return
  renderTimer = setTimeout(async () => {
    renderTimer = null
    if (!renderQueued) return
    renderQueued = false
    await renderNow()
  }, RENDER_DELAY_MS)
}

async function renderNow() {
  const list = transcript.view()
  renderConversation(list, settings)
  // The lens draws Korean, plus the original when its script is on the lens
  // font (see lens.ts). 1.3.8: the body carries the recent conversation (up to
  // LENS_TEXT_MAX characters, newest line first) instead of one screenful, so
  // the G2 firmware itself scrolls it on a temple swipe.
  const geo = lensGeo()
  const body =
    renderLens(list, {
      maxWidth: geo.maxWidth,
      maxLines: geo.maxLines,
      maxChars: LENS_TEXT_MAX,
      showMine: settings.showMineOnLens,
      bilingual: settings.bilingualLens,
      order: settings.lensOrder,
      targetLang: settings.targetLang,
      reply: settings.showReplies ? latestReply() : null,
      measure: getTextWidth,
    }) || DEFAULT_BODY
  // A different density means a different body height, and a container's height
  // is fixed when the page is built: rebuild the page once, with this body.
  if (geo.maxLines !== pageLines) {
    pageLines = geo.maxLines
    lensBody = body
    await glasses.createPage(lensStatus, body, pageLines)
  } else if (body !== lensBody) {
    lensBody = body
    await glasses.setBody(body)
  }
  noteLensText(body)
}

/** 💬 The newest suggested reply, for the optional one-line lens hint. */
function latestReply(): { text: string; pron: string } | null {
  const list = transcript.view()
  for (let i = list.length - 1; i >= 0; i--) {
    const u = list[i]
    if (u.lang === 'ko' || u.lang === 'other') continue
    return u.replies?.[0] ?? null
  }
  return null
}

// ── Lens auto-clear (1.3.5, made uniform in 1.3.6) ────────────────────────────
// "시간이 지나도 자막이 계속 떠 있어": the last subtitle used to sit in the
// wearer's field of view forever. After `autoClearSec` of no new text, only the
// lens is blanked — the phone keeps the whole conversation, untouched.
//
// 1.3.6: a photo translation used to get a 30-second grace, so a "10초" setting
// still left a menu on the lens for half a minute. The chosen time is the
// chosen time now: speech, a photo and a summary all clear on it. The one thing
// that still holds the lens is a sentence being spoken (its own finish re-arms
// the clock).
let lensTimer: ReturnType<typeof setTimeout> | null = null
let lensCleared = false

function clearLensTimer(): void {
  if (!lensTimer) return
  clearTimeout(lensTimer)
  lensTimer = null
}

/** Called after every lens draw: the silence clock starts again. */
function noteLensText(body: string): void {
  clearLensTimer()
  const restored = lensCleared && !!body.trim() && body !== DEFAULT_BODY
  lensCleared = false
  if (restored && stream && !paused) showLive()
  const sec = settings.autoClearSec
  if (!(sec > 0)) return
  if (!body.trim() || body === DEFAULT_BODY) return
  lensTimer = setTimeout(() => void autoClearLens(), sec * 1000)
  // A pending timer must not hold a test run (or a closing app) open.
  ;(lensTimer as unknown as { unref?: () => void }).unref?.()
}

/**
 * A temple swipe while the lens is showing something (1.3.8). The firmware has
 * already moved the overflowing body, so nothing is rewritten here — that would
 * put the body back at its first line. All it does is say the wearer is still
 * reading, which restarts the clock that blanks the lens.
 */
function touchLensTimer(): void {
  if (lensCleared) return
  // The relay wait owns the lens until a photo arrives or it is cancelled; its
  // lines are not a subtitle and must not start the blanking clock.
  if (relayTimer) return
  if (!lensBody.trim() || lensBody === DEFAULT_BODY || lensBody.startsWith('📡')) return
  noteLensText(lensBody)
}

async function autoClearLens(): Promise<void> {
  lensTimer = null
  const sec = settings.autoClearSec
  if (!(sec > 0)) return
  const list = transcript.view()
  // Still being spoken: the next finished line will re-arm the clock itself.
  if (list.some((u) => u.live)) {
    noteLensText(lensBody)
    return
  }
  if (!lensBody.trim()) return
  lensBody = ''
  lensCleared = true
  await glasses.setBody('')
  await showLensStatus('○ 대기 · 말하면 다시 나옵니다')
}

// ── Status text ─────────────────────────────────────────────────────────────
function modeTag(): string {
  if (isAuto(settings.targetLang)) return settings.mode === 'both' ? '자동+KO' : '자동→KO'
  const code = settings.targetLang.toUpperCase()
  return settings.mode === 'both' ? `${code}+KO` : `${code}→KO`
}

function micTag(): string {
  if (settings.micSource === 'glasses') return '안경마이크'
  return micVia === 'browser' ? '폰마이크(웹뷰)' : '폰마이크'
}

function showLive() {
  const eng = engineLabel(settings)
  const scene = settings.listenScene === 'broadcast' ? ' · 방송' : ''
  // The lens status bar keeps saying how to read it (listening) instead of
  // sitting on "번역 중…" while continuous audio keeps a request in flight; the
  // pending count belongs on the phone.
  if (pendingCount > 0) {
    setStatus('live', `듣는 중 · 번역 중 ${pendingCount} · ${eng}`)
  } else {
    setStatus('live', `듣는 중 · ${modeTag()}${scene} · ${eng} · ${micTag()}`)
  }
  void showLensStatus(`● 듣는 중  ${modeTag()}`)
}

function onStreamStatus(s: 'live' | 'error' | 'closed', detail?: string) {
  if (s === 'live') {
    if (!paused) showLive()
    return
  }
  if (s === 'error') {
    setStatus('error', detail ?? '오류')
    void showLensStatus('오류 · 휴대폰 화면 확인')
    return
  }
  setStatus('idle', '멈춤')
}

// ── Voice (1.3.6: this screen, or MacroDroid through the phone) ────────
// The Even app's WebView has no speech engine, so 1.3.5's 말하기 switches did
// nothing there. A MacroDroid trigger URL reads the line with the phone's own
// voice — in the earphones, phone in the pocket — and the app only hands the
// text over. Nothing comes back from MacroDroid, so “reading” is estimated from
// the length of the line, and 정지 posts `__STOP__` to the same address.
const WEBHOOK_READ_MAX_MS = 90_000
let webhookSpeaking = false
let webhookTimer: ReturnType<typeof setTimeout> | null = null
/** Bumped by every 정지, so a line still in flight can be cancelled on arrival. */
let voiceEpoch = 0

/** The MacroDroid trigger URL, or '' when the phone should not read for us. */
function voiceHook(): string {
  return normalizeWebhookUrl(settings.ttsWebhookUrl)
}

function clearWebhookTimer(): void {
  if (webhookTimer) clearTimeout(webhookTimer)
  webhookTimer = null
}

function markWebhookSpeaking(text: string): void {
  clearWebhookTimer()
  webhookSpeaking = true
  const ms =
    Math.min(WEBHOOK_READ_MAX_MS, Math.max(4000, text.length * 260)) / settings.ttsRate + 2000
  webhookTimer = setTimeout(() => {
    webhookTimer = null
    webhookSpeaking = false
    setVoiceReading(false)
  }, ms)
  ;(webhookTimer as unknown as { unref?: () => void }).unref?.()
  setVoiceReading(true)
}

async function speakThroughWebhook(hook: string, text: string): Promise<void> {
  const epoch = voiceEpoch
  const result = await sendSpeechWebhook(hook, text)
  if (!result.ok) {
    setStatus('error', result.message ?? 'MacroDroid 웹훅을 부르지 못했습니다.')
    return
  }
  // 정지 was pressed while the request was in flight: the line must not start
  // playing after the wearer already stopped it.
  if (epoch !== voiceEpoch) {
    void sendStopWebhook(hook)
    return
  }
  markWebhookSpeaking(text)
}

/**
 * Reads one finished line, by whichever route this install has: a MacroDroid
 * webhook when one is saved (the Even WebView has no voice of its own), or the
 * phone's Web Speech voices (a browser, or an Even build that has them).
 */
function sayLine(text: string, lang: string, rate: number): boolean {
  const line = text.trim()
  if (!line) return false
  const hook = voiceHook()
  if (hook) {
    void speakThroughWebhook(hook, line)
    return true
  }
  const started = speak(line, lang, rate)
  if (started) {
    // The phone's own voice, read here: ⏹ 정지 stays usable while it plays.
    setVoiceReading(true)
    watchLocalVoice()
  }
  return started
}

/** Watches this WebView's own speech so 정지 goes off when the line ends. */
let localVoiceWatch: ReturnType<typeof setInterval> | null = null

function watchLocalVoice(): void {
  if (localVoiceWatch) return
  localVoiceWatch = setInterval(() => {
    if (isSpeaking()) return
    if (localVoiceWatch) clearInterval(localVoiceWatch)
    localVoiceWatch = null
    setVoiceReading(false)
  }, 400)
  ;(localVoiceWatch as unknown as { unref?: () => void }).unref?.()
}

/**
 * Stops the voice.
 *
 * A line MacroDroid is reading lives in the phone, not here: the only way to cut
 * it is to post `__STOP__` back to the webhook, which is what ⏹ 정지 and the
 * glasses double tap do. With a webhook saved the signal is always sent — an
 * extra stop is harmless, a missing one is a voice that will not shut up.
 */
function stopVoice(keepWebhook = false, force = false): void {
  if (keepWebhook && webhookSpeaking) return
  const wasWebhook = webhookSpeaking
  const wasLocal = isSpeaking()
  stopSpeaking()
  if (localVoiceWatch) {
    clearInterval(localVoiceWatch)
    localVoiceWatch = null
  }
  voiceEpoch += 1
  webhookSpeaking = false
  clearWebhookTimer()
  setVoiceReading(false)
  // 1.3.9: the Gemini 4 Live engine's translated voice lives in this app, so a
  // real 정지 (double tap, ⏹ 정지) has to cut it here as well.
  if (force) stream?.stopAudio?.()
  const hook = voiceHook()
  // `force` is a real 정지: MacroDroid never reports that it finished, so the
  // signal goes out even if this side's estimate already ran out. Otherwise it
  // goes out only when a line was really being read — locking the phone must not
  // post a stop for nothing.
  if (hook && (force || wasWebhook || wasLocal)) void sendStopWebhook(hook)
}

// ── Results ─────────────────────────────────────────────────────────────────
function onResult(r: GeminiResult, key: string) {
  const u = transcript.commit(key, r.language, r.original, r.translation)
  scheduleRender()
  if (!u) return

  // 💬 Ask for two replies to this sentence while the wearer is reading it.
  if (settings.showReplies && !paused && u.lang !== 'ko' && u.lang !== 'other' && u.translation) {
    void loadReplies(u.id)
  }

  // Only finished lines are read aloud (interim previews never are). Each side
  // is read in the language of the person who needs to hear it. 1.3.9: the
  // Gemini 4 Live engine already speaks its Korean translation, so the phone
  // stays quiet for the other person's lines instead of reading them twice.
  if (paused || !u.translation) return
  if (u.lang !== 'ko' && u.lang !== 'other' && settings.ttsKo) {
    if (!stream?.handlesOwnVoice) sayLine(u.translation, 'ko', settings.ttsRate)
  } else if (u.lang === 'ko' && settings.ttsTarget) {
    sayLine(u.translation, spokenTarget(), settings.ttsRate)
  }
}

/** Loads the two suggested replies for one finished sentence. */
let replySeq = 0

async function loadReplies(id: number): Promise<void> {
  if (!settings.groqKey.trim() && !settings.geminiKey.trim()) {
    showReplyNote('추천 답장은 Groq 또는 Gemini 키가 있어야 만들 수 있습니다.', 'error')
    return
  }
  const u = transcript.view().find((e) => e.id === id)
  if (!u) return
  const seq = ++replySeq
  try {
    const list = await suggestReplies({
      original: u.original,
      korean: u.translation,
      targetLang: settings.targetLang,
      groqKey: settings.groqKey,
      groqModel: settings.groqChatModel,
      geminiKey: settings.geminiKey,
      geminiModel: settings.geminiModel,
    })
    // A newer sentence asked after this one: its replies are the useful ones.
    if (seq !== replySeq) return
    if (!list.length) {
      showReplyNote('추천 답장을 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'error')
      return
    }
    showReplyNote('')
    transcript.setReplies(id, list)
    scheduleRender()
  } catch (e) {
    if (seq !== replySeq) return
    showReplyNote(errorInfo(e).message, 'error')
  }
}

// ── Mic ─────────────────────────────────────────────────────────────────────
function micNote(extra?: string): string {
  if (extra) return extra
  if (settings.micSource === 'glasses') {
    return '안경 마이크로 듣습니다. 시끄러우면 위에서 “휴대폰 마이크”를 누르세요.'
  }
  return micVia === 'browser'
    ? '휴대폰(웹뷰) 마이크로 듣습니다. 폰을 상대 쪽으로 향하게 하세요.'
    : '휴대폰 마이크로 듣습니다. 폰을 상대 쪽으로 향하게 하세요.'
}

async function startMic(): Promise<boolean> {
  const r = await glasses.startMic(settings.micSource)
  micOn = r.ok
  micVia = r.via
  micStartedAt = Date.now()
  if (!r.ok) {
    setStatus('error', r.error ?? '마이크를 켜지 못했습니다.')
    void showLensStatus('마이크를 켜지 못했습니다')
    setMicLive(false, r.error)
    return false
  }
  const note = r.via === 'browser' && settings.micSource !== 'browser' && glasses.isReal && settings.micSource === 'phone'
    ? '휴대폰 마이크로 듣습니다 (Even 앱 대신 웹뷰 마이크).'
    : micNote()
  setMicLive(true, note)
  return true
}

async function stopMic() {
  if (!micOn) return
  micOn = false
  setMicLive(false)
  await glasses.stopMic()
}

// ── Stream ──────────────────────────────────────────────────────────────────
async function start() {
  stream?.close()
  stream = null
  paused = false
  pendingCount = 0
  transcript.dropLive()

  if (!hasEngineKey(settings)) {
    setStatus('error', missingKeyMessage(settings))
    setPauseButton('idle')
    await showLensStatus(missingKeyLens(settings))
    // Open the mic anyway: the level bar at the top is how the user checks
    // that the microphone hears anything, key or no key.
    if (!micOn) await startMic()
    return
  }

  const handlers = {
    onInterim: (r: GeminiResult, key: string) => {
      if (!r.translation) return
      transcript.setLive(key, r.language, r.original, r.translation)
      scheduleRender()
    },
    onFinal: onResult,
    onStatus: onStreamStatus,
    onBusy: (n: number) => {
      pendingCount = n
      if (!paused) showLive()
    },
  }

  // My Korean is recognised when it is shown on the lens, in both-languages
  // mode, or when its translation is read aloud for the other person — otherwise
  // the voice switch alone would have nothing to speak.
  const hearKorean = settings.mode === 'both' || settings.showMineOnLens || settings.ttsTarget

  stream =
    settings.engine === 'deepgram'
      ? startDeepgramStream(
          {
            apiKey: settings.deepgramKey,
            model: settings.deepgramModel,
            mode: settings.mode,
            targetLang: settings.targetLang,
            hearKorean,
            scene: settings.listenScene,
            livePreview: settings.livePreview,
            translate: makeTextTranslator(settings),
          },
          handlers,
        )
      : settings.engine === 'gemini-live'
        ? startGeminiLiveStream(
            {
              apiKey: settings.geminiKey,
              model: settings.geminiLiveModel,
              targetLang: settings.targetLang,
              hearKorean,
              // The 음성 읽기 switch is the earphone: the model's own Korean voice
              // plays instead of the phone reading the line again.
              playAudio: settings.ttsKo,
              livePreview: settings.livePreview,
              translateMine: makeMineTranslator(settings),
            },
            handlers,
          )
        : startLiveStream(
            {
              hasKey: true,
              sensitivity: settings.sensitivity,
              scene: settings.listenScene,
              livePreview: settings.livePreview,
              translate: (pcm, kind) =>
                translateAudio(pcm, settings, {
                  partial: kind === 'interim',
                  allowKorean: hearKorean,
                }),
            },
            handlers,
          )
  setPauseButton('running')
  if (!micOn) await startMic()
  if (!paused && !micOn) setPauseButton('paused')
}

async function togglePause() {
  if (!stream) {
    await start()
    return
  }
  paused = !paused
  setPauseButton(paused ? 'paused' : 'running')
  stream.setPaused(paused)
  if (paused) {
    stopVoice()
    await stopMic()
    clearLensTimer()
    lensBody = ''
    await glasses.setBody('')
    setStatus('paused', '일시정지됨')
    await showLensStatus('일시정지 · 탭하면 다시 시작')
  } else {
    await startMic()
    if (micOn) showLive()
  }
}

// ── Mode / mic ──────────────────────────────────────────────────────────────
async function applyMode(mode: Mode) {
  settings = { ...settings, mode }
  persist(settings)
  await renderNow()
  if (stream && !paused) showLive()
}

/** The language my Korean is spoken in, for voice reading (`auto` → English). */
function spokenTarget(): string {
  return koreanTarget(settings.targetLang)
}

/**
 * The other person's language changed: recognition, translation, the lens and
 * the voice all rebuild, so the stream reconnects with the new Deepgram
 * `language` / Whisper hint (start() only reopens the mic if it is off).
 */
async function applyTarget(code: string) {
  if (settings.targetLang === code) return
  settings = { ...settings, targetLang: code }
  persist(settings)
  lensBody = ''
  await renderNow()
  if (!hasEngineKey(settings)) {
    setStatus('error', missingKeyMessage(settings))
    await showLensStatus(missingKeyLens(settings))
    return
  }
  await start()
}

async function applyMicSource(source: MicSource) {
  settings = { ...settings, micSource: source }
  persist(settings)
  if (!stream || paused) return
  await stopMic()
  const ok = await startMic()
  if (ok) showLive()
}

/**
 * Conversation or broadcast. The loudness floor and the confidence floor are
 * both built when the stream starts, so this one reconnects (the mic does not
 * blink: start() only opens it when it is not already on).
 */
async function applyScene(scene: ListenScene) {
  if (settings.listenScene === scene) return
  settings = { ...settings, listenScene: scene }
  persist(settings)
  await start()
}

// ── Audio in ────────────────────────────────────────────────────────────────
let lastPcmAt = 0
let levelAt = 0

glasses.onAudio((pcm) => {
  const now = Date.now()
  lastPcmAt = now
  if (now - levelAt >= 80) {
    levelAt = now
    try {
      setMicLevel(rms(pcmToInt16(pcm)))
    } catch {
      /* a host that hands over an unexpected format must not stop the stream */
    }
  }
  stream?.sendPcm(pcm)
})

// The mic can be "on" and still deliver nothing (permission, busy app, a host
// that answers true and stays silent). Say so instead of looking frozen.
let stalled = false
setInterval(() => {
  if (!micOn || paused) return
  const since = Math.max(lastPcmAt, micStartedAt)
  const gap = Date.now() - since
  if (gap > 3000) {
    if (!stalled) {
      stalled = true
      setMicLive(true, settings.micSource === 'glasses'
        ? '안경 마이크에서 소리가 안 들어옵니다. 위에서 “휴대폰 마이크”를 눌러 보세요.'
        : '마이크에 소리가 들어오지 않습니다. 권한을 확인하고 위의 마이크를 다시 눌러 보세요.')
      setStatus('error', '마이크에 소리가 안 들어옵니다 — 위의 마이크 선택을 확인하세요')
      void showLensStatus('마이크 소리 없음 · 폰 화면 확인')
    }
    return
  }
  if (stalled && gap < 1200) {
    stalled = false
    setMicLive(true, micNote())
    if (!paused) showLive()
  }
}, 1000)

// ── Conversation summary (1.3.5) ────────────────────────────────────────────
// 📝 요약: key points, prices, times and agreements, in at most six Korean lines.
let lastSummary: string[] = []

function summarizeNow(): void {
  const history = transcriptText(transcript.view())
  if (!history.trim()) {
    lastSummary = []
    showSummary([])
    return
  }
  if (!settings.groqKey.trim() && !settings.geminiKey.trim()) {
    showSummaryError('요약은 Groq 또는 Gemini 키가 있어야 만들 수 있습니다. 아래 설정에서 무료 키를 넣어 주세요.')
    return
  }
  setSummaryBusy(true)
  summarizeConversation(history, {
    groqKey: settings.groqKey,
    groqModel: settings.groqChatModel,
    geminiKey: settings.geminiKey,
    geminiModel: settings.geminiModel,
  })
    .then((lines) => {
      lastSummary = lines
      showSummary(lines)
    })
    .catch((e: unknown) => {
      lastSummary = []
      showSummaryError(errorInfo(e).message)
    })
}

/** Puts the summary itself on the lens: whole, so a long one scrolls (1.3.8). */
function showSummaryOnLens(): void {
  if (!lastSummary.length) return
  const body = clampLensText(lastSummary.join('\n'), LENS_TEXT_MAX)
  lensBody = body
  void glasses.setBody(body)
  void showLensStatus('요약 · 탭하면 대화로')
  noteLensText(body)
}

// ── Photo translation (one pipeline, two doors) ─────────────────────────────
// A photo from the phone camera, the album or the relay all end here, so a
// relayed photo gets exactly the same vision request, lens text and card.
async function translatePhotoNow(dataUrl: string): Promise<boolean> {
  setPhotoStatus('번역 중…', 'busy')
  try {
    const r = await translatePhoto(dataUrl, settings)
    // Korean only on the lens, and all of it: 1.3.8 sends the whole translation
    // (up to LENS_TEXT_MAX characters) as one body, so a long menu is read by
    // scrolling the lens instead of being cut at the screenful. The photo card
    // under the button keeps the original for reference.
    transcript.add(settings.targetLang === 'auto' ? 'auto' : settings.targetLang, '', r.korean)
    showPhotoResult(r.source, r.korean)
    setPhotoStatus(`${r.provider === 'groq' ? 'Groq' : 'Gemini'} · 완료`, 'ok')
    scheduleRender()
    leaveRelayLens()
    return true
  } catch (e) {
    // The photo card carries the provider's own status and message: a short
    // pill hid the reason ("번역이 안되") and left nothing to act on.
    const info = errorInfo(e)
    console.error('[photo] translation failed', e)
    setPhotoStatus('사진 번역 실패', 'error')
    showPhotoError(info.message)
    // A relayed photo leaves its “기다립니다” line on the lens otherwise, which
    // reads as if nothing had arrived.
    if (lensBody.startsWith('📡')) {
      lensBody = '사진을 번역하지 못했습니다.\n폰 화면의 안내를 확인하세요.'
      void glasses.setBody(lensBody)
      void showLensStatus('사진 번역 실패 · 폰 화면 확인')
    }
    return false
  }
}

// ── Relay: 📡 잠금없이 사진 받기 (1.3.6) ───────────────────────────────────────
// The phone may be locked in a pocket, and the Even app's camera callback can be
// dropped. MacroDroid watches a room on the relay server and uploads a photo
// there; this side opens the room, watches it, and translates what lands.
//
// The one rule that made the other app work: leaving this screen (locking the
// phone, opening the Galaxy camera) must NOT close the room — that is exactly
// when MacroDroid needs it open. So `foregroundExit` / `visibilitychange`
// hidden stop only what cannot survive a pause (voice, live camera, countdown),
// and coming back polls at once instead of waiting for the next tick.
let relayTimer: ReturnType<typeof setInterval> | null = null
let relayDeadline = 0
let relayPolling = false
let relayPollStartedAt = 0
/** Longest a poll may hang before the next check is allowed anyway. */
const RELAY_POLL_STALE_MS = 6000

function relayConfigured(): boolean {
  return !!normalizeRelayUrl(settings.relayUrl) && isValidToken(settings.relayToken)
}

function stopRelayWait(note?: string, kind: 'ok' | 'error' = 'ok'): void {
  const wasOpen = relayTimer !== null
  if (relayTimer) clearInterval(relayTimer)
  relayTimer = null
  relayDeadline = 0
  relayPolling = false
  setRelayWaiting(false)
  // Closing the room matters as much as opening it: an armed room lets
  // MacroDroid take a photo for nobody, which would be explained later as if it
  // were new. Fire and forget — the note below is about the phone, not this.
  if (wasOpen) void disarmRelay(settings.relayUrl, settings.relayToken)
  setRelayNote(note ?? '', kind)
  if (note) setPhotoStatus(kind === 'error' ? '중계 실패' : '중계 대기 끝', kind === 'error' ? 'error' : 'idle')
  leaveRelayLens()
}

/** What the lens says while the phone is in a pocket and the room is open. */
async function paintRelayWait(extra?: string): Promise<void> {
  const body = '📡 사진을 기다립니다.\n폰을 잠가도 됩니다.'
  if (body !== lensBody) {
    lensBody = body
    await glasses.setBody(body)
  }
  void showLensStatus(`📡 사진 대기 ${extra ?? ''} · ${modeTag()}`.trim())
}

async function startRelayWait(): Promise<void> {
  if (!relayConfigured()) {
    setRelayNote('설정에서 중계 서버 주소와 토큰(6자 이상)을 먼저 넣어 주세요.', 'error')
    return
  }
  if (relayTimer) stopRelayWait()
  stopVoice()
  clearLensTimer()
  setPhotoStatus('중계 여는 중…', 'busy')
  setRelayNote('중계 서버에 2분짜리 사진 대기를 켜는 중입니다…', 'busy')
  const armed = await armRelay(settings.relayUrl, settings.relayToken, RELAY_ARM_SECONDS)
  if (!armed.ok) {
    setPhotoStatus('중계 실패', 'error')
    setRelayNote(armed.message ?? '중계 서버에 연결하지 못했습니다.', 'error')
    return
  }
  relayDeadline = Date.now() + RELAY_ARM_SECONDS * 1000
  setRelayWaiting(true, RELAY_ARM_SECONDS * 1000)
  setPhotoStatus('사진 기다리는 중', 'busy')
  setRelayNote(
    '폰을 잠그거나 카메라 앱으로 넘어가도 대기는 유지됩니다. 2분 안에 MacroDroid가 사진을 올리면 바로 번역합니다. 안경 다리를 톡 누르면 2분 더 기다립니다.',
    'ok',
  )
  await paintRelayWait(remainingTag())
  relayTimer = setInterval(() => void pollRelayOnce(), RELAY_POLL_MS)
  void pollRelayOnce()
}

/** A temple tap while the room is open buys another two minutes. */
async function extendRelayWait(): Promise<void> {
  const armed = await armRelay(settings.relayUrl, settings.relayToken, RELAY_ARM_SECONDS)
  if (!armed.ok) {
    stopRelayWait('중계 서버에 다시 연결하지 못했습니다. 인터넷을 확인하세요.', 'error')
    return
  }
  relayDeadline = Date.now() + RELAY_ARM_SECONDS * 1000
  setRelayWaiting(true, RELAY_ARM_SECONDS * 1000)
  setRelayNote('2분 더 기다립니다. 폰을 잠가 두어도 됩니다.', 'ok')
  await paintRelayWait(remainingTag())
}

async function pollRelayOnce(): Promise<void> {
  // A fetch left hanging by a suspended WebView must not block the check that
  // runs the moment the phone comes back.
  if (relayPolling && Date.now() - relayPollStartedAt < RELAY_POLL_STALE_MS) return
  relayPolling = true
  relayPollStartedAt = Date.now()
  try {
    const status = await pollRelay(settings.relayUrl, settings.relayToken)
    if (!status.ok) {
      // One lost poll is not the end: the phone may blink offline for a moment.
      if (Date.now() >= relayDeadline) {
        stopRelayWait('중계 서버에 연결하지 못했습니다. 인터넷과 주소를 확인하세요.', 'error')
      }
      return
    }
    if (status.hasPhoto) {
      const photo = await fetchRelayPhoto(settings.relayUrl, settings.relayToken)
      if (!photo.ok) {
        // The upload may still be finishing: the window stays open.
        setRelayWaiting(true, Math.max(0, relayDeadline - Date.now()))
        return
      }
      stopRelayWait()
      let dataUrl = photo.dataUrl ?? ''
      if (!dataUrl && photo.blob) {
        try {
          dataUrl = await photoToDataUrl(photo.blob)
        } catch {
          dataUrl = ''
        }
      }
      if (!dataUrl) {
        setPhotoStatus('사진 열기 실패', 'error')
        showPhotoError('중계로 사진이 왔지만 열지 못했습니다. 다시 시도해 주세요.')
        return
      }
      setRelayNote('중계로 사진이 왔습니다. 번역합니다.', 'busy')
      if (await translatePhotoNow(dataUrl)) {
        setRelayNote('중계로 받은 사진을 번역했습니다.', 'ok')
      } else {
        setRelayNote('중계로 받은 사진을 번역하지 못했습니다. 폰 화면의 안내를 확인하세요.', 'error')
      }
      return
    }
    if (!status.armed && Date.now() >= relayDeadline) {
      stopRelayWait('시간 안에 사진이 오지 않았습니다. “📡 잠금없이 사진 받기”를 다시 눌러 주세요.', 'error')
      return
    }
    setRelayWaiting(true, Math.max(0, relayDeadline - Date.now()))
    await paintRelayWait(remainingTag())
  } finally {
    relayPolling = false
  }
}

function remainingTag(): string {
  const sec = Math.max(0, Math.ceil((relayDeadline - Date.now()) / 1000))
  // The lens says roughly how long is left, not every second: one BLE write
  // per 15 seconds is enough for a countdown in the corner of the eye.
  const rounded = Math.ceil(sec / 15) * 15
  const mm = Math.floor(rounded / 60)
  const ss = String(rounded % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

/**
 * The relay wait owned the lens status line ("📡 사진 대기 2:00"), so once it is
 * over — cancelled, answered by a photo — the line has to stop saying so.
 */
function leaveRelayLens(): void {
  if (!lensStatus.includes('📡')) return
  if (stream && !paused) showLive()
  else void showLensStatus(paused ? '일시정지 · 탭하면 다시 시작' : '○ 대기 · 탭하면 시작')
}

// ── Leaving and returning to the screen ────────────────────────────────
/**
 * The phone left this screen: the wearer locked it, or double-pressed the side
 * button to open the Galaxy camera. That is exactly the moment MacroDroid has
 * to find the room open, so the relay wait survives this — disarming here was
 * the bug that made every locked/camera shot answer "0".
 *
 * Only what cannot survive a pause is stopped: the local voice, the live
 * camera (the WebView drops its stream anyway) and the lens countdown. The
 * room still closes on an explicit cancel, a local photo, or when its two
 * minutes run out.
 */
function onScreenHidden(): void {
  // MacroDroid speaks through the phone itself, so a locked screen does not cut
  // that line: `keepWebhook` leaves it reading in the wearer's ear while the
  // WebView's own voice is stopped.
  stopVoice(true)
  clearLensTimer()
}

/** Back on screen: a photo may have landed while the phone was away. */
function onScreenShown(): void {
  if (relayTimer) void pollRelayOnce()
  void maybeRefreshRates()
}

// ── Live exchange rates (1.3.6) ─────────────────────────────────────────────
// One request at startup, a silent one every half hour (and when the app comes
// back after a while), and a manual one from the 대화 card. All of them share
// one function, and a failure keeps the last rates and says why.
const RATES_REFRESH_MS = 30 * 60_000
const RATES_STALE_MS = 15 * 60_000
let ratesFetchedAt = 0
let ratesBusy = false

async function loadRates(manual: boolean): Promise<void> {
  if (ratesBusy) return
  ratesBusy = true
  if (manual) showRatesNote('환율 받는 중…', 'ok')
  try {
    const r = await fetchLiveRates()
    if (r.ok) {
      ratesFetchedAt = Date.now()
      refreshRateNote()
      // The bubbles and the photo card are drawn with the rates of the moment:
      // redrawing them is what makes the new rate visible.
      scheduleRender()
      if (manual) showRatesNote(r.message, 'ok')
    } else if (manual) {
      showRatesNote(r.message, 'error')
    }
  } finally {
    ratesBusy = false
  }
}

/** A silent refresh when the app comes back and the rates are old. */
async function maybeRefreshRates(): Promise<void> {
  if (Date.now() - ratesFetchedAt < RATES_STALE_MS) return
  await loadRates(false)
}

// ── Wiring ──────────────────────────────────────────────────────────────────
glasses.onInput((input) => {
  if (input === 'tap') {
    // While the room is open the temple buys more time instead of pausing: the
    // phone is in the pocket and this is the only control left.
    if (relayTimer) void extendRelayWait()
    else void togglePause()
  } else if (input === 'scrollUp' || input === 'scrollDown') {
    // 1.3.8: the G2 firmware scrolls the overflowing body itself, so this only
    // restarts the blanking clock — rewriting the body here would jump the
    // wearer back to the newest line.
    touchLensTimer()
  } else if (input === 'doubleTap') {
    // 1.3.6: two taps are 정지 (the narration is in the earphones and the phone
    // is out of reach), locally or by posting `__STOP__` to MacroDroid. It used
    // to close the app, which a mistimed double tap on a moving street did
    // easily. A single tap still pauses or extends the relay.
    stopVoice(false, true)
  } else if (input === 'foregroundExit') {
    onScreenHidden()
  } else if (input === 'foregroundEnter') {
    onScreenShown()
  }
})

// The Even app reports foreground changes on the glasses bridge; a browser
// preview (and some Android WebViews) only fire visibilitychange. Either route
// ends in the same two handlers.
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onScreenHidden()
    else onScreenShown()
  })
}

mountUi(settings, glasses.isReal, {
  onSave: async (next) => {
    // A changed relay address or token invalidates an open room: close it with
    // the old values, then let the wearer press 📡 again.
    if (
      relayTimer &&
      (next.relayUrl !== settings.relayUrl || next.relayToken !== settings.relayToken)
    ) {
      stopRelayWait('설정이 바뀌어 중계 대기를 그쳤습니다.')
    }
    settings = next
    persist(settings)
    setMode(settings.mode)
    setRelayOptions(settings)
    await stopMic()
    lensBody = ''
    await renderNow()
    await start()
  },
  onMode: (mode) => void applyMode(mode),
  onMicChange: (source) => void applyMicSource(source),
  onScene: (scene) => void applyScene(scene),
  onTarget: (code) => void applyTarget(code),
  onLens: (next) => {
    // My Korean has to be recognised, which is a connection setting, so only
    // that switch reconnects. The bilingual and order switches just redraw.
    const relearn = next.showMineOnLens !== settings.showMineOnLens
    settings = next
    persist(settings)
    lensBody = ''
    void renderNow()
    if (relearn) void start()
    else if (stream && !paused) showLive()
  },
  onTts: (next) => {
    // Turning on "내 말 → 상대 언어" asks the engine to hear Korean, which is a
    // connection setting: only that switch reconnects. The rate just persists.
    // 1.3.9: Gemini 4 Live plays its own Korean voice, so the 음성 읽기 switch is
    // built into the session too and toggling it reopens the stream.
    const liveVoice = settings.engine === 'gemini-live' && next.ttsKo !== settings.ttsKo
    const relearn = next.ttsTarget !== settings.ttsTarget || liveVoice
    settings = next
    persist(settings)
    // The voice card's ⏹ 정지 and the webhook note follow the saved settings at
    // once — 1.3.5 needed an app restart for the Even WebView to gain a voice.
    setRelayOptions(settings)
    if (relearn) void start()
    else if (stream && !paused) showLive()
  },
  onTtsTest: (lang) => {
    const hook = voiceHook()
    if (hook) {
      // This screen may have no speech engine at all; the phone reads the test.
      void speakThroughWebhook(hook, TTS_SAMPLES[lang] ?? '')
      showTtsTest('MacroDroid 웹훅으로 소리 테스트를 보냈습니다. 2~3초 뒤 이어폰에서 들리는지 확인하세요.', 'ok')
      return
    }
    const r = testSpeak(lang, settings.ttsRate)
    showTtsTest(r.message, r.ok ? 'ok' : 'error')
    if (r.ok) {
      setVoiceReading(true)
      watchLocalVoice()
    }
  },
  onStopVoice: () => stopVoice(false, true),
  onRatesRefresh: () => void loadRates(true),
  onRelay: (on) => {
    if (on) void startRelayWait()
    else {
      stopRelayWait('중계 대기를 그쳤습니다. 폰 카메라로 찍어도 됩니다.')
      void renderNow()
      leaveRelayLens()
    }
  },
  onRelayCheck: (url, token) => {
    if (!normalizeRelayUrl(url)) {
      showRelayCheck('중계 서버 주소를 확인해 주세요. 예: https://txdenton.vercel.app', 'error')
      return
    }
    showRelayCheck('확인 중…', 'busy')
    checkRelay(url)
      .then((r) => {
        const message = r.message ?? (r.ok ? '연결됨' : '연결하지 못했습니다.')
        if (!r.ok) {
          showRelayCheck(message, 'error')
          return
        }
        // The address can answer before a room name exists: say which half is
        // still missing instead of failing the whole check.
        if (!isValidToken(token)) {
          showRelayCheck(`${message} · 토큰(6자 이상)을 넣어야 사진을 받을 수 있습니다.`, 'error')
          return
        }
        showRelayCheck(message, 'ok')
      })
      .catch((e: unknown) =>
        showRelayCheck(e instanceof Error ? e.message : '중계 서버를 확인하지 못했습니다.', 'error'),
      )
  },
  onPhoto: (dataUrl) => {
    // A photo taken here means the room is no longer needed: MacroDroid would
    // otherwise upload one for nobody.
    if (relayTimer) stopRelayWait()
    void translatePhotoNow(dataUrl)
  },
  onTogglePause: () => void togglePause(),
  onClear: () => {
    transcript.clear()
    clearLensTimer()
    void renderNow()
  },
  onDisplay: (next) => {
    // 1.3.5 display switches: density, replies, won conversion, auto-clear. The
    // connection is unaffected, so this is only a save and a redraw.
    settings = next
    persist(settings)
    lensBody = ''
    void renderNow()
    if (stream && !paused) showLive()
  },
  onSummary: () => summarizeNow(),
  onSummaryLens: () => showSummaryOnLens(),
  onSpeak: () => {
    const text = transcript.lastKorean()?.translation ?? ''
    if (!sayLine(text, spokenTarget(), settings.ttsRate)) setStatus('error', '음성 읽기를 쓸 수 없습니다.')
  },
  onCheckKey: (key, engine, model) => {
    if (!key) {
      showKeyCheck('키를 입력하세요.', 'error', engine)
      return
    }
    showKeyCheck('확인 중…', 'busy', engine)
    const probe: Settings = {
      ...settings,
      engine,
      deepgramKey: engine === 'deepgram' ? key : settings.deepgramKey,
      deepgramModel: engine === 'deepgram' && model ? model : settings.deepgramModel,
      groqKey: engine === 'groq' ? key : settings.groqKey,
      geminiKey: engine === 'gemini' || engine === 'gemini-live' ? key : settings.geminiKey,
      geminiModel: engine === 'gemini' && model ? model : settings.geminiModel,
      geminiLiveModel: engine === 'gemini-live' && model ? model : settings.geminiLiveModel,
    }
    checkEngineKey(probe)
      .then((msg) => {
        showKeyCheck(msg, 'ok', engine)
        // The key may live on a project that blocks the saved model; keep the
        // one it actually offers so the next sentence needs no retry.
        if (engine !== 'groq') return
        const found = suggestedChatModel(key)
        if (!found || found === settings.groqChatModel) return
        settings = { ...settings, groqChatModel: found }
        persist(settings)
        showGroqChatModel(found)
      })
      .catch((e: unknown) => showKeyCheck(errorInfo(e).message, 'error', engine))
  },
})

// The glasses page must exist before the glasses mic can be opened.
const created = await glasses.createPage('준비 중…', DEFAULT_BODY, pageLines)
if (!created) setStatus('error', '안경 화면을 만들지 못했습니다. 안경 연결을 확인하세요.')
await renderNow()
await start()

// 1.3.6: today's exchange rates, then a silent refresh every half hour.
void loadRates(false)
setInterval(() => void loadRates(false), RATES_REFRESH_MS)
