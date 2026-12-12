// Phone screen: the mic switch, the mode switch, the "show the Vietnamese to
// the other person" card, the conversation log, settings and the lens preview.

import type { Engine, MicSource, Mode, Settings } from './settings'
import type { LensOrder } from './lens'
import type { ListenScene } from './vad'
import type { Utterance } from './transcript'
import { hasVoice, speechAvailable, type TtsLang } from './tts'
import { photoToDataUrl } from './photo'

export type StatusKind = 'idle' | 'connecting' | 'live' | 'paused' | 'error'

export interface UiHandlers {
  onSave: (s: Settings) => void
  onMode: (m: Mode) => void
  onMicChange: (m: MicSource) => void
  /** 대화 모드 / 방송·멀리 듣기: changes how faint speech may be. */
  onScene: (scene: ListenScene) => void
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
}

const MODE_DESC: Record<Mode, string> = {
  vnOnly:
    '베트남어로 들린 말만 한국어로 바꿔 안경에 띄웁니다. 내가 한 한국어, 영어, 주변 소리는 안경에 나오지 않습니다.',
  both: '베트남어는 그대로 안경에, 내가 한 한국어는 베트남어로 바꿔 폰 화면에 크게 보여줍니다.',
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

const WHO: Record<Utterance['lang'], string> = {
  vi: '상대 · 베트남어',
  ko: '나 · 한국어',
  other: '건너뜀 · 베트남어 아님',
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T

let handlers: UiHandlers
let current: Settings
let latestVi = ''
let micActive = false

export function mountUi(settings: Settings, isReal: boolean, h: UiHandlers): void {
  handlers = h
  current = settings

  const micSel = $<HTMLSelectElement>('#set-mic')
  if (!isReal) {
    micSel.innerHTML = '<option value="browser">이 기기의 마이크 (미리보기)</option>'
    $('#preview-note').hidden = false
    $<HTMLDetailsElement>('#lens-box').open = true
  }
  fillSettings(settings, isReal)
  setMode(settings.mode)
  setMicSource(settings.micSource)
  setScene(settings.listenScene)
  showEngineFields(settings.engine)

  $('#pause-btn').addEventListener('click', () => handlers.onTogglePause())
  $('#clear-btn').addEventListener('click', () => handlers.onClear())
  $('#speak-btn').addEventListener('click', () => handlers.onSpeak())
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
  $('#tts-test-vi').addEventListener('click', () => handlers.onTtsTest('vi'))

  const photoInput = $<HTMLInputElement>('#photo-input')
  $('#photo-btn').addEventListener('click', () => photoInput.click())
  photoInput.addEventListener('change', () => {
    const file = photoInput.files?.[0]
    // A second shot of the same spot must work too.
    photoInput.value = ''
    if (!file) return
    setPhotoStatus('사진 준비 중…', 'busy')
    photoToDataUrl(file)
      .then((dataUrl) => handlers.onPhoto(dataUrl))
      .catch((e: unknown) =>
        setPhotoStatus(e instanceof Error ? e.message : '사진을 읽지 못했습니다.', 'error'),
      )
  })

  document.querySelectorAll<HTMLButtonElement>('.key-toggle').forEach((btn) =>
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.for ?? '') as HTMLInputElement
      input.type = input.type === 'password' ? 'text' : 'password'
    }),
  )

  $<HTMLSelectElement>('#set-engine').addEventListener('change', (e) => {
    showEngineFields((e.target as HTMLSelectElement).value as Engine)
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
    handlers.onCheckKey($<HTMLInputElement>('#set-key').value.trim(), 'gemini', modelValue())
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
      micSource: micSel.value as MicSource,
      sensitivity: $<HTMLSelectElement>('#set-sensitivity').value as Settings['sensitivity'],
      livePreview: $<HTMLInputElement>('#set-live').checked,
      showMineOnLens: $<HTMLInputElement>('#set-mine').checked,
    }
    current = next
    setMicSource(next.micSource)
    handlers.onSave(next)
    flash('#save-note', '저장했습니다. 다시 연결합니다.')
  })

  if (!speechAvailable()) {
    $('#speak-btn').hidden = true
    for (const id of ['#tts-test-ko', '#tts-test-vi']) $<HTMLButtonElement>(id).disabled = true
    $('#tts-note').textContent = '이 화면에서는 음성 읽기를 쓸 수 없습니다.'
    $('#tts-test-note').textContent =
      '이 화면에서는 음성 읽기를 쓸 수 없습니다. 휴대폰의 Even 앱에서 열어 보세요.'
  } else {
    const check = () => {
      const missing = [!hasVoice('ko') ? '한국어' : '', !hasVoice('vi') ? '베트남어' : ''].filter(Boolean)
      $('#tts-test-note').textContent = missing.length
        ? `${missing.join('·')} 음성이 기기에 없으면 기본 음성으로 읽습니다. 안드로이드 설정 → 언어 및 입력 → 텍스트 음성 변환에서 설치할 수 있습니다.`
        : '블루투스 이어폰을 끼우면 상대방/내가 소리로 바로 들을 수 있습니다.'
      $('#tts-note').textContent = hasVoice('vi')
        ? ''
        : '베트남어 음성이 설치되어 있지 않으면 읽어주기가 동작하지 않을 수 있습니다.'
    }
    check()
    window.speechSynthesis?.addEventListener?.('voiceschanged', check)
  }

  if (!settings.groqKey && !settings.geminiKey && !settings.deepgramKey) $<HTMLDetailsElement>('#settings-box').open = true
  setMicLevel(0)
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

function showEngineFields(engine: Engine): void {
  $('#deepgram-fields').hidden = engine !== 'deepgram'
  $('#groq-fields').hidden = engine !== 'groq'
  $('#gemini-fields').hidden = engine !== 'gemini'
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
    ttsVi: $<HTMLInputElement>('#set-tts-vi').checked,
    ttsRate: Number($<HTMLInputElement>('#set-tts-rate').value) || current.ttsRate,
  }
  setTtsOptions(current)
  handlers.onTts(current)
}

/** Reflects the voice-reading switches and rate in the “음성 읽기” card. */
export function setTtsOptions(s: Settings): void {
  $<HTMLInputElement>('#set-tts-ko').checked = s.ttsKo
  $<HTMLInputElement>('#set-tts-vi').checked = s.ttsVi
  $<HTMLInputElement>('#set-tts-rate').value = String(s.ttsRate)
}

/** Reflects the lens switches in the “안경 자막 순서” card. */
export function setLensOptions(s: Settings): void {
  $<HTMLInputElement>('#set-bilingual').checked = s.bilingualLens
  $<HTMLInputElement>('#set-mine').checked = s.showMineOnLens
  $('#order-vi-ko').setAttribute('aria-selected', String(s.lensOrder !== 'ko-vi'))
  $('#order-ko-vi').setAttribute('aria-selected', String(s.lensOrder === 'ko-vi'))
  $('#order-seg').dataset.off = String(!s.bilingualLens)
  $('#lens-note').textContent = s.bilingualLens
    ? s.lensOrder === 'ko-vi'
      ? '안경에 한국어 번역이 먼저, 그 아래 베트남어 원문이 나옵니다.'
      : '안경에 베트남어 원문이 먼저, 그 아래 한국어 번역이 나옵니다.'
    : '안경에는 한국어 번역만 한 줄로 나옵니다.'
}

export function setMode(mode: Mode): void {
  $('#mode-vn').setAttribute('aria-selected', String(mode === 'vnOnly'))
  $('#mode-both').setAttribute('aria-selected', String(mode === 'both'))
  $('#mode-desc').textContent = MODE_DESC[mode]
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
  $<HTMLSelectElement>('#set-mic').value = isReal ? (s.micSource === 'phone' ? 'phone' : 'glasses') : 'browser'
  $<HTMLSelectElement>('#set-sensitivity').value = s.sensitivity
  setScene(s.listenScene)
  $<HTMLInputElement>('#set-live').checked = s.livePreview
  setTtsOptions(s)
  setLensOptions(s)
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

/** Camera translation progress: 대기 / 사진 준비 중… / 번역 중… / 완료 / 오류. */
export function setPhotoStatus(text: string, kind: 'idle' | 'busy' | 'ok' | 'error'): void {
  const pill = $('#photo-status')
  pill.textContent = text
  pill.dataset.kind = kind === 'ok' ? 'on' : kind === 'error' ? 'off' : 'idle'
}

/** Photo translation result: Korean on top, the Vietnamese it read below. */
export function showPhotoResult(source: string, korean: string): void {
  $('#photo-result').hidden = false
  $('#photo-ko').textContent = korean
  const vi = $('#photo-vi')
  vi.textContent = source
  vi.hidden = !source
}

/** Result of a "check key" button. */
export function showKeyCheck(text: string, kind: 'ok' | 'error' | 'busy', engine: Engine = 'groq'): void {
  const sel = engine === 'gemini' ? '#check-note' : engine === 'deepgram' ? '#deepgram-check-note' : '#groq-check-note'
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

function bubble(u: Utterance): HTMLElement {
  const el = document.createElement('div')
  el.className = `bubble ${u.lang === 'vi' ? 'them' : u.lang === 'ko' ? 'me' : 'ignored'}${u.live ? ' live' : ''}`
  const who = document.createElement('div')
  who.className = 'who'
  const time = new Date(u.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
  who.textContent = `${WHO[u.lang]}  ${time}${u.live ? ' · 번역 중' : ''}`
  const main = document.createElement('div')
  main.className = 'main'
  const sub = document.createElement('div')
  sub.className = 'sub'
  if (u.lang === 'vi') {
    main.textContent = u.translation || '…'
    sub.textContent = u.original
    sub.lang = 'vi'
  } else if (u.lang === 'ko') {
    main.textContent = u.original || '…'
    sub.textContent = u.translation
    sub.lang = 'vi'
  } else {
    main.textContent = u.original || '(소리만 있음)'
    sub.textContent = '안경에 띄우지 않음'
  }
  el.append(who, main, sub)
  return el
}

export function renderConversation(list: Utterance[], settings: Settings): void {
  const log = $('#log')
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80

  const frag = document.createDocumentFragment()
  for (const u of list.slice(-60)) frag.append(bubble(u))
  if (!frag.childNodes.length) {
    const empty = document.createElement('p')
    empty.className = 'empty'
    empty.textContent = '베트남어로 말을 걸면 여기에 번역이 쌓입니다.'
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
  $('#show-vi').textContent = latestVi || '한국어로 말하면 베트남어 번역이 여기에 크게 나옵니다.'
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
