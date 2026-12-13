// Phone screen: the language picker, the mic switch, the mode switch, the "show
// my translation to the other person" card, the conversation log, settings and
// the lens preview.
//
// Every label that mentions the other person's language follows the picker:
// “상대 말 → 한국어”, “내 말 → 독일어”, “독일어 소리 테스트”.

import type { Engine, MicSource, Mode, Settings } from './settings'
import { hasRelay, hasSpeechWebhook } from './settings'
import type { LensDensity, LensOrder } from './lens'
import type { ListenScene } from './vad'
import type { Utterance } from './transcript'
import { hasVoice, speechAvailable, type TtsLang } from './tts'
import { photoToDataUrl } from './photo'
import type { ReplySuggestion } from './replies'
import { cameraErrorKind, cameraHelpText, capturePhoto, openCamera, stopCamera, CameraError } from './camera'
import { annotateKrw, rateNote } from './currency'
import { generateToken } from './relay'
import { copyText } from './clipboard'
import { transcriptText } from './summary'
import {
  LANGUAGE_GROUPS,
  bcp47For,
  isAuto,
  languageName,
  latinLensSafe,
} from './languages'

export type StatusKind = 'idle' | 'connecting' | 'live' | 'paused' | 'error'

export interface UiHandlers {
  onSave: (s: Settings) => void
  onMode: (m: Mode) => void
  onMicChange: (m: MicSource) => void
  /** 대화 모드 / 방송·멀리 듣기: changes how faint speech may be. */
  onScene: (scene: ListenScene) => void
  /** 상대방 언어: a catalog code or `auto`. Reconnects (recognition language). */
  onTarget: (code: string) => void
  /** Lens switches (bilingual, order, my Korean): applied at once, no reconnect. */
  onLens: (s: Settings) => void
  /** Voice-reading switches: applied at once (my Korean may need a reconnect). */
  onTts: (s: Settings) => void
  /** Speaks a short sample so the wearer can check volume and earbuds. */
  onTtsTest: (lang: TtsLang) => void
  /** A camera photo, already downscaled to a JPEG data URL. */
  onPhoto: (dataUrl: string) => void
  onTogglePause: () => void
  onClear: () => void
  onSpeak: () => void
  onCheckKey: (key: string, engine: Engine, model: string) => void
  /** Display switches (replies, won, lens density, auto-clear): repaint only. */
  onDisplay: (s: Settings) => void
  /** 📝 요약: asks the engine for a short summary of the conversation. */
  onSummary: () => void
  /** Puts the last summary back on the lens. */
  onSummaryLens: () => void
  /** 📡 잠금없이 사진 받기: true opens the 2-minute relay window, false closes it. */
  onRelay: (on: boolean) => void
  /** 중계 서버 확인: health of the address and token the wearer typed. */
  onRelayCheck: (url: string, token: string) => void
  /** ⏹ 정지: cuts the line being read (locally, or through the MacroDroid webhook). */
  onStopVoice: () => void
  /** 🔄 환율 새로고침: asks for today's rates now and reports the result. */
  onRatesRefresh: () => void
}

/** The 📡 button's resting label (the running label carries a countdown). */
export const RELAY_BUTTON_TEXT = '📡 잠금없이 사진 받기 (2분 대기)'

/** What each direction does, named with the language the wearer picked. */
function modeDesc(mode: Mode, target: string): string {
  const auto = isAuto(target)
  const name = auto ? '상대 말' : languageName(target)
  if (mode === 'vnOnly') {
    return auto
      ? '상대가 한 말만 한국어로 바꿔 안경에 띄웁니다. 내가 한 한국어와 주변 소리는 안경에 나오지 않습니다.'
      : `${name}로 들린 말만 한국어로 바꿔 안경에 띄웁니다. 내가 한 한국어와 주변 소리는 안경에 나오지 않습니다.`
  }
  return auto
    ? '상대 말은 그대로(안경 글꼴에 있으면) 안경에, 내가 한 한국어는 영어로 바꿔 폰 화면에 크게 보여줍니다.'
    : `${name}는 그대로(안경 글꼴에 있으면) 안경에, 내가 한 한국어는 ${name}로 바꿔 폰 화면에 크게 보여줍니다.`
}

const MIC_DESC: Record<MicSource, string> = {
  phone: '휴대폰 마이크로 듣습니다. 폰을 상대 쪽으로 향하게 하세요. 인식률이 가장 좋습니다.',
  glasses: '안경 마이크로 듣습니다. 조용한 곳에서는 편하지만 시끄러운 길에서는 잘 안 들립니다.',
  browser: '이 기기의 마이크로 듣습니다.',
}

const SCENE_DESC: Record<ListenScene, string> = {
  conversation: '바로 앞사람과 이야기할 때입니다. 작은 소리는 주변 소음으로 보고 걸러냅니다.',
  broadcast:
    'TV·방송·멀리 있는 말을 들을 때입니다. 작고 먼 소리도 걸러내지 않고 받아 적어 번역하므로, 주변 소음이 많은 곳에서는 엉뚱한 자막이 늘어날 수 있습니다.',
}

/** Who said it, named in the wearer's language. */
function whoLabel(lang: string): string {
  if (lang === 'ko') return '나 · 한국어'
  if (lang === 'other') return '건너뜀 · 선택 언어 아님'
  return `상대 · ${languageName(lang)}`
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T

let handlers: UiHandlers
let current: Settings
let latestVi = ''
/** The last list drawn in the conversation card (복사 · 요약 read it). */
let latestList: Utterance[] = []
let micActive = false
/** Re-runs the voice check when the language or the installed voices change. */
let ttsVoiceCheck: (() => void) | null = null

export function mountUi(settings: Settings, isReal: boolean, h: UiHandlers): void {
  handlers = h
  current = settings
  latestList = []

  const micSel = $<HTMLSelectElement>('#set-mic')
  if (!isReal) {
    micSel.innerHTML = '<option value="browser">이 기기의 마이크 (미리보기)</option>'
    $('#preview-note').hidden = false
    $<HTMLDetailsElement>('#lens-box').open = true
  }
  fillLanguageOptions()
  fillSettings(settings, isReal)
  setMode(settings.mode)
  setMicSource(settings.micSource)
  setScene(settings.listenScene)
  showEngineFields(settings.engine)
  setTarget(settings.targetLang)
  setDisplayOptions(settings)
  setRelayOptions(settings)

  $('#pause-btn').addEventListener('click', () => handlers.onTogglePause())
  $('#clear-btn').addEventListener('click', () => handlers.onClear())
  $('#speak-btn').addEventListener('click', () => handlers.onSpeak())
  $('#summary-btn').addEventListener('click', () => handlers.onSummary())
  $('#copy-btn').addEventListener('click', () => void copyConversation())
  $('#summary-lens-btn').addEventListener('click', () => handlers.onSummaryLens())
  $('#big-btn').addEventListener('click', () => openBig())
  $('#big-view').addEventListener('click', () => ($('#big-view').hidden = true))
  $('#mode-vn').addEventListener('click', () => chooseMode('vnOnly'))
  $('#mode-both').addEventListener('click', () => chooseMode('both'))
  $('#mic-phone').addEventListener('click', () => chooseMic('phone'))
  $('#mic-glasses').addEventListener('click', () => chooseMic('glasses'))
  $('#scene-talk').addEventListener('click', () => chooseScene('conversation'))
  $('#scene-tv').addEventListener('click', () => chooseScene('broadcast'))
  $<HTMLInputElement>('#set-bilingual').addEventListener('change', (e) =>
    chooseLens({ bilingualLens: (e.target as HTMLInputElement).checked }),
  )
  $('#order-vi-ko').addEventListener('click', () => chooseLens({ lensOrder: 'vi-ko' }))
  $('#order-ko-vi').addEventListener('click', () => chooseLens({ lensOrder: 'ko-vi' }))
  $<HTMLInputElement>('#set-mine').addEventListener('change', (e) =>
    chooseLens({ showMineOnLens: (e.target as HTMLInputElement).checked }),
  )
  $<HTMLInputElement>('#set-tts-ko').addEventListener('change', () => chooseTts())
  $<HTMLInputElement>('#set-tts-vi').addEventListener('change', () => chooseTts())
  $<HTMLInputElement>('#set-tts-rate').addEventListener('change', () => chooseTts())
  $('#tts-test-ko').addEventListener('click', () => handlers.onTtsTest('ko'))
  // The second test button speaks the selected language, whatever it is.
  $('#tts-test-vi').addEventListener('click', () => handlers.onTtsTest(testedTarget()))

  // 1.3.5 display switches: they change what is drawn, never the connection.
  $<HTMLInputElement>('#set-replies').addEventListener('change', () => chooseDisplay())
  $<HTMLInputElement>('#set-krw').addEventListener('change', () => chooseDisplay())
  $<HTMLInputElement>('#set-autoclear').addEventListener('change', () => chooseDisplay())
  $('#density-compact').addEventListener('click', () => chooseDensity('compact'))
  $('#density-full').addEventListener('click', () => chooseDensity('full'))

  // Two camera routes on purpose. 1.3.5: 📷 opens a camera preview *inside* this
  // page (getUserMedia), because the device camera app restarts some Android
  // WebViews on the way back and the photo is lost; 🖼️ 앨범 never leaves the
  // WebView at all. The device camera app stays reachable from inside the box.
  $('#photo-btn').addEventListener('click', () => void openLiveCamera())
  $('#camera-shot').addEventListener('click', () => shootPhoto())
  $('#camera-close').addEventListener('click', () => closeLiveCamera())
  wirePhotoInput('#camera-device', '#photo-input')
  wirePhotoInput('#album-btn', '#album-input')

  // 1.3.6: 📡 the relay window — the phone may be locked while MacroDroid takes
  // the photo, so this button only opens and closes the room.
  $('#relay-btn').addEventListener('click', () => {
    const btn = $<HTMLButtonElement>('#relay-btn')
    handlers.onRelay(btn.dataset.on !== 'true')
  })
  $('#rates-refresh-btn').addEventListener('click', () => handlers.onRatesRefresh())
  $('#tts-stop-btn').addEventListener('click', () => handlers.onStopVoice())
  $('#relay-token-gen').addEventListener('click', () => {
    const token = generateToken()
    $<HTMLInputElement>('#set-relay-token').value = token
    current = { ...current, relayToken: token }
    handlers.onSave(current)
    showRelayCheck('토큰을 만들었습니다. MacroDroid에도 같은 값을 넣으세요.', 'ok')
  })
  $('#relay-check-btn').addEventListener('click', () =>
    handlers.onRelayCheck(
      $<HTMLInputElement>('#set-relay-url').value.trim(),
      $<HTMLInputElement>('#set-relay-token').value.trim(),
    ),
  )

  document.querySelectorAll<HTMLButtonElement>('.key-toggle').forEach((btn) =>
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.for ?? '') as HTMLInputElement
      input.type = input.type === 'password' ? 'text' : 'password'
    }),
  )

  $<HTMLSelectElement>('#set-engine').addEventListener('change', (e) => {
    showEngineFields((e.target as HTMLSelectElement).value as Engine)
  })

  // The one-tap language switch: recognition, translation, lens and voice all
  // follow it, so it reconnects (a recognition language is a connection setting).
  $<HTMLSelectElement>('#set-target').addEventListener('change', (e) => {
    chooseTarget((e.target as HTMLSelectElement).value)
  })

  $('#groq-check-btn').addEventListener('click', () => {
    handlers.onCheckKey($<HTMLInputElement>('#set-groq-key').value.trim(), 'groq', groqSttValue())
  })

  $('#deepgram-check-btn').addEventListener('click', () => {
    handlers.onCheckKey(
      $<HTMLInputElement>('#set-deepgram-key').value.trim(),
      'deepgram',
      deepgramModelValue(),
    )
  })

  $('#check-btn').addEventListener('click', () => {
    // 1.3.9: with the live engine selected, the same key is checked against the
    // Live endpoint, because a REST key check proves nothing about it.
    const engine: Engine = $<HTMLSelectElement>('#set-engine').value === 'gemini-live' ? 'gemini-live' : 'gemini'
    handlers.onCheckKey(
      $<HTMLInputElement>('#set-key').value.trim(),
      engine,
      engine === 'gemini-live' ? geminiLiveModelValue() : modelValue(),
    )
  })

  $('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault()
    const next: Settings = {
      ...current,
      engine: $<HTMLSelectElement>('#set-engine').value as Engine,
      deepgramKey: $<HTMLInputElement>('#set-deepgram-key').value.trim(),
      deepgramModel: deepgramModelValue(),
      groqKey: $<HTMLInputElement>('#set-groq-key').value.trim(),
      groqSttModel: groqSttValue(),
      groqChatModel: $<HTMLInputElement>('#set-groq-chat').value.trim() || current.groqChatModel,
      geminiKey: $<HTMLInputElement>('#set-key').value.trim(),
      geminiModel: modelValue(),
      geminiLiveModel: geminiLiveModelValue(),
      micSource: micSel.value as MicSource,
      sensitivity: $<HTMLSelectElement>('#set-sensitivity').value as Settings['sensitivity'],
      livePreview: $<HTMLInputElement>('#set-live').checked,
      showMineOnLens: $<HTMLInputElement>('#set-mine').checked,
      relayUrl: $<HTMLInputElement>('#set-relay-url').value.trim(),
      relayToken: $<HTMLInputElement>('#set-relay-token').value.trim(),
      ttsWebhookUrl: $<HTMLInputElement>('#set-tts-webhook').value.trim(),
    }
    current = next
    setMicSource(next.micSource)
    handlers.onSave(next)
    // The relay button and the voice controls follow the form as soon as it is
    // saved: 1.3.6 made the wearer restart the app to see them, which was the
    // complaint this version answers.
    setRelayOptions(next)
    flash('#save-note', '저장했습니다. 다시 연결합니다.')
  })

  // 1.3.7: whether the sound test and 🔊 다시 읽기 are usable is decided in
  // setRelayOptions, which counts a saved MacroDroid webhook as a voice (the
  // Even WebView has no speech engine, the phone reads the line instead).
  if (speechAvailable()) {
    ttsVoiceCheck = () => {
      const target = testedTarget()
      const missing = [!hasVoice('ko') ? '한국어' : '', !hasVoice(target) ? languageName(target) : ''].filter(
        Boolean,
      )
      $('#tts-test-note').textContent = missing.length
        ? `${missing.join('·')} 음성이 기기에 없으면 기본 음성으로 읽습니다. 안드로이드 설정 → 언어 및 입력 → 텍스트 음성 변환에서 설치할 수 있습니다.`
        : '블루투스 이어폰을 끼우면 상대방/내가 소리로 바로 들을 수 있습니다.'
      $('#tts-note').textContent = hasVoice(target)
        ? ''
        : `${languageName(target)} 음성이 설치되어 있지 않으면 읽어주기가 동작하지 않을 수 있습니다.`
    }
    ttsVoiceCheck()
    window.speechSynthesis?.addEventListener?.('voiceschanged', ttsVoiceCheck)
  }

  if (!settings.groqKey && !settings.geminiKey && !settings.deepgramKey) $<HTMLDetailsElement>('#settings-box').open = true
  setMicLevel(0)
}

/**
 * Opens a file chooser from a button and sends the chosen photo to the handler.
 * The input is cleared first so the same photo can be picked twice in a row.
 */
function wirePhotoInput(buttonSel: string, inputSel: string): void {
  const input = $<HTMLInputElement>(inputSel)
  if (!input) return
  $(buttonSel).addEventListener('click', () => {
    closeLiveCamera()
    input.click()
  })
  input.addEventListener('change', () => {
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    clearPhotoError()
    setPhotoStatus('사진 준비 중…', 'busy')
    photoToDataUrl(file)
      .then((dataUrl) => handlers.onPhoto(dataUrl))
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : '사진을 읽지 못했습니다.'
        setPhotoStatus('사진을 열지 못했습니다', 'error')
        showPhotoError(message)
      })
  })
}

// ── In-page camera (1.3.5) ────────────────────────────────────────────────
// The preview, the shutter and the JPEG all stay in this WebView: the device
// camera app (input capture) can restart an Android WebView on the way back and
// take the chosen photo with it. See camera.ts for the failure texts.
let cameraStream: MediaStream | null = null

function cameraEls() {
  return {
    box: $<HTMLElement>('#camera-box'),
    video: $<HTMLVideoElement>('#camera-video'),
    note: $<HTMLElement>('#camera-note'),
  }
}

async function openLiveCamera(): Promise<void> {
  clearPhotoError()
  const { box, video, note } = cameraEls()
  // No getUserMedia at all (an older host, or an http page): say so once, in the
  // photo card, and name the route that does work.
  const devices = (typeof navigator === 'undefined' ? undefined : navigator.mediaDevices) as
    | MediaDevices
    | undefined
  if (!devices || typeof devices.getUserMedia !== 'function') {
    setPhotoStatus('앨범에서 고르기', 'error')
    showPhotoError(cameraHelpText('unsupported'))
    return
  }
  box.hidden = false
  note.dataset.kind = 'busy'
  note.textContent = '카메라를 여는 중…'
  try {
    cameraStream = await openCamera(devices)
    video.srcObject = cameraStream
    video.muted = true
    await video.play?.()
    note.dataset.kind = 'ok'
    note.textContent = '찍을 글자가 화면에 꼭 차게 맞춘 뒤 📸 버튼을 누르세요.'
  } catch (e) {
    closeLiveCamera()
    const kind = cameraErrorKind(e)
    setPhotoStatus('카메라를 열지 못했습니다', 'error')
    showPhotoError(cameraHelpText(kind))
  }
}

/** One frame → JPEG data URL → the same vision request a picked photo takes. */
function shootPhoto(): void {
  const { video, note } = cameraEls()
  try {
    const canvas = document.createElement('canvas')
    const dataUrl = capturePhoto(video, canvas)
    closeLiveCamera()
    setPhotoStatus('번역 중…', 'busy')
    handlers.onPhoto(dataUrl)
  } catch (e) {
    note.dataset.kind = 'error'
    note.textContent = cameraHelpText(e instanceof CameraError ? e.kind : 'unknown')
  }
}

function closeLiveCamera(): void {
  stopCamera(cameraStream)
  cameraStream = null
  const box = document.getElementById('camera-box')
  if (!box) return
  const video = document.getElementById('camera-video') as HTMLVideoElement | null
  if (video) {
    try {
      video.srcObject = null
    } catch {
      /* a host that already dropped the stream */
    }
  }
  box.hidden = true
}

/** The language the voice test speaks right now (auto falls back to English). */
function testedTarget(): string {
  const code = $<HTMLSelectElement>('#set-target').value || current.targetLang
  return isAuto(code) ? 'en' : code
}

function modelValue(): string {
  return $<HTMLInputElement>('#set-model').value.trim() || current.geminiModel
}

function groqSttValue(): string {
  return $<HTMLInputElement>('#set-groq-stt').value.trim() || current.groqSttModel
}

function deepgramModelValue(): string {
  return $<HTMLInputElement>('#set-deepgram-model').value.trim() || current.deepgramModel
}

function geminiLiveModelValue(): string {
  return $<HTMLInputElement>('#set-gemini-live-model').value.trim() || current.geminiLiveModel
}

function showEngineFields(engine: Engine): void {
  $('#deepgram-fields').hidden = engine !== 'deepgram'
  $('#groq-fields').hidden = engine !== 'groq'
  // 1.3.9: Gemini 4 Live uses the saved Gemini key, so its key field stays open
  // for both Gemini engines; only the live engine has the extra note.
  $('#gemini-fields').hidden = engine !== 'gemini' && engine !== 'gemini-live'
  $('#gemini-live-fields').hidden = engine !== 'gemini-live'
}

function chooseMode(mode: Mode) {
  if (current.mode === mode) return
  current = { ...current, mode }
  setMode(mode)
  handlers.onMode(mode)
}

function chooseMic(source: MicSource) {
  if (current.micSource === source) return
  current = { ...current, micSource: source }
  setMicSource(source)
  handlers.onMicChange(source)
}

function chooseScene(scene: ListenScene) {
  if (current.listenScene === scene) return
  current = { ...current, listenScene: scene }
  setScene(scene)
  handlers.onScene(scene)
}

/** Reflects 대화 모드 / 방송·멀리 듣기 in the one-tap switch. */
export function setScene(scene: ListenScene): void {
  $('#scene-talk').setAttribute('aria-selected', String(scene !== 'broadcast'))
  $('#scene-tv').setAttribute('aria-selected', String(scene === 'broadcast'))
  $('#scene-note').textContent = SCENE_DESC[scene]
}

/** The language switch: recognition, translation, lens and voice all follow it. */
function chooseTarget(code: string): void {
  if (!code || code === current.targetLang) return
  current = { ...current, targetLang: code }
  setTarget(code)
  handlers.onTarget(code)
}

/** One catalog option per language, grouped the way the wearer reads them. */
function fillLanguageOptions(): void {
  const sel = $<HTMLSelectElement>('#set-target')
  sel.replaceChildren()
  for (const group of LANGUAGE_GROUPS) {
    const og = document.createElement('optgroup')
    og.label = group.label
    for (const code of group.codes) {
      const opt = document.createElement('option')
      opt.value = code
      opt.textContent = isAuto(code) ? '🌐 자동 감지' : languageName(code)
      og.append(opt)
    }
    sel.append(og)
  }
}

/** Reflects the selected language everywhere it is named. */
export function setTarget(code: string): void {
  const sel = document.getElementById('set-target') as HTMLSelectElement | null
  if (sel && sel.value !== code) sel.value = code
  current = { ...current, targetLang: code }
  const name = isAuto(code) ? '자동 감지' : languageName(code)
  $('#target-pill').textContent = isAuto(code) ? '자동 감지' : `${name} · ${bcp47For(code)}`
  $('#target-note').textContent = isAuto(code)
    ? '상대가 하는 말의 언어를 엔진이 알아서 찾습니다. 섞여도 되지만 짧은 말은 잘못 알아듣기 쉬우니, 언어를 알면 골라 주세요.'
    : `${name}로 들린 말만 한국어로 바꿉니다. 인식·번역·안경 자막·음성 읽기가 모두 ${name} 기준으로 바뀝니다.`
  $('#tts-ko-label').textContent = `상대 말(${isAuto(code) ? '상대 언어' : name}) → 한국어로 읽어주기`
  $('#tts-target-label').textContent = `내 말(한국어) → ${isAuto(code) ? '영어' : name}로 읽어주기`
  $('#tts-test-vi').textContent = `🔊 ${isAuto(code) ? '영어' : name} 소리 테스트`
  $('#mine-label').textContent = `내 한국어 → ${isAuto(code) ? '상대 언어' : name}도 안경에 띄우기`
  $('#order-vi-ko-label').textContent = `${isAuto(code) ? '원문' : name} 위 · 한국어 아래`
  $('#order-ko-vi-label').textContent = `한국어 위 · ${isAuto(code) ? '원문' : name} 아래`
  $('#show-title').textContent = `상대에게 보여주기${isAuto(code) ? '' : ` · ${name}`}`
  const show = document.getElementById('show-vi')
  if (show) show.lang = isAuto(code) ? '' : bcp47For(code)
  $('#mode-desc').textContent = modeDesc(current.mode, code)
  $('#photo-note').textContent = `${isAuto(code) ? '외국어' : name} 메뉴·간판·라벨·화면을 찍으면 한국어 번역이 안경과 폰에 나옵니다. 📷 바로 찍으면 이 화면 안에서 찍어 바로 번역합니다. 카메라가 열리지 않으면 “🖼️ 앨범에서 고르기”를 쓰세요.`
  setLensOptions(current)
  setDisplayOptions(current)
  ttsVoiceCheck?.()
}

/** Lens switches take effect immediately: the lens redraws, nothing reconnects. */
function chooseLens(patch: { bilingualLens?: boolean; lensOrder?: LensOrder; showMineOnLens?: boolean }) {
  current = { ...current, ...patch }
  setLensOptions(current)
  handlers.onLens(current)
}

/** Voice-reading switches and rate apply as soon as they are touched. */
function chooseTts() {
  current = {
    ...current,
    ttsKo: $<HTMLInputElement>('#set-tts-ko').checked,
    ttsTarget: $<HTMLInputElement>('#set-tts-vi').checked,
    ttsRate: Number($<HTMLInputElement>('#set-tts-rate').value) || current.ttsRate,
  }
  setTtsOptions(current)
  handlers.onTts(current)
}

/** Reflects the voice-reading switches and rate in the “음성 읽기” card. */
export function setTtsOptions(s: Settings): void {
  $<HTMLInputElement>('#set-tts-ko').checked = s.ttsKo
  $<HTMLInputElement>('#set-tts-vi').checked = s.ttsTarget
  $<HTMLInputElement>('#set-tts-rate').value = String(s.ttsRate)
}

/**
 * 1.3.5 display switches — replies, won conversion, the 10-second lens clear and
 * the lens density. They change only what is drawn, so nothing reconnects.
 */
function chooseDisplay(): void {
  const autoOn = $<HTMLInputElement>('#set-autoclear').checked
  current = {
    ...current,
    showReplies: $<HTMLInputElement>('#set-replies').checked,
    showKrw: $<HTMLInputElement>('#set-krw').checked,
    autoClearSec: autoOn ? (current.autoClearSec > 0 ? current.autoClearSec : 10) : 0,
  }
  setDisplayOptions(current)
  handlers.onDisplay(current)
}

function chooseDensity(density: LensDensity): void {
  if (current.lensDensity === density) return
  current = { ...current, lensDensity: density }
  setDisplayOptions(current)
  setLensOptions(current)
  handlers.onDisplay(current)
}

/** Reflects the display switches and the lens density toggle. */
export function setDisplayOptions(s: Settings): void {
  // Kept on `current` too: the photo card and the bubbles read it when they draw.
  current = {
    ...current,
    showReplies: s.showReplies,
    showKrw: s.showKrw,
    autoClearSec: s.autoClearSec,
    lensDensity: s.lensDensity,
  }
  $<HTMLInputElement>('#set-replies').checked = s.showReplies
  $<HTMLInputElement>('#set-krw').checked = s.showKrw
  $<HTMLInputElement>('#set-autoclear').checked = s.autoClearSec > 0
  $('#density-compact').setAttribute('aria-selected', String(s.lensDensity !== 'full'))
  $('#density-full').setAttribute('aria-selected', String(s.lensDensity === 'full'))
  const name = isAuto(s.targetLang) ? '상대 언어' : languageName(s.targetLang)
  $('#density-note').textContent =
    (s.lensDensity === 'full'
      ? '안경에 9줄이 보입니다. 새 자막이 맨 위에 뜨고, 안경테를 앞뒤로 쓸면 그 아래로 지난 말까지 내려가 볼 수 있습니다(최근 약 950자).'
      : `안경에 4줄이 보입니다. 새 자막이 맨 위에 뜨고, 안경테를 앞뒤로 쓸면 그 아래로 지난 말까지 내려가 볼 수 있습니다(최근 약 950자). 두 줄 자막이면 ${name} 최근 1~2문장이 한눈에 들어옵니다.`) +
    (s.showReplies ? ' 추천 답장 줄도 함께 나옵니다.' : '')
  $('#krw-note').textContent = s.showKrw ? rateNote() : '가격 옆에 원화를 붙이지 않습니다.'
  $('#reply-help').textContent = s.showReplies
    ? `${name}로 짧은 답장 2개를 만들어 그 말풍선 아래에 한글 발음과 뜻과 함께 보여줍니다. 요청은 키가 저장된 Groq(또는 Gemini)로 한 번 갑니다.`
    : `상대가 한 말 아래에 ${name}로 “이렇게 답해 보라”는 짧은 답장 2개를 한글 발음·뜻과 함께 띄웁니다. 그 문장을 보낼 때만 요청합니다.`
}

/** Runs after 복사: the clipboard is not always available in a WebView. */
async function copyConversation(): Promise<void> {
  const text = transcriptText(latestList)
  if (!text.trim()) {
    flash('#copy-note', '복사할 대화가 없습니다.')
    return
  }
  const ok = await copyText(text)
  flash('#copy-note', ok ? '대화를 복사했습니다. 붙여넣기 하세요.' : '복사하지 못했습니다. 화면을 길게 눌러 복사하세요.')
}

/** 📝 요약 in progress: the button says so and cannot be pressed twice. */
export function setSummaryBusy(busy: boolean): void {
  const btn = $<HTMLButtonElement>('#summary-btn')
  btn.disabled = busy
  btn.textContent = busy ? '요약 중…' : '📝 요약'
}

/** The summary card: at most six short Korean lines. */
export function showSummary(lines: string[]): void {
  setSummaryBusy(false)
  const card = $('#summary-card')
  const text = $('#summary-text')
  card.hidden = false
  text.dataset.kind = lines.length ? 'ok' : 'error'
  text.textContent = lines.length ? lines.join('\n') : '정리할 내용이 없습니다.'
  $<HTMLButtonElement>('#summary-lens-btn').disabled = !lines.length
}

export function showSummaryError(message: string): void {
  setSummaryBusy(false)
  const card = $('#summary-card')
  card.hidden = false
  const text = $('#summary-text')
  text.dataset.kind = 'error'
  text.textContent = message
  $<HTMLButtonElement>('#summary-lens-btn').disabled = true
}

/** Why a reply request failed, in the 대화 card (never silent). */
export function showReplyNote(message: string, kind: 'ok' | 'error' = 'error'): void {
  const el = $('#reply-note')
  el.textContent = message
  el.dataset.kind = kind
  el.hidden = !message
}

/** Reflects the lens switches in the “안경 자막 순서” card. */
export function setLensOptions(s: Settings): void {
  $<HTMLInputElement>('#set-bilingual').checked = s.bilingualLens
  $<HTMLInputElement>('#set-mine').checked = s.showMineOnLens
  $('#density-compact').setAttribute('aria-selected', String(s.lensDensity !== 'full'))
  $('#density-full').setAttribute('aria-selected', String(s.lensDensity === 'full'))
  $('#order-vi-ko').setAttribute('aria-selected', String(s.lensOrder !== 'ko-vi'))
  $('#order-ko-vi').setAttribute('aria-selected', String(s.lensOrder === 'ko-vi'))
  $('#order-seg').dataset.off = String(!s.bilingualLens)
  const auto = isAuto(s.targetLang)
  const name = auto ? '상대 언어' : languageName(s.targetLang)
  // The G2 font has Latin letters and Hangul only: for a Cyrillic, Greek, Thai,
  // Arabic, Devanagari, kana or hanzi original the lens gets Korean alone.
  if (!latinLensSafe(s.targetLang)) {
    $('#order-seg').dataset.off = 'true'
    $('#lens-note').textContent = `${name} 글자는 안경 글꼴에 없어 안경에는 한국어 번역만 나갑니다. 원문은 폰 화면에 그대로 남습니다.`
    return
  }
  $('#lens-note').textContent = s.bilingualLens
    ? s.lensOrder === 'ko-vi'
      ? `안경에 한국어 번역이 먼저, 그 아래 ${auto ? '상대 언어 원문' : `${name} 원문`}이 나옵니다.`
      : `안경에 ${auto ? '상대 언어 원문' : `${name} 원문`}이 먼저, 그 아래 한국어 번역이 나옵니다.`
    : '안경에는 한국어 번역만 한 줄로 나옵니다.'
}

export function setMode(mode: Mode): void {
  current = { ...current, mode }
  $('#mode-vn').setAttribute('aria-selected', String(mode === 'vnOnly'))
  $('#mode-both').setAttribute('aria-selected', String(mode === 'both'))
  $('#mode-desc').textContent = modeDesc(mode, current.targetLang)
  $('#show-card').hidden = mode !== 'both'
}

/** Reflects the chosen microphone in the big switch at the top. */
export function setMicSource(source: MicSource): void {
  $('#mic-phone').setAttribute('aria-selected', String(source !== 'glasses'))
  $('#mic-glasses').setAttribute('aria-selected', String(source === 'glasses'))
  $('#mic-note').textContent = MIC_DESC[source]
}

/** Live input bar: proves at a glance whether the mic hears anything. */
export function setMicLevel(rms: number): void {
  const fill = document.getElementById('meter-fill')
  if (!fill) return
  const pct = Math.min(100, Math.round(Math.sqrt(Math.max(0, rms) / 4000) * 100))
  fill.style.width = `${pct}%`
  fill.dataset.level = pct >= 18 ? 'loud' : pct >= 4 ? 'soft' : 'quiet'
  const pill = document.getElementById('mic-live')
  if (!pill) return
  if (!micActive) {
    pill.textContent = '대기'
    pill.dataset.kind = 'idle'
    return
  }
  if (rms >= 60) {
    pill.textContent = '● 소리 들어옴'
    pill.dataset.kind = 'on'
  } else {
    pill.textContent = '소리 없음'
    pill.dataset.kind = 'off'
  }
}

/** Says which microphone route is really delivering audio. */
export function setMicLive(active: boolean, note?: string): void {
  micActive = active
  if (note !== undefined) $('#mic-note').textContent = note
  if (!active) {
    setMicLevel(0)
    return
  }
  const pill = document.getElementById('mic-live')
  if (pill) {
    pill.textContent = '마이크 켜짐'
    pill.dataset.kind = 'on'
  }
}

function fillSettings(s: Settings, isReal: boolean) {
  $<HTMLSelectElement>('#set-engine').value = s.engine
  $<HTMLInputElement>('#set-deepgram-key').value = s.deepgramKey
  $<HTMLInputElement>('#set-deepgram-model').value = s.deepgramModel
  $<HTMLInputElement>('#set-groq-key').value = s.groqKey
  $<HTMLInputElement>('#set-groq-stt').value = s.groqSttModel
  $<HTMLInputElement>('#set-groq-chat').value = s.groqChatModel
  $<HTMLInputElement>('#set-key').value = s.geminiKey
  $<HTMLInputElement>('#set-model').value = s.geminiModel
  $<HTMLInputElement>('#set-gemini-live-model').value = s.geminiLiveModel
  $<HTMLSelectElement>('#set-mic').value = isReal ? (s.micSource === 'phone' ? 'phone' : 'glasses') : 'browser'
  $<HTMLSelectElement>('#set-sensitivity').value = s.sensitivity
  $<HTMLSelectElement>('#set-target').value = s.targetLang
  setScene(s.listenScene)
  $<HTMLInputElement>('#set-live').checked = s.livePreview
  $<HTMLInputElement>('#set-relay-url').value = s.relayUrl
  $<HTMLInputElement>('#set-relay-token').value = s.relayToken
  $<HTMLInputElement>('#set-tts-webhook').value = s.ttsWebhookUrl
  setTtsOptions(s)
  setLensOptions(s)
}

/**
 * 1.3.6: the relay button exists only once an address and a token are saved, and
 * the voice card says whether a line will be read by this screen or by
 * MacroDroid through the phone.
 */
export function setRelayOptions(s: Settings): void {
  const relay = hasRelay(s)
  const btn = $('#relay-btn') as HTMLButtonElement | null
  if (btn) {
    btn.hidden = !relay
    if (!relay) setRelayWaiting(false)
  }
  const note = $('#tts-webhook-note')
  if (note) {
    note.textContent = hasSpeechWebhook(s)
      ? 'MacroDroid 웹훅이 설정되어 있습니다. 이 화면 대신 폰의 음성으로 읽어 이어폰으로 들려주고, ⏹ 정지·안경 두 번 탭은 같은 주소로 멈춤 신호를 보냅니다.'
      : ''
    note.hidden = !hasSpeechWebhook(s)
  }
  // 1.3.7: a saved MacroDroid webhook is a voice even in the Even WebView, which
  // has no speech engine of its own — the phone reads the line over the earbuds.
  // The sound-test buttons and 🔊 다시 읽기 must unlock on the same Save (and at
  // boot), not after a restart, and must lock again when the webhook is cleared.
  const webhook = hasSpeechWebhook(s)
  const spoken = speechAvailable()
  const voice = spoken || webhook
  for (const id of ['#tts-test-ko', '#tts-test-vi']) {
    const testBtn = document.querySelector<HTMLButtonElement>(id)
    if (testBtn) testBtn.disabled = !voice
  }
  const speakBtn = document.querySelector<HTMLButtonElement>('#speak-btn')
  if (speakBtn) speakBtn.hidden = !voice
  const testNote = document.getElementById('tts-test-note')
  if (testNote) {
    if (!spoken && webhook) {
      testNote.textContent = 'MacroDroid 웹훅으로 이어폰/스피커에 읽어 줍니다.'
      testNote.dataset.kind = ''
    } else if (!voice) {
      testNote.textContent =
        '이 화면에서는 음성 읽기를 쓸 수 없습니다. 휴대폰의 Even 앱에서 열어 보세요.'
      testNote.dataset.kind = ''
    }
  }
  const ttsNote = document.getElementById('tts-note')
  if (ttsNote) {
    if (!voice) ttsNote.textContent = '이 화면에서는 음성 읽기를 쓸 수 없습니다.'
    else if (!spoken) ttsNote.textContent = ''
  }
  // Saving a webhook makes ⏹ 정지 usable at once: MacroDroid may already be
  // reading a line, and it never reports that it finished.
  syncVoiceButtons()
}

/** The 📡 button while the relay window is open, with its countdown. */
export function setRelayWaiting(on: boolean, remainingMs = 0): void {
  const btn = document.getElementById('relay-btn') as HTMLButtonElement | null
  const note = document.getElementById('relay-note') as HTMLElement | null
  if (!btn) return
  btn.dataset.on = String(on)
  if (!on) {
    btn.textContent = RELAY_BUTTON_TEXT
    if (note?.dataset.owner === 'relay') {
      note.textContent = ''
      note.hidden = true
      note.dataset.owner = ''
    }
    return
  }
  const total = Math.max(0, Math.ceil(remainingMs / 1000))
  const mm = Math.floor(total / 60)
  const ss = String(total % 60).padStart(2, '0')
  btn.textContent = `⏹ 중계 대기 중 ${mm}:${ss} · 누르면 취소`
}

/** A line about the relay wait, under the button (progress, failure, arrival). */
export function setRelayNote(text: string, kind: 'ok' | 'error' | 'busy' = 'ok'): void {
  const note = document.getElementById('relay-note') as HTMLElement | null
  if (!note) return
  note.textContent = text
  note.dataset.kind = kind === 'ok' ? 'ok' : kind === 'error' ? 'error' : ''
  note.hidden = !text
  note.dataset.owner = text ? 'relay' : ''
}

/** The result of “중계 서버 확인”. */
export function showRelayCheck(text: string, kind: 'ok' | 'error' | 'busy'): void {
  const el = $('#relay-check-note')
  el.textContent = text
  el.dataset.kind = kind === 'ok' ? 'ok' : kind === 'error' ? 'error' : ''
}

/** ⏹ 정지 is usable while a line is being read (here or by MacroDroid). */
export function setVoiceReading(on: boolean): void {
  voiceReading = on
  syncVoiceButtons()
}

/** True while this screen (or MacroDroid on its behalf) reads a line. */
let voiceReading = false

function syncVoiceButtons(): void {
  const stop = document.getElementById('tts-stop-btn') as HTMLButtonElement | null
  if (stop) stop.disabled = !(voiceReading || hasSpeechWebhook(current))
}

/** The 🔄 환율 새로고침 result, next to the button. */
export function showRatesNote(text: string, kind: 'ok' | 'error' = 'ok'): void {
  const el = document.getElementById('rates-note') as HTMLElement | null
  if (!el) return
  el.textContent = text
  el.dataset.kind = kind
}

/** Re-draws the “현지 화폐 → 원화” note after a live rate arrived. */
export function refreshRateNote(): void {
  const el = document.getElementById('krw-note')
  if (!el) return
  el.textContent = current?.showKrw === false ? '가격 옆에 원화를 붙이지 않습니다.' : rateNote()
}

function flash(sel: string, text: string) {
  const el = $(sel)
  el.textContent = text
  setTimeout(() => {
    if (el.textContent === text) el.textContent = ''
  }, 3000)
}

/** Result of a “소리 테스트” tap. */
export function showTtsTest(text: string, kind: 'ok' | 'error'): void {
  const el = $('#tts-test-note')
  el.textContent = text
  el.dataset.kind = kind
}

/**
 * The reason a photo failed, in the photo card itself: the HTTP status and the
 * provider's own words. A short pill cannot carry that, and a failure the wearer
 * cannot read is the same as no message at all.
 */
export function showPhotoError(message: string): void {
  const el = $('#photo-error')
  el.textContent = message
  el.hidden = false
  $('#photo-result').hidden = true
}

export function clearPhotoError(): void {
  const el = $('#photo-error')
  el.textContent = ''
  el.hidden = true
}

/** Camera translation progress: 대기 / 사진 준비 중… / 번역 중… / 완료 / 오류. */
export function setPhotoStatus(text: string, kind: 'idle' | 'busy' | 'ok' | 'error'): void {
  const pill = $('#photo-status')
  pill.textContent = text
  pill.dataset.kind = kind === 'ok' ? 'on' : kind === 'error' ? 'off' : 'idle'
}

/** Photo translation result: Korean on top, the Vietnamese it read below. */
export function showPhotoResult(source: string, korean: string): void {
  clearPhotoError()
  $('#photo-result').hidden = false
  // 💰 A menu price is the first thing a traveler converts in their head.
  $('#photo-ko').textContent = current?.showKrw === false ? korean : annotateKrw(korean)
  const vi = $('#photo-vi')
  vi.textContent = source
  // The phone draws every script; the tag only picks the right-looking font.
  vi.lang = isAuto(current?.targetLang) ? '' : bcp47For(current?.targetLang ?? 'vi')
  vi.hidden = !source
}

/** Result of a "check key" button. */
export function showKeyCheck(text: string, kind: 'ok' | 'error' | 'busy', engine: Engine = 'groq'): void {
  const sel =
    engine === 'gemini' || engine === 'gemini-live'
      ? '#check-note'
      : engine === 'deepgram'
        ? '#deepgram-check-note'
        : '#groq-check-note'
  const el = $(sel)
  el.textContent = text
  el.dataset.kind = kind
}

/** Shows a translation model the key turned out to support, and keeps it. */
export function showGroqChatModel(model: string): void {
  if (!model) return
  current = { ...current, groqChatModel: model }
  $('#set-groq-chat').setAttribute('value', model)
  $<HTMLInputElement>('#set-groq-chat').value = model
}

export function setStatus(kind: StatusKind, text: string): void {
  const chip = $('#status')
  chip.dataset.kind = kind
  chip.textContent = text
}

export type PauseState = 'running' | 'paused' | 'idle'

/** The button doubles as start, pause and resume depending on the stream. */
export function setPauseButton(state: PauseState): void {
  const btn = $('#pause-btn')
  btn.textContent = state === 'running' ? '일시정지' : state === 'paused' ? '다시 시작' : '시작'
  btn.dataset.state = state
}

/** @deprecated kept for readability at call sites that only know paused/running */
export function setPaused(paused: boolean): void {
  setPauseButton(paused ? 'paused' : 'running')
}

function openBig() {
  if (!latestVi) return
  $('#big-text').textContent = latestVi
  $('#big-view').hidden = false
}

function bubble(u: Utterance, settings: Settings): HTMLElement {
  const el = document.createElement('div')
  const side = u.lang === 'ko' ? 'me' : u.lang === 'other' ? 'ignored' : 'them'
  el.className = `bubble ${side}${u.live ? ' live' : ''}`
  const who = document.createElement('div')
  who.className = 'who'
  const time = new Date(u.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
  who.textContent = `${whoLabel(u.lang)}  ${time}${u.live ? ' · 번역 중' : ''}`
  const main = document.createElement('div')
  main.className = 'main'
  const sub = document.createElement('div')
  sub.className = 'sub'
  if (u.lang === 'ko') {
    main.textContent = u.original || '…'
    sub.textContent = u.translation
    sub.lang = current ? bcp47For(current.targetLang) : ''
  } else if (u.lang === 'other') {
    main.textContent = u.original || '(소리만 있음)'
    sub.textContent = '안경에 띄우지 않음'
  } else {
    // 💰 “35만 동 (약 1.8만 원)” — the won figure is only in the Korean line the
    // wearer reads, and the original stays exactly as the person said it.
    const ko = u.translation || ''
    main.textContent = ko ? (settings.showKrw ? annotateKrw(ko) : ko) : '…'
    sub.textContent = u.original
    sub.lang = bcp47For(u.lang)
  }
  el.append(who, main, sub)
  if (settings.showReplies && !u.live && u.replies?.length) el.append(repliesBlock(u.replies))
  return el
}

/** 💬 Two short replies under the bubble: what to say, how to say it, meaning. */
function repliesBlock(replies: ReplySuggestion[]): HTMLElement {
  const box = document.createElement('div')
  box.className = 'replies'
  for (const r of replies) {
    const row = document.createElement('div')
    row.className = 'reply'
    const text = document.createElement('div')
    text.className = 'reply-text'
    text.textContent = r.text
    row.append(text)
    if (r.pron) {
      const pron = document.createElement('div')
      pron.className = 'reply-pron'
      pron.textContent = r.pron
      row.append(pron)
    }
    if (r.meaning) {
      const meaning = document.createElement('div')
      meaning.className = 'reply-meaning'
      meaning.textContent = r.meaning
      row.append(meaning)
    }
    box.append(row)
  }
  return box
}

export function renderConversation(list: Utterance[], settings: Settings): void {
  const log = $('#log')
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80
  latestList = list

  const frag = document.createDocumentFragment()
  for (const u of list.slice(-60)) frag.append(bubble(u, settings))
  if (!frag.childNodes.length) {
    const empty = document.createElement('p')
    empty.className = 'empty'
    const name = isAuto(settings.targetLang) ? '상대' : languageName(settings.targetLang)
    empty.textContent = `${name} 말이 들리면 여기에 번역이 쌓입니다.`
    frag.append(empty)
  }
  log.replaceChildren(frag)
  if (nearBottom) log.scrollTop = log.scrollHeight

  // "Show the other person" card: my latest Korean sentence in Vietnamese.
  let mine: Utterance | undefined
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].lang === 'ko' && list[i].translation.trim()) {
      mine = list[i]
      break
    }
  }
  latestVi = mine?.translation.trim() ?? ''
  const targetName = isAuto(settings.targetLang) ? '상대 언어' : languageName(settings.targetLang)
  $('#show-vi').textContent =
    latestVi || `한국어로 말하면 ${targetName} 번역이 여기에 크게 나옵니다.`
  $('#show-vi').classList.toggle('placeholder', !latestVi)
  $('#show-ko').textContent = mine?.original.trim() ?? ''
  $<HTMLButtonElement>('#speak-btn').disabled = !latestVi || settings.mode !== 'both'
  $<HTMLButtonElement>('#big-btn').disabled = !latestVi || settings.mode !== 'both'
  if (!$('#big-view').hidden && latestVi) $('#big-text').textContent = latestVi
}

/** Latest Vietnamese sentence for my Korean, used by the speak button. */
export function latestVietnamese(): string {
  return latestVi
}
