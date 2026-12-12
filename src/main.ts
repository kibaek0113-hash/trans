import { getTextWidth } from '@evenrealities/pretext'
import './styles.css'
import { makeTextTranslator, startDeepgramStream } from './deepgram'
import {
  checkEngineKey,
  engineLabel,
  errorInfo,
  hasEngineKey,
  missingKeyLens,
  missingKeyMessage,
  translateAudio,
} from './engine'
import { bodyGeometry, connectGlasses } from './glasses'
import type { GeminiResult } from './gemini'
import { koreanTarget, suggestedChatModel } from './groq'
import { isAuto } from './languages'
import { lensMaxLines, renderLens } from './lens'
import { suggestReplies } from './replies'
import { summarizeConversation, transcriptText } from './summary'
import { SETTINGS_KEY, parseSettings, type Mode, type MicSource, type Settings } from './settings'
import type { ListenScene } from './vad'
import { speak, stopSpeaking, testSpeak } from './tts'
import { translatePhoto } from './vision'
import { startLiveStream, type TranslationStream } from './stream'
import { Transcript } from './transcript'
import {
  mountUi,
  renderConversation,
  setMicLevel,
  setMicLive,
  setMode,
  setPauseButton,
  setPhotoStatus,
  setStatus,
  setSummaryBusy,
  showGroqChatModel,
  showKeyCheck,
  showPhotoError,
  showPhotoResult,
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
const geo = bodyGeometry()
let stream: TranslationStream | null = null
let paused = false
let micOn = false
let micVia: 'bridge' | 'browser' = 'bridge'
let micStartedAt = 0
let lensStatus = ''
let lensBody = ''
let pendingCount = 0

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
  // font (see lens.ts). 1.3.5: the density switch decides how many lines the
  // lens gets — the short window is the default, because too much text at once
  // was the wearer's complaint.
  const body =
    renderLens(list, {
      maxWidth: geo.maxWidth,
      maxLines: lensMaxLines(settings.lensDensity, geo.maxLines),
      showMine: settings.showMineOnLens,
      bilingual: settings.bilingualLens,
      order: settings.lensOrder,
      targetLang: settings.targetLang,
      reply: settings.showReplies ? latestReply() : null,
      measure: getTextWidth,
    }) || DEFAULT_BODY
  if (body !== lensBody) {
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

// ── Lens auto-clear (1.3.5) ─────────────────────────────────────────────────
// "시간이 지나도 자막이 계속 떠 있어": the last subtitle used to sit in the
// wearer's field of view forever. After `autoClearSec` of no new text, only the
// lens is blanked — the phone keeps the whole conversation, untouched.
//
// It never blanks while a sentence is still being spoken, and a photo translation
// gets a longer grace (a menu is read, not glanced at).
const PHOTO_LENS_GRACE_MS = 30_000
let lensTimer: ReturnType<typeof setTimeout> | null = null
let lensCleared = false
let photoShownAt = 0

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
  // A photo translation is on the lens: keep it long enough to read.
  if (photoShownAt && Date.now() - photoShownAt < Math.max(sec * 1000, PHOTO_LENS_GRACE_MS)) {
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

// ── Results ─────────────────────────────────────────────────────────────────
function onResult(r: GeminiResult, key: string) {
  const u = transcript.commit(key, r.language, r.original, r.translation)
  // Real speech starts again: a photo translation no longer holds the lens.
  photoShownAt = 0
  scheduleRender()
  if (!u) return

  // 💬 Ask for two replies to this sentence while the wearer is reading it.
  if (settings.showReplies && !paused && u.lang !== 'ko' && u.lang !== 'other' && u.translation) {
    void loadReplies(u.id)
  }

  // Only finished lines are read aloud (interim previews never are). Each side
  // is read in the language of the person who needs to hear it.
  if (paused || !u.translation) return
  if (u.lang !== 'ko' && u.lang !== 'other' && settings.ttsKo) {
    speak(u.translation, 'ko', settings.ttsRate)
  } else if (u.lang === 'ko' && settings.ttsTarget) {
    speak(u.translation, spokenTarget(), settings.ttsRate)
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
    stopSpeaking()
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

/** Puts the summary itself on the lens, within the chosen line window. */
function showSummaryOnLens(): void {
  if (!lastSummary.length) return
  const body = lastSummary.slice(0, lensMaxLines(settings.lensDensity, geo.maxLines)).join('\n')
  lensBody = body
  void glasses.setBody(body)
  void showLensStatus('요약 · 탭하면 대화로')
  noteLensText(body)
}

// ── Wiring ──────────────────────────────────────────────────────────────────
glasses.onInput((input) => {
  if (input === 'tap') void togglePause()
  else if (input === 'doubleTap') void shutdown()
})

async function shutdown() {
  stopSpeaking()
  clearLensTimer()
  stream?.close()
  stream = null
  await stopMic()
  await glasses.exit()
}

mountUi(settings, glasses.isReal, {
  onSave: async (next) => {
    settings = next
    persist(settings)
    setMode(settings.mode)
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
    const relearn = next.ttsTarget !== settings.ttsTarget
    settings = next
    persist(settings)
    if (relearn) void start()
    else if (stream && !paused) showLive()
  },
  onTtsTest: (lang) => {
    const r = testSpeak(lang, settings.ttsRate)
    showTtsTest(r.message, r.ok ? 'ok' : 'error')
  },
  onPhoto: (dataUrl) => {
    setPhotoStatus('번역 중…', 'busy')
    translatePhoto(dataUrl, settings)
      .then((r) => {
        // Korean only on the lens: a menu of eight items plus its Vietnamese
        // original would not fit, and the Korean is what the wearer reads. The
        // photo card under the button keeps the Vietnamese for reference.
        transcript.add(settings.targetLang === 'auto' ? 'auto' : settings.targetLang, '', r.korean)
        showPhotoResult(r.source, r.korean)
        // A menu is read, not glanced at: the auto-clear gets its longer grace.
        photoShownAt = Date.now()
        setPhotoStatus(`${r.provider === 'groq' ? 'Groq' : 'Gemini'} · 완료`, 'ok')
        scheduleRender()
      })
      .catch((e: unknown) => {
        // The photo card carries the provider's own status and message: a short
        // pill hid the reason ("번역이 안되") and left nothing to act on.
        const info = errorInfo(e)
        console.error('[photo] translation failed', e)
        setPhotoStatus('사진 번역 실패', 'error')
        showPhotoError(info.message)
      })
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
    if (!speak(text, spokenTarget(), settings.ttsRate)) setStatus('error', '음성 읽기를 쓸 수 없습니다.')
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
      geminiKey: engine === 'gemini' ? key : settings.geminiKey,
      geminiModel: engine === 'gemini' && model ? model : settings.geminiModel,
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
const created = await glasses.createPage('준비 중…', DEFAULT_BODY)
if (!created) setStatus('error', '안경 화면을 만들지 못했습니다. 안경 연결을 확인하세요.')
await renderNow()
await start()
