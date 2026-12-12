import { getTextWidth } from '@evenrealities/pretext'
import './styles.css'
import { bodyGeometry, connectGlasses } from './glasses'
import { checkApiKey, GeminiError, type GeminiResult } from './gemini'
import { startGeminiStream, type TranslationStream } from './gemini-stream'
import { renderLens } from './lens'
import { SETTINGS_KEY, parseSettings, type Mode, type Settings } from './settings'
import { speakVietnamese, stopSpeaking } from './speech'
import { Transcript } from './transcript'
import { mountUi, renderConversation, setMode, setPauseButton, setStatus, showKeyCheck } from './ui'

const RENDER_DELAY_MS = 120
const AUTO_SPEAK_DELAY_MS = 400
const DEFAULT_BODY = '베트남어로 말하면\n한국어 자막이 여기에 나옵니다.'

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
let lensStatus = ''
let lensBody = ''
let pendingCount = 0
let speakTimer: ReturnType<typeof setTimeout> | null = null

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
  // Only Vietnamese speech reaches the lens (see lens.ts).
  const body =
    renderLens(list, {
      maxWidth: geo.maxWidth,
      maxLines: geo.maxLines,
      showMine: settings.showMineOnLens,
      measure: getTextWidth,
    }) || DEFAULT_BODY
  if (body !== lensBody) {
    lensBody = body
    await glasses.setBody(body)
  }
}

// ── Status text ─────────────────────────────────────────────────────────────
function modeTag(): string {
  return settings.mode === 'both' ? 'VN+KO' : 'VN→KO'
}

function showLive() {
  if (pendingCount > 0) {
    setStatus('live', '번역하는 중…')
    void showLensStatus('● 번역 중…')
  } else {
    setStatus('live', settings.mode === 'both' ? '듣는 중 · 베트남어 + 내 한국어' : '듣는 중 · 베트남어만')
    void showLensStatus(`● 듣는 중  ${modeTag()}`)
  }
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
function onResult(r: GeminiResult) {
  const u = transcript.add(r.language, r.original, r.translation)
  if (!u) return
  scheduleRender()

  // My Korean, in Vietnamese, read aloud for the other person (both mode only).
  if (u.lang === 'ko' && settings.mode === 'both' && settings.autoSpeak && r.translation) {
    if (speakTimer) clearTimeout(speakTimer)
    speakTimer = setTimeout(() => {
      speakTimer = null
      if (!paused) speakVietnamese(r.translation, settings.speechRate)
    }, AUTO_SPEAK_DELAY_MS)
  }
}

// ── Mic ─────────────────────────────────────────────────────────────────────
async function startMic(): Promise<boolean> {
  micOn = await glasses.startMic(settings.micSource)
  if (!micOn) {
    const which = settings.micSource === 'phone' ? '휴대폰' : glasses.isReal ? '안경' : '이 기기의'
    setStatus('error', `${which} 마이크를 켜지 못했습니다. 권한과 연결 상태를 확인하세요.`)
    void showLensStatus('마이크를 켜지 못했습니다')
  }
  return micOn
}

async function stopMic() {
  if (!micOn) return
  micOn = false
  await glasses.stopMic()
}

// ── Stream ──────────────────────────────────────────────────────────────────
async function start() {
  stream?.close()
  stream = null
  paused = false
  pendingCount = 0

  if (!settings.geminiKey) {
    setStatus('error', 'Gemini API 키를 입력하세요 (아래 설정).')
    setPauseButton('idle')
    await showLensStatus('휴대폰에서 Gemini 키를 입력하세요')
    return
  }

  stream = startGeminiStream(
    { apiKey: settings.geminiKey, model: settings.geminiModel },
    {
      onResult,
      onStatus: onStreamStatus,
      onBusy: (n) => {
        pendingCount = n
        if (!paused) showLive()
      },
    },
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
    if (speakTimer) clearTimeout(speakTimer)
    speakTimer = null
    stopSpeaking()
    await stopMic()
    setStatus('paused', '일시정지됨')
    await showLensStatus('일시정지 · 탭하면 다시 시작')
  } else {
    await startMic()
    if (micOn) showLive()
  }
}

// ── Mode ────────────────────────────────────────────────────────────────────
async function applyMode(mode: Mode) {
  settings = { ...settings, mode }
  persist(settings)
  await renderNow()
  if (stream && !paused) showLive()
}

// ── Wiring ──────────────────────────────────────────────────────────────────
glasses.onAudio((pcm) => stream?.sendPcm(pcm))
glasses.onInput((input) => {
  if (input === 'tap') void togglePause()
  else if (input === 'doubleTap') void shutdown()
})

async function shutdown() {
  stopSpeaking()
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
  onTogglePause: () => void togglePause(),
  onClear: () => {
    transcript.clear()
    void renderNow()
  },
  onSpeak: () => {
    const text = transcript.lastKorean()?.translation ?? ''
    if (!speakVietnamese(text, settings.speechRate)) setStatus('error', '음성 읽기를 쓸 수 없습니다.')
  },
  onCheckKey: (key, model) => {
    if (!key) {
      showKeyCheck('키를 입력하세요.', 'error')
      return
    }
    showKeyCheck('확인 중…', 'busy')
    checkApiKey(key, model)
      .then((msg) => showKeyCheck(msg, 'ok'))
      .catch((e: unknown) =>
        showKeyCheck(e instanceof GeminiError ? e.message : String(e), 'error'),
      )
  },
})

// The glasses page must exist before the glasses mic can be opened.
const created = await glasses.createPage('준비 중…', DEFAULT_BODY)
if (!created) setStatus('error', '안경 화면을 만들지 못했습니다. 안경 연결을 확인하세요.')
await renderNow()
await start()
