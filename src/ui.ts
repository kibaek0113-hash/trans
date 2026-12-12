// Phone screen: mode switch, the "show the Vietnamese to the other person"
// card, the conversation log, settings and the lens preview.

import type { MicSource, Mode, Settings } from './settings'
import type { Utterance } from './transcript'
import { hasVietnameseVoice, speechAvailable } from './speech'

export type StatusKind = 'idle' | 'connecting' | 'live' | 'paused' | 'error'

export interface UiHandlers {
  onSave: (s: Settings) => void
  onMode: (m: Mode) => void
  onTogglePause: () => void
  onClear: () => void
  onSpeak: () => void
  onCheckKey: (apiKey: string, model: string) => void
}

const MODE_DESC: Record<Mode, string> = {
  vnOnly:
    '베트남어로 들린 말만 한국어로 바꿔 안경에 띄웁니다. 내가 한 한국어, 영어, 주변 소리는 안경에 나오지 않습니다.',
  both: '베트남어는 그대로 안경에, 내가 한 한국어는 베트남어로 바꿔 폰 화면에 크게 보여줍니다.',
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

  $('#pause-btn').addEventListener('click', () => handlers.onTogglePause())
  $('#clear-btn').addEventListener('click', () => handlers.onClear())
  $('#speak-btn').addEventListener('click', () => handlers.onSpeak())
  $('#big-btn').addEventListener('click', () => openBig())
  $('#big-view').addEventListener('click', () => ($('#big-view').hidden = true))
  $('#mode-vn').addEventListener('click', () => chooseMode('vnOnly'))
  $('#mode-both').addEventListener('click', () => chooseMode('both'))

  document.querySelectorAll<HTMLButtonElement>('.key-toggle').forEach((btn) =>
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.for ?? '') as HTMLInputElement
      input.type = input.type === 'password' ? 'text' : 'password'
    }),
  )

  $('#check-btn').addEventListener('click', () => {
    handlers.onCheckKey($<HTMLInputElement>('#set-key').value.trim(), modelValue())
  })

  $('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault()
    const next: Settings = {
      ...current,
      geminiKey: $<HTMLInputElement>('#set-key').value.trim(),
      geminiModel: modelValue(),
      micSource: micSel.value as MicSource,
      showMineOnLens: $<HTMLInputElement>('#set-mine').checked,
      autoSpeak: $<HTMLInputElement>('#set-speak').checked,
      speechRate: Number($<HTMLInputElement>('#set-rate').value) || current.speechRate,
    }
    current = next
    handlers.onSave(next)
    flash('#save-note', '저장했습니다. 다시 연결합니다.')
  })

  if (!speechAvailable()) {
    $('#speak-btn').hidden = true
    $('#tts-note').textContent = '이 화면에서는 음성 읽기를 쓸 수 없습니다.'
  } else {
    const check = () => {
      $('#tts-note').textContent = hasVietnameseVoice()
        ? ''
        : '베트남어 음성이 설치되어 있지 않으면 읽어주기가 동작하지 않을 수 있습니다.'
    }
    check()
    window.speechSynthesis.addEventListener?.('voiceschanged', check)
  }

  if (!settings.geminiKey) $<HTMLDetailsElement>('#settings-box').open = true
}

function modelValue(): string {
  return $<HTMLInputElement>('#set-model').value.trim() || current.geminiModel
}

function chooseMode(mode: Mode) {
  if (current.mode === mode) return
  current = { ...current, mode }
  setMode(mode)
  handlers.onMode(mode)
}

export function setMode(mode: Mode): void {
  $('#mode-vn').setAttribute('aria-selected', String(mode === 'vnOnly'))
  $('#mode-both').setAttribute('aria-selected', String(mode === 'both'))
  $('#mode-desc').textContent = MODE_DESC[mode]
  $('#show-card').hidden = mode !== 'both'
}

function fillSettings(s: Settings, isReal: boolean) {
  $<HTMLInputElement>('#set-key').value = s.geminiKey
  $<HTMLInputElement>('#set-model').value = s.geminiModel
  $<HTMLSelectElement>('#set-mic').value = isReal ? (s.micSource === 'phone' ? 'phone' : 'glasses') : 'browser'
  $<HTMLInputElement>('#set-mine').checked = s.showMineOnLens
  $<HTMLInputElement>('#set-speak').checked = s.autoSpeak
  $<HTMLInputElement>('#set-rate').value = String(s.speechRate)
}

function flash(sel: string, text: string) {
  const el = $(sel)
  el.textContent = text
  setTimeout(() => {
    if (el.textContent === text) el.textContent = ''
  }, 3000)
}

/** Result of the "check key" button. */
export function showKeyCheck(text: string, kind: 'ok' | 'error' | 'busy'): void {
  const el = $('#check-note')
  el.textContent = text
  el.dataset.kind = kind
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
  el.className = `bubble ${u.lang === 'vi' ? 'them' : u.lang === 'ko' ? 'me' : 'ignored'}`
  const who = document.createElement('div')
  who.className = 'who'
  const time = new Date(u.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
  who.textContent = `${WHO[u.lang]}  ${time}`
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
