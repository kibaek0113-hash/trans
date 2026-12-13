// @vitest-environment happy-dom
// Loads the real index.html and drives the phone screen without a browser, so a
// broken element id or a missing handler fails here instead of on the phone.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '../src/settings'
import { Transcript } from '../src/transcript'
import {
  mountUi,
  refreshRateNote,
  renderConversation,
  setDisplayOptions,
  setMicLevel,
  setMicLive,
  setMicSource,
  setMode,
  setRelayNote,
  setRelayWaiting,
  setScene,
  setLensOptions,
  setPauseButton,
  setTarget,
  setPhotoStatus,
  setStatus,
  setSummaryBusy,
  setTtsOptions,
  setVoiceReading,
  showGroqChatModel,
  showKeyCheck,
  showPhotoResult,
  showPhotoError,
  showRatesNote,
  showRelayCheck,
  showReplyNote,
  showSummary,
  showSummaryError,
  showTtsTest,
} from '../src/ui'
import { LANGUAGES } from '../src/languages'
import { applyRates, parseRates, resetRates } from '../src/currency'

/** A small, real-shaped open.er-api.com answer for the rate-note test. */
const LIVE_PAYLOAD = {
  result: 'success',
  time_last_update_utc: 'Sat, 12 Dec 2026 00:02:32 +0000',
  rates: { KRW: 1, VND: 19.655389, USD: 0.000755, JPY: 0.121672, EUR: 0.000698, THB: 0.025621, CNY: 0.005026 },
}

const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
const bodyHtml = html
  .slice(html.indexOf('<body>') + 6, html.indexOf('</body>'))
  .replace(/<script[\s\S]*?<\/script>/g, '')

function makeHandlers() {
  return {
    onSave: vi.fn(),
    onMode: vi.fn(),
    onMicChange: vi.fn(),
    onScene: vi.fn(),
    onTarget: vi.fn(),
    onLens: vi.fn(),
    onTts: vi.fn(),
    onTtsTest: vi.fn(),
    onPhoto: vi.fn(),
    onTogglePause: vi.fn(),
    onClear: vi.fn(),
    onSpeak: vi.fn(),
    onCheckKey: vi.fn(),
    onDisplay: vi.fn(),
    onSummary: vi.fn(),
    onSummaryLens: vi.fn(),
    onRelay: vi.fn(),
    onRelayCheck: vi.fn(),
    onStopVoice: vi.fn(),
    onRatesRefresh: vi.fn(),
  }
}

function mount(overrides: Partial<Settings> = {}) {
  document.body.innerHTML = bodyHtml
  const settings: Settings = { ...DEFAULT_SETTINGS, groqKey: 'gsk_KEY', ...overrides }
  const handlers = makeHandlers()
  mountUi(settings, true, handlers)
  return { settings, handlers }
}

beforeAll(() => {
  // happy-dom has no speech synthesis; the UI must cope with that.
  expect('speechSynthesis' in window).toBe(false)
})

describe('phone screen', () => {
  it('finds every element the screen code looks up in index.html', () => {
    // A renamed or deleted id fails on the phone with a blank screen, so every
    // selector ui.ts uses is checked against the real markup here.
    mount()
    const source = readFileSync(join(process.cwd(), 'src/ui.ts'), 'utf8')
    const ids = new Set<string>()
    for (const m of source.matchAll(/\$<[^>]*>\('#([\w-]+)'\)/g)) ids.add(m[1])
    for (const m of source.matchAll(/\$\('#([\w-]+)'\)/g)) ids.add(m[1])
    for (const m of source.matchAll(/getElementById\('([\w-]+)'\)/g)) ids.add(m[1])
    expect(ids.size).toBeGreaterThan(20)
    const missing = [...ids].filter((id) => !document.getElementById(id))
    expect(missing).toEqual([])
  })

  it('starts in the Vietnamese-only mode', () => {
    mount()
    expect(document.querySelector('#mode-vn')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector<HTMLElement>('#show-card')?.hidden).toBe(true)
    expect(document.querySelector('#mode-desc')?.textContent).toContain('베트남어로 들린 말만')
  })

  it('puts the phone mic first and switches with one tap', () => {
    const { handlers } = mount()
    expect(document.querySelector('#mic-phone')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#mic-glasses')?.getAttribute('aria-selected')).toBe('false')

    document.querySelector<HTMLButtonElement>('#mic-glasses')!.click()
    expect(handlers.onMicChange).toHaveBeenCalledWith('glasses')
    expect(document.querySelector('#mic-glasses')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#mic-note')?.textContent).toContain('안경 마이크')

    setMicSource('phone')
    expect(document.querySelector('#mic-phone')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#mic-note')?.textContent).toContain('휴대폰 마이크')
  })

  it('switches the listening scene with one tap', () => {
    const { handlers } = mount()
    expect(document.querySelector('#scene-talk')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#scene-note')?.textContent).toContain('앞사람')

    document.querySelector<HTMLButtonElement>('#scene-tv')!.click()
    expect(handlers.onScene).toHaveBeenCalledWith('broadcast')
    expect(document.querySelector('#scene-tv')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#scene-talk')?.getAttribute('aria-selected')).toBe('false')
    expect(document.querySelector('#scene-note')?.textContent).toContain('TV')

    document.querySelector<HTMLButtonElement>('#scene-talk')!.click()
    expect(handlers.onScene).toHaveBeenLastCalledWith('conversation')
    // Already selected: no second restart.
    const calls = handlers.onScene.mock.calls.length
    document.querySelector<HTMLButtonElement>('#scene-talk')!.click()
    expect(handlers.onScene.mock.calls.length).toBe(calls)
    setScene('broadcast')
    expect(document.querySelector('#scene-tv')?.getAttribute('aria-selected')).toBe('true')
  })

  it('shows both languages on the lens by default and lets the order be flipped', () => {
    const { handlers } = mount()
    expect(document.querySelector<HTMLInputElement>('#set-bilingual')!.checked).toBe(true)
    expect(document.querySelector('#order-vi-ko')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#lens-note')?.textContent).toContain('베트남어 원문이 먼저')

    document.querySelector<HTMLButtonElement>('#order-ko-vi')!.click()
    expect(handlers.onLens).toHaveBeenCalledWith(expect.objectContaining({ lensOrder: 'ko-vi' }))
    expect(document.querySelector('#order-ko-vi')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#lens-note')?.textContent).toContain('한국어 번역이 먼저')

    // Off: one Korean line only, and the order switch dims.
    document.querySelector<HTMLInputElement>('#set-bilingual')!.checked = false
    document.querySelector<HTMLInputElement>('#set-bilingual')!.dispatchEvent(new Event('change'))
    expect(handlers.onLens).toHaveBeenLastCalledWith(expect.objectContaining({ bilingualLens: false }))
    expect(document.querySelector('#order-seg')?.getAttribute('data-off')).toBe('true')
    expect(document.querySelector('#lens-note')?.textContent).toContain('한국어 번역만')
  })

  it('puts my own Korean on the lens with one tap', () => {
    const { handlers } = mount()
    const mine = document.querySelector<HTMLInputElement>('#set-mine')!
    expect(mine.checked).toBe(false)
    mine.checked = true
    mine.dispatchEvent(new Event('change'))
    expect(handlers.onLens).toHaveBeenCalledWith(expect.objectContaining({ showMineOnLens: true }))
    setLensOptions({ ...DEFAULT_SETTINGS, showMineOnLens: false })
    expect(mine.checked).toBe(false)
  })

  it('shows a live input meter so the mic can be checked visually', () => {
    mount()
    setMicLive(true)
    setMicLevel(900)
    const fill = document.querySelector<HTMLElement>('#meter-fill')!
    expect(parseFloat(fill.style.width)).toBeGreaterThan(20)
    expect(fill.dataset.level).toBe('loud')
    expect(document.querySelector('#mic-live')?.textContent).toContain('소리 들어옴')

    setMicLevel(0)
    expect(fill.style.width).toBe('0%')
    expect(document.querySelector('#mic-live')?.textContent).toBe('소리 없음')

    setMicLive(false)
    expect(document.querySelector('#mic-live')?.textContent).toBe('대기')
  })

  it('switches to the both-languages mode and reports it', () => {
    const { handlers } = mount()
    document.querySelector<HTMLButtonElement>('#mode-both')!.click()
    expect(handlers.onMode).toHaveBeenCalledWith('both')
    expect(document.querySelector<HTMLElement>('#show-card')?.hidden).toBe(false)
    expect(document.querySelector('#mode-desc')?.textContent).toContain('폰 화면에 크게')
  })

  it('saves the typed Groq key, engine, mic and toggles', () => {
    const { handlers } = mount()
    document.querySelector<HTMLInputElement>('#set-groq-key')!.value = ' gsk_NEW '
    document.querySelector<HTMLInputElement>('#set-groq-chat')!.value = 'llama-3.1-8b-instant'
    document.querySelector<HTMLSelectElement>('#set-engine')!.value = 'groq'
    document.querySelector<HTMLSelectElement>('#set-mic')!.value = 'phone'
    document.querySelector<HTMLSelectElement>('#set-sensitivity')!.value = 'normal'
    document.querySelector<HTMLInputElement>('#set-live')!.checked = false
    document.querySelector<HTMLInputElement>('#set-mine')!.checked = true
    document.querySelector<HTMLFormElement>('#settings-form')!.dispatchEvent(new Event('submit'))
    const saved = handlers.onSave.mock.calls[0][0] as Settings
    expect(saved.groqKey).toBe('gsk_NEW')
    expect(saved.engine).toBe('groq')
    expect(saved.groqChatModel).toBe('llama-3.1-8b-instant')
    expect(saved.micSource).toBe('phone')
    expect(saved.sensitivity).toBe('normal')
    expect(saved.livePreview).toBe(false)
    expect(saved.showMineOnLens).toBe(true)
    // The lens switches live outside the form; saving keeps what they show.
    expect(saved.bilingualLens).toBe(true)
    expect(saved.lensOrder).toBe('vi-ko')
    expect(saved.listenScene).toBe('conversation')
    expect(document.querySelector('#save-note')?.textContent).toContain('저장했습니다')
  })

  it('shows a translation model the key turned out to support', () => {
    const { handlers } = mount({ groqChatModel: 'llama-3.3-70b-versatile' })
    showGroqChatModel('llama-3.1-8b-instant')
    expect(document.querySelector<HTMLInputElement>('#set-groq-chat')!.value).toBe('llama-3.1-8b-instant')
    // Saving afterwards keeps the found model instead of the blocked one.
    document.querySelector<HTMLFormElement>('#settings-form')!.dispatchEvent(new Event('submit'))
    expect((handlers.onSave.mock.calls[0][0] as Settings).groqChatModel).toBe('llama-3.1-8b-instant')
  })

  it('shows the key field of the engine that is selected', () => {
    mount({ engine: 'deepgram', deepgramKey: 'dg_1' })
    const deepgramFields = document.querySelector<HTMLElement>('#deepgram-fields')!
    const groqFields = document.querySelector<HTMLElement>('#groq-fields')!
    const geminiFields = document.querySelector<HTMLElement>('#gemini-fields')!
    expect(deepgramFields.hidden).toBe(false)
    expect(groqFields.hidden).toBe(true)
    expect(geminiFields.hidden).toBe(true)
    expect(document.querySelector<HTMLInputElement>('#set-deepgram-key')!.value).toBe('dg_1')

    const select = document.querySelector<HTMLSelectElement>('#set-engine')!
    select.value = 'groq'
    select.dispatchEvent(new Event('change'))
    expect(deepgramFields.hidden).toBe(true)
    expect(groqFields.hidden).toBe(false)

    select.value = 'gemini'
    select.dispatchEvent(new Event('change'))
    expect(groqFields.hidden).toBe(true)
    expect(geminiFields.hidden).toBe(false)
    expect(document.querySelector<HTMLElement>('#gemini-live-fields')!.hidden).toBe(true)

    // 1.3.9: Gemini 4 Live shares the Gemini key, and adds its own note.
    select.value = 'gemini-live'
    select.dispatchEvent(new Event('change'))
    expect(geminiFields.hidden).toBe(false)
    expect(document.querySelector<HTMLElement>('#gemini-live-fields')!.hidden).toBe(false)
  })

  it('offers the live Deepgram engine first, marked as the quick one', () => {
    mount()
    const options = [...document.querySelectorAll<HTMLOptionElement>('#set-engine option')]
    expect(options.map((o) => o.value)).toEqual(['deepgram', 'gemini-live', 'groq', 'gemini'])
    expect(options[0].textContent).toBe('Deepgram 실시간 (0.5초·추천)')
    expect(options[1].textContent).toBe('Gemini 4 Live (실시간 통역)')
    expect(options[2].textContent).toBe('Groq (무료)')
  })

  it('saves the Gemini 4 Live engine and its model', () => {
    const { handlers } = mount({ engine: 'gemini-live' })
    expect(document.querySelector<HTMLSelectElement>('#set-engine')!.value).toBe('gemini-live')
    expect(document.querySelector<HTMLInputElement>('#set-gemini-live-model')!.value).toBe(
      DEFAULT_SETTINGS.geminiLiveModel,
    )
    document.querySelector<HTMLInputElement>('#set-gemini-live-model')!.value = 'gemini-4-live-translate-001'
    document.querySelector<HTMLFormElement>('#settings-form')!.dispatchEvent(new Event('submit'))
    const saved = handlers.onSave.mock.calls[0][0] as Settings
    expect(saved.engine).toBe('gemini-live')
    expect(saved.geminiLiveModel).toBe('gemini-4-live-translate-001')
  })

  it('saves the Deepgram key and model with the engine', () => {
    const { handlers } = mount()
    document.querySelector<HTMLSelectElement>('#set-engine')!.value = 'deepgram'
    document.querySelector<HTMLInputElement>('#set-deepgram-key')!.value = ' dg_NEW '
    document.querySelector<HTMLInputElement>('#set-deepgram-model')!.value = 'nova-2'
    document.querySelector<HTMLInputElement>('#set-groq-key')!.value = 'gsk_KEPT'
    document.querySelector<HTMLFormElement>('#settings-form')!.dispatchEvent(new Event('submit'))
    const saved = handlers.onSave.mock.calls[0][0] as Settings
    expect(saved.engine).toBe('deepgram')
    expect(saved.deepgramKey).toBe('dg_NEW')
    expect(saved.deepgramModel).toBe('nova-2')
    expect(saved.groqKey).toBe('gsk_KEPT')
  })

  it('checks the key with the engine it belongs to', () => {
    const { handlers } = mount()
    document.querySelector<HTMLInputElement>('#set-groq-key')!.value = 'gsk_1'
    document.querySelector<HTMLButtonElement>('#groq-check-btn')!.click()
    expect(handlers.onCheckKey).toHaveBeenCalledWith('gsk_1', 'groq', DEFAULT_SETTINGS.groqSttModel)

    document.querySelector<HTMLInputElement>('#set-key')!.value = 'AIza_1'
    document.querySelector<HTMLInputElement>('#set-model')!.value = 'gemini-2.5-flash'
    document.querySelector<HTMLButtonElement>('#check-btn')!.click()
    expect(handlers.onCheckKey).toHaveBeenCalledWith('AIza_1', 'gemini', 'gemini-2.5-flash')

    // 1.3.9: with Gemini 4 Live selected the same button checks the Live session.
    document.querySelector<HTMLSelectElement>('#set-engine')!.value = 'gemini-live'
    document.querySelector<HTMLInputElement>('#set-gemini-live-model')!.value = 'gemini-4-live-translate'
    document.querySelector<HTMLButtonElement>('#check-btn')!.click()
    expect(handlers.onCheckKey).toHaveBeenLastCalledWith(
      'AIza_1',
      'gemini-live',
      'gemini-4-live-translate',
    )

    document.querySelector<HTMLInputElement>('#set-deepgram-key')!.value = 'dg_1'
    document.querySelector<HTMLInputElement>('#set-deepgram-model')!.value = 'nova-3'
    document.querySelector<HTMLButtonElement>('#deepgram-check-btn')!.click()
    expect(handlers.onCheckKey).toHaveBeenCalledWith('dg_1', 'deepgram', 'nova-3')
  })

  it('asks before nothing: an empty key still reaches the check, which explains it', () => {
    const { handlers } = mount({ groqKey: '' })
    document.querySelector<HTMLInputElement>('#set-groq-key')!.value = ''
    document.querySelector<HTMLButtonElement>('#groq-check-btn')!.click()
    expect(handlers.onCheckKey).toHaveBeenCalledWith('', 'groq', DEFAULT_SETTINGS.groqSttModel)
  })

  it('shows each side in the log and marks what the lens skipped', () => {
    const { settings } = mount()
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    t.add('ko', '비싸요', 'Đắt quá')
    t.add('other', 'hello', '')
    renderConversation(t.view(), { ...settings, mode: 'both' })

    const bubbles = [...document.querySelectorAll('#log .bubble')]
    expect(bubbles).toHaveLength(3)
    expect(bubbles[0].className).toContain('them')
    expect(bubbles[0].querySelector('.main')?.textContent).toBe('얼마예요?')
    expect(bubbles[0].querySelector('.sub')?.textContent).toBe('Bao nhiêu tiền?')
    expect(bubbles[1].querySelector('.main')?.textContent).toBe('비싸요')
    expect(bubbles[1].querySelector('.sub')?.textContent).toBe('Đắt quá')
    expect(bubbles[2].className).toContain('ignored')
    expect(bubbles[2].querySelector('.sub')?.textContent).toBe('안경에 띄우지 않음')
  })

  it('marks a sentence that is still being translated', () => {
    const { settings } = mount()
    const t = new Transcript()
    t.setLive('u1', 'vi', 'Bao nhiêu', '얼마')
    renderConversation(t.view(), settings)
    const bubble = document.querySelector('#log .bubble')!
    expect(bubble.className).toContain('live')
    expect(bubble.querySelector('.who')?.textContent).toContain('번역 중')
  })

  it('puts my last Korean sentence in Vietnamese on the big card', () => {
    const { settings } = mount()
    const t = new Transcript()
    t.add('ko', '여기 얼마예요?', 'Cái này bao nhiêu tiền?')
    renderConversation(t.view(), { ...settings, mode: 'both' })
    expect(document.querySelector('#show-vi')?.textContent).toBe('Cái này bao nhiêu tiền?')
    expect(document.querySelector('#show-ko')?.textContent).toBe('여기 얼마예요?')
    expect(document.querySelector<HTMLButtonElement>('#speak-btn')?.disabled).toBe(false)

    document.querySelector<HTMLButtonElement>('#big-btn')!.click()
    expect(document.querySelector<HTMLElement>('#big-view')?.hidden).toBe(false)
    expect(document.querySelector('#big-text')?.textContent).toBe('Cái này bao nhiêu tiền?')
  })

  it('keeps the speak button off in Vietnamese-only mode', () => {
    const { settings } = mount()
    const t = new Transcript()
    t.add('ko', '고마워요', 'Cảm ơn')
    renderConversation(t.view(), { ...settings, mode: 'vnOnly' })
    expect(document.querySelector<HTMLButtonElement>('#speak-btn')?.disabled).toBe(true)
  })

  it('reflects status, pause and key-check results', () => {
    mount()
    setStatus('live', '듣는 중 · 베트남어만')
    expect(document.querySelector('#status')?.getAttribute('data-kind')).toBe('live')
    expect(document.querySelector('#status')?.textContent).toBe('듣는 중 · 베트남어만')

    setPauseButton('paused')
    expect(document.querySelector('#pause-btn')?.textContent).toBe('다시 시작')
    setPauseButton('running')
    expect(document.querySelector('#pause-btn')?.textContent).toBe('일시정지')
    setPauseButton('idle')
    expect(document.querySelector('#pause-btn')?.textContent).toBe('시작')

    showKeyCheck('Groq 키가 정상입니다', 'ok', 'groq')
    expect(document.querySelector('#groq-check-note')?.getAttribute('data-kind')).toBe('ok')
    showKeyCheck('Gemini 키가 정상입니다', 'ok', 'gemini')
    expect(document.querySelector('#check-note')?.getAttribute('data-kind')).toBe('ok')
    showKeyCheck('Deepgram 키가 정상입니다', 'ok', 'deepgram')
    expect(document.querySelector('#deepgram-check-note')?.getAttribute('data-kind')).toBe('ok')
    expect(document.querySelector('#deepgram-check-note')?.textContent).toBe('Deepgram 키가 정상입니다')

    setMode('both')
    expect(document.querySelector('#mode-both')?.getAttribute('aria-selected')).toBe('true')
  })

  it('opens the lens preview and mimics taps in the browser preview', () => {
    document.body.innerHTML = bodyHtml
    const handlers = makeHandlers()
    mountUi({ ...DEFAULT_SETTINGS, micSource: 'browser' }, false, handlers)
    expect(document.querySelector<HTMLElement>('#preview-note')?.hidden).toBe(false)
    expect(document.querySelector<HTMLDetailsElement>('#lens-box')?.open).toBe(true)
    expect(document.querySelector<HTMLSelectElement>('#set-mic')?.value).toBe('browser')
  })

  it('reads both sides aloud with two switches and a sound test', () => {
    const { handlers } = mount()
    const ko = document.querySelector<HTMLInputElement>('#set-tts-ko')!
    const vi = document.querySelector<HTMLInputElement>('#set-tts-vi')!
    const rate = document.querySelector<HTMLInputElement>('#set-tts-rate')!
    expect(ko.checked).toBe(false)
    expect(vi.checked).toBe(false)

    ko.checked = true
    ko.dispatchEvent(new Event('change'))
    expect(handlers.onTts).toHaveBeenCalledWith(expect.objectContaining({ ttsKo: true, ttsTarget: false }))

    vi.checked = true
    vi.dispatchEvent(new Event('change'))
    expect(handlers.onTts).toHaveBeenLastCalledWith(expect.objectContaining({ ttsKo: true, ttsTarget: true }))

    rate.value = '1.3'
    rate.dispatchEvent(new Event('change'))
    expect(handlers.onTts).toHaveBeenLastCalledWith(expect.objectContaining({ ttsRate: 1.3 }))

    // happy-dom has no speech engine, which disables the test buttons; the
    // wiring is what this checks, so re-enable them for the taps.
    document.querySelector<HTMLButtonElement>('#tts-test-ko')!.disabled = false
    document.querySelector<HTMLButtonElement>('#tts-test-vi')!.disabled = false
    document.querySelector<HTMLButtonElement>('#tts-test-ko')!.click()
    expect(handlers.onTtsTest).toHaveBeenCalledWith('ko')
    document.querySelector<HTMLButtonElement>('#tts-test-vi')!.click()
    expect(handlers.onTtsTest).toHaveBeenCalledWith('vi')

    setTtsOptions({ ...DEFAULT_SETTINGS, ttsKo: true, ttsTarget: false, ttsRate: 0.9 })
    expect(ko.checked).toBe(true)
    expect(vi.checked).toBe(false)
    expect(rate.value).toBe('0.9')
  })

  it('disables the sound test when the WebView has no speech synthesis', () => {
    mount()
    expect(document.querySelector<HTMLButtonElement>('#tts-test-ko')!.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('#tts-test-vi')!.disabled).toBe(true)
    expect(document.querySelector('#tts-test-note')?.textContent).toContain('이 화면에서는')
  })

  it('reports a sound test and the camera translation status', () => {
    mount()
    showTtsTest('한국어 음성으로 읽습니다.', 'ok')
    expect(document.querySelector('#tts-test-note')?.textContent).toContain('한국어 음성')
    expect(document.querySelector('#tts-test-note')?.getAttribute('data-kind')).toBe('ok')

    setPhotoStatus('번역 중…', 'busy')
    expect(document.querySelector('#photo-status')?.textContent).toBe('번역 중…')
    setPhotoStatus('Groq · 완료', 'ok')
    expect(document.querySelector('#photo-status')?.getAttribute('data-kind')).toBe('on')
    setPhotoStatus('키를 넣어 주세요', 'error')
    expect(document.querySelector('#photo-status')?.getAttribute('data-kind')).toBe('off')
  })

  it('shows a photo translation in Korean with the Vietnamese it read', () => {
    // The won note is covered on its own below; here the plain translation.
    mount({ showKrw: false })
    expect(document.querySelector<HTMLElement>('#photo-result')!.hidden).toBe(true)
    showPhotoResult('Phở bò — 50.000đ', '쌀국수 — 50,000동')
    expect(document.querySelector<HTMLElement>('#photo-result')!.hidden).toBe(false)
    expect(document.querySelector('#photo-ko')?.textContent).toBe('쌀국수 — 50,000동')
    expect(document.querySelector('#photo-vi')?.textContent).toBe('Phở bò — 50.000đ')
    showPhotoResult('', '메뉴를 읽지 못했습니다')
    expect(document.querySelector<HTMLElement>('#photo-vi')!.hidden).toBe(true)
  })

  it('opens the in-page camera from the photo button, not the camera app', () => {
    mount()
    const input = document.querySelector<HTMLInputElement>('#photo-input')!
    // The device camera app stays reachable from inside the camera box…
    expect(input.accept).toBe('image/*')
    expect(input.getAttribute('capture')).toBe('environment')
    const click = vi.spyOn(input, 'click')
    document.querySelector<HTMLButtonElement>('#photo-btn')!.click()
    // …but the main button never leaves the WebView. happy-dom has no
    // getUserMedia, so the card says which route does work instead.
    expect(click).not.toHaveBeenCalled()
    expect(document.querySelector<HTMLElement>('#photo-error')?.hidden).toBe(false)
    expect(document.querySelector('#photo-error')?.textContent).toContain('앨범에서 고르기')
    expect(document.querySelector('#photo-status')?.textContent).toContain('앨범')

    document.querySelector<HTMLButtonElement>('#camera-device')!.click()
    expect(click).toHaveBeenCalled()
  })

  it('keeps the camera preview box hidden until it is needed', () => {
    mount()
    expect(document.querySelector<HTMLElement>('#camera-box')!.hidden).toBe(true)
    const video = document.querySelector<HTMLVideoElement>('#camera-video')!
    expect(video.hasAttribute('playsinline')).toBe(true)
    expect(video.hasAttribute('autoplay')).toBe(true)
    expect(document.querySelector('#camera-shot')?.textContent).toContain('찰칵')
    expect(document.querySelector('#camera-close')?.textContent).toBe('닫기')
  })

  it('offers a second, capture-free input so the album never leaves the WebView', () => {
    mount()
    const album = document.querySelector<HTMLInputElement>('#album-input')!
    expect(album.accept).toBe('image/*')
    // No capture: this one opens the gallery, which cannot restart the WebView.
    expect(album.getAttribute('capture')).toBeNull()
    const click = vi.spyOn(album, 'click')
    document.querySelector<HTMLButtonElement>('#album-btn')!.click()
    expect(click).toHaveBeenCalled()
    expect(document.querySelector('#album-btn')?.textContent).toContain('앨범')
  })

  it('shows the exact reason a photo failed, not just a pill', () => {
    mount()
    showPhotoResult('Phở bò', '쌀국수')
    expect(document.querySelector<HTMLElement>('#photo-result')!.hidden).toBe(false)
    showPhotoError('Groq: 이 사진 번역 모델을 쓸 수 없습니다 (HTTP 404: model_not_found)')
    const box = document.querySelector<HTMLElement>('#photo-error')!
    expect(box.hidden).toBe(false)
    expect(box.textContent).toContain('HTTP 404')
    expect(box.textContent).toContain('model_not_found')
    // A stale result must not sit next to the failure.
    expect(document.querySelector<HTMLElement>('#photo-result')!.hidden).toBe(true)
    showPhotoResult('Phở bò', '쌀국수')
    expect(box.hidden).toBe(true)
  })

  it('offers every language in one dropdown at the top, Vietnamese selected', () => {
    mount()
    const select = document.querySelector<HTMLSelectElement>('#set-target')!
    const values = [...select.querySelectorAll('option')].map((o) => o.value)
    expect(values).toEqual(LANGUAGES.map((l) => l.code))
    expect(select.value).toBe('vi')
    expect(select.querySelector('optgroup')?.label).toBe('자동')
    expect(document.querySelector('#target-pill')?.textContent).toContain('베트남어')
    expect(select.querySelector<HTMLOptionElement>('option[value="auto"]')?.textContent).toContain(
      '자동 감지',
    )
  })

  it('switches the whole screen to the chosen language with one change', () => {
    const { handlers } = mount()
    const select = document.querySelector<HTMLSelectElement>('#set-target')!
    select.value = 'de'
    select.dispatchEvent(new Event('change'))
    expect(handlers.onTarget).toHaveBeenCalledWith('de')
    expect(document.querySelector('#target-pill')?.textContent).toContain('독일어')
    expect(document.querySelector('#target-note')?.textContent).toContain('독일어')
    expect(document.querySelector('#tts-ko-label')?.textContent).toContain('독일어')
    expect(document.querySelector('#tts-target-label')?.textContent).toContain('독일어')
    expect(document.querySelector('#tts-test-vi')?.textContent).toContain('독일어')
    expect(document.querySelector('#show-title')?.textContent).toContain('독일어')
    expect(document.querySelector('#order-vi-ko-label')?.textContent).toContain('독일어')
    expect(document.querySelector('#mode-desc')?.textContent).toContain('독일어')
    // A Latin script may go on the lens, so the order switch stays usable.
    expect(document.querySelector('#order-seg')?.getAttribute('data-off')).toBe('false')
    expect(document.querySelector('#lens-note')?.textContent).toContain('독일어 원문이 먼저')
    // Picking the same language again is not a restart.
    const calls = handlers.onTarget.mock.calls.length
    select.dispatchEvent(new Event('change'))
    expect(handlers.onTarget.mock.calls.length).toBe(calls)
  })

  it('tells the wearer the lens will carry Korean only for a script it lacks', () => {
    mount()
    setTarget('ru')
    expect(document.querySelector('#lens-note')?.textContent).toContain('한국어 번역만')
    expect(document.querySelector('#lens-note')?.textContent).toContain('러시아어')
    expect(document.querySelector('#order-seg')?.getAttribute('data-off')).toBe('true')
    // Vietnamese is lens-safe, so both lines come back.
    setLensOptions({ ...DEFAULT_SETTINGS, targetLang: 'vi' })
    expect(document.querySelector('#order-seg')?.getAttribute('data-off')).toBe('false')
  })

  it('switches the lens between 4 lines and 9 lines in one tap', () => {
    const { handlers } = mount()
    expect(document.querySelector('#density-compact')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#density-full')?.getAttribute('aria-selected')).toBe('false')
    expect(document.querySelector('#density-note')?.textContent).toContain('4줄이 보입니다')

    document.querySelector<HTMLButtonElement>('#density-full')!.click()
    expect(handlers.onDisplay).toHaveBeenCalledWith(expect.objectContaining({ lensDensity: 'full' }))
    expect(document.querySelector('#density-full')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('#density-note')?.textContent).toContain('9줄이 보입니다')

    document.querySelector<HTMLButtonElement>('#density-compact')!.click()
    expect(handlers.onDisplay).toHaveBeenLastCalledWith(
      expect.objectContaining({ lensDensity: 'compact' }),
    )
    // Picking the one already on is not a repaint.
    const calls = handlers.onDisplay.mock.calls.length
    document.querySelector<HTMLButtonElement>('#density-compact')!.click()
    expect(handlers.onDisplay.mock.calls.length).toBe(calls)
  })

  it('switches replies, won conversion and the 10-second lens clear', () => {
    const { handlers } = mount()
    const replies = document.querySelector<HTMLInputElement>('#set-replies')!
    const krw = document.querySelector<HTMLInputElement>('#set-krw')!
    const clear = document.querySelector<HTMLInputElement>('#set-autoclear')!
    expect(replies.checked).toBe(false)
    expect(krw.checked).toBe(true)
    expect(clear.checked).toBe(true)

    replies.checked = true
    replies.dispatchEvent(new Event('change'))
    expect(handlers.onDisplay).toHaveBeenCalledWith(expect.objectContaining({ showReplies: true }))

    krw.checked = false
    krw.dispatchEvent(new Event('change'))
    expect(handlers.onDisplay).toHaveBeenLastCalledWith(expect.objectContaining({ showKrw: false }))

    clear.checked = false
    clear.dispatchEvent(new Event('change'))
    expect(handlers.onDisplay).toHaveBeenLastCalledWith(expect.objectContaining({ autoClearSec: 0 }))
    clear.checked = true
    clear.dispatchEvent(new Event('change'))
    expect(handlers.onDisplay).toHaveBeenLastCalledWith(expect.objectContaining({ autoClearSec: 10 }))

    setDisplayOptions({ ...DEFAULT_SETTINGS, showReplies: false, autoClearSec: 0, lensDensity: 'full' })
    expect(replies.checked).toBe(false)
    expect(clear.checked).toBe(false)
    expect(document.querySelector('#density-full')?.getAttribute('aria-selected')).toBe('true')
  })

  it('shows two suggested replies under the sentence, with 한글 발음 and meaning', () => {
    const { settings } = mount()
    const t = new Transcript()
    const u = t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')!
    t.setReplies(u.id, [
      { text: 'Cảm ơn', pron: '깜 언', meaning: '고마워요' },
      { text: 'Đắt quá', pron: '닷 꽈', meaning: '너무 비싸요' },
    ])
    renderConversation(t.view(), { ...settings, showReplies: true })
    const replies = document.querySelectorAll('#log .bubble .reply')
    expect(replies).toHaveLength(2)
    expect(replies[0].querySelector('.reply-text')?.textContent).toBe('Cảm ơn')
    expect(replies[0].querySelector('.reply-pron')?.textContent).toBe('깜 언')
    expect(replies[0].querySelector('.reply-meaning')?.textContent).toBe('고마워요')

    // Off: the same conversation carries no reply block.
    renderConversation(t.view(), { ...settings, showReplies: false })
    expect(document.querySelectorAll('#log .bubble .reply')).toHaveLength(0)
  })

  it('puts the won figure beside a price on the phone, not on the original line', () => {
    const { settings } = mount()
    const t = new Transcript()
    t.add('vi', '35만 동', '쌀국수 35만 동')
    renderConversation(t.view(), { ...settings, showKrw: true })
    const bubble = document.querySelector('#log .bubble')!
    expect(bubble.querySelector('.main')?.textContent).toBe('쌀국수 35만 동 (약 1.8만 원)')
    expect(bubble.querySelector('.sub')?.textContent).toBe('35만 동')

    renderConversation(t.view(), { ...settings, showKrw: false })
    expect(document.querySelector('#log .bubble .main')?.textContent).toBe('쌀국수 35만 동')
  })

  it('adds the won figure to a photo translation too', () => {
    mount()
    showPhotoResult('Phở bò — 50.000đ', '쌀국수 — 50,000동')
    expect(document.querySelector('#photo-ko')?.textContent).toBe('쌀국수 — 50,000동 (약 2,500원)')
    setDisplayOptions({ ...DEFAULT_SETTINGS, showKrw: false })
    showPhotoResult('Phở bò — 50.000đ', '쌀국수 — 50,000동')
    expect(document.querySelector('#photo-ko')?.textContent).toBe('쌀국수 — 50,000동')
  })

  it('orients the speaker for the reply language in the note', () => {
    mount()
    expect(document.querySelector('#reply-help')?.textContent).toContain('베트남어')
    expect(document.querySelector('#krw-note')?.textContent).toContain('1,000동 ≈ 50.5원')
    setTarget('ja')
    expect(document.querySelector('#reply-help')?.textContent).toContain('일본어')
  })

  it('fills the summary card from a short summary', () => {
    mount()
    expect(document.querySelector<HTMLElement>('#summary-card')!.hidden).toBe(true)
    setSummaryBusy(true)
    expect(document.querySelector('#summary-btn')?.textContent).toContain('요약 중')
    showSummary(['쌀국수 2그릇 7만 동', '12시에 다시 오기'])
    expect(document.querySelector<HTMLElement>('#summary-card')!.hidden).toBe(false)
    expect(document.querySelector('#summary-text')?.textContent).toBe(
      '쌀국수 2그릇 7만 동\n12시에 다시 오기',
    )
    expect(document.querySelector<HTMLButtonElement>('#summary-btn')!.disabled).toBe(false)
    expect(document.querySelector<HTMLButtonElement>('#summary-lens-btn')!.disabled).toBe(false)

    showSummary([])
    expect(document.querySelector('#summary-text')?.textContent).toContain('정리할 내용이 없습니다')
    showSummaryError('요약: Groq API 키를 확인하세요.')
    expect(document.querySelector('#summary-text')?.getAttribute('data-kind')).toBe('error')
    expect(document.querySelector('#summary-text')?.textContent).toContain('API 키')
  })

  it('asks for a summary and offers to put it on the lens', () => {
    const { handlers } = mount()
    document.querySelector<HTMLButtonElement>('#summary-btn')!.click()
    expect(handlers.onSummary).toHaveBeenCalled()
    document.querySelector<HTMLButtonElement>('#summary-lens-btn')!.click()
    expect(handlers.onSummaryLens).toHaveBeenCalled()
  })

  it('copies the conversation from the 복사 button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const { settings } = mount()
    const t = new Transcript()
    t.add('vi', 'Bao nhiêu tiền?', '얼마예요?')
    t.add('ko', '여기 얼마예요?', 'Cái này bao nhiêu tiền?')
    renderConversation(t.view(), settings)

    document.querySelector<HTMLButtonElement>('#copy-btn')!.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('상대: 얼마예요?')
    expect(copied).toContain('나: 여기 얼마예요?')
    expect(document.querySelector('#copy-note')?.textContent).toContain('복사했습니다')
  })

  it('says there is nothing to copy when the log is empty', async () => {
    mount()
    document.querySelector<HTMLButtonElement>('#copy-btn')!.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(document.querySelector('#copy-note')?.textContent).toContain('복사할 대화가 없습니다')
  })

  it('reports a failed reply request in the 대화 card', () => {
    mount()
    showReplyNote('추천 답장은 Groq 또는 Gemini 키가 있어야 만들 수 있습니다.', 'error')
    const note = document.querySelector<HTMLElement>('#reply-note')!
    expect(note.hidden).toBe(false)
    expect(note.textContent).toContain('Groq')
    expect(note.getAttribute('data-kind')).toBe('error')
    showReplyNote('')
    expect(note.hidden).toBe(true)
  })
})

describe('1.3.6: relay button, voice stop and rate refresh', () => {
  it('hides 📡 until an address and a token are saved', () => {
    mount()
    expect(document.querySelector<HTMLButtonElement>('#relay-btn')!.hidden).toBe(true)

    document.body.innerHTML = bodyHtml
    const handlers = makeHandlers()
    mountUi({ ...DEFAULT_SETTINGS, relayUrl: 'https://txdenton.vercel.app' }, true, handlers)
    expect(document.querySelector<HTMLButtonElement>('#relay-btn')!.hidden).toBe(true)

    document.body.innerHTML = bodyHtml
    mountUi(
      { ...DEFAULT_SETTINGS, relayUrl: 'https://txdenton.vercel.app', relayToken: '123456' },
      true,
      handlers,
    )
    expect(document.querySelector<HTMLButtonElement>('#relay-btn')!.hidden).toBe(false)
  })

  it('opens and closes the 2-minute window with the same button', () => {
    const { handlers } = mount({ relayUrl: 'https://txdenton.vercel.app', relayToken: '123456' })
    const btn = document.querySelector<HTMLButtonElement>('#relay-btn')!
    btn.click()
    expect(handlers.onRelay).toHaveBeenCalledWith(true)

    setRelayWaiting(true, 119_000)
    expect(btn.textContent).toContain('중계 대기 중')
    expect(btn.textContent).toContain('1:59')
    btn.click()
    expect(handlers.onRelay).toHaveBeenCalledWith(false)

    setRelayWaiting(false)
    expect(btn.textContent).toContain('잠금없이 사진 받기')
    expect(btn.dataset.on).toBe('false')
  })

  it('shows the relay wait note and its result', () => {
    mount({ relayUrl: 'https://txdenton.vercel.app', relayToken: '123456' })
    const note = document.querySelector<HTMLElement>('#relay-note')!
    expect(note.hidden).toBe(true)
    setRelayNote('중계로 사진이 왔습니다. 번역합니다.', 'busy')
    expect(note.hidden).toBe(false)
    expect(note.textContent).toContain('번역합니다')
    setRelayNote('')
    expect(note.hidden).toBe(true)
    // The button's own note is the one cleared when the window closes.
    setRelayNote('대기 끝', 'ok')
    setRelayWaiting(false)
    expect(note.hidden).toBe(true)
  })

  it('checks the relay address and token from the settings form', () => {
    const { handlers } = mount()
    document.querySelector<HTMLInputElement>('#set-relay-url')!.value = 'txdenton.vercel.app'
    document.querySelector<HTMLInputElement>('#set-relay-token')!.value = 'abcdef'
    document.querySelector<HTMLButtonElement>('#relay-check-btn')!.click()
    expect(handlers.onRelayCheck).toHaveBeenCalledWith('txdenton.vercel.app', 'abcdef')

    showRelayCheck('중계 서버 연결됨 · KV 저장소', 'ok')
    const note = document.querySelector<HTMLElement>('#relay-check-note')!
    expect(note.textContent).toContain('KV')
    expect(note.dataset.kind).toBe('ok')
  })

  it('makes a 32-character token and saves it at once', () => {
    const { handlers } = mount()
    document.querySelector<HTMLButtonElement>('#relay-token-gen')!.click()
    const token = document.querySelector<HTMLInputElement>('#set-relay-token')!.value
    expect(token).toMatch(/^[0-9a-f]{32}$/)
    expect(handlers.onSave).toHaveBeenCalledWith(expect.objectContaining({ relayToken: token }))
    expect(document.querySelector('#relay-check-note')?.textContent).toContain('토큰을 만들었습니다')
  })

  it('saves the relay address, token and webhook with the form', () => {
    const { handlers } = mount()
    document.querySelector<HTMLInputElement>('#set-relay-url')!.value = 'https://txdenton.vercel.app'
    document.querySelector<HTMLInputElement>('#set-relay-token')!.value = 'abcdef'
    document.querySelector<HTMLInputElement>('#set-tts-webhook')!.value = 'https://trigger.macrodroid.com/a/b'
    document.querySelector<HTMLFormElement>('#settings-form')!.dispatchEvent(new Event('submit'))
    expect(handlers.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        relayUrl: 'https://txdenton.vercel.app',
        relayToken: 'abcdef',
        ttsWebhookUrl: 'https://trigger.macrodroid.com/a/b',
      }),
    )
    // The relay button appears on the same save, not after a restart.
    expect(document.querySelector<HTMLButtonElement>('#relay-btn')!.hidden).toBe(false)
  })

  it('lets ⏹ 정지 cut a line the phone is reading', () => {
    const { handlers } = mount({ ttsWebhookUrl: 'https://trigger.macrodroid.com/a/b' })
    const stop = document.querySelector<HTMLButtonElement>('#tts-stop-btn')!
    // A saved webhook alone makes 정지 usable: MacroDroid never reports its end.
    expect(stop.disabled).toBe(false)
    stop.click()
    expect(handlers.onStopVoice).toHaveBeenCalledTimes(1)
    expect(document.querySelector('#tts-webhook-note')?.textContent).toContain('MacroDroid')
  })

  it('keeps 정지 off when no voice can be made at all', () => {
    mount()
    expect(document.querySelector<HTMLButtonElement>('#tts-stop-btn')!.disabled).toBe(true)
    setVoiceReading(false)
    expect(document.querySelector<HTMLButtonElement>('#tts-stop-btn')!.disabled).toBe(true)
  })

  it('turns 정지 on while this screen reads a line', () => {
    mount()
    setVoiceReading(true)
    expect(document.querySelector<HTMLButtonElement>('#tts-stop-btn')!.disabled).toBe(false)
    setVoiceReading(false)
    expect(document.querySelector<HTMLButtonElement>('#tts-stop-btn')!.disabled).toBe(true)
  })

  it('asks for today\u2019s rates from the 대화 card and reports the answer', () => {
    const { handlers } = mount()
    document.querySelector<HTMLButtonElement>('#rates-refresh-btn')!.click()
    expect(handlers.onRatesRefresh).toHaveBeenCalledTimes(1)

    showRatesNote('실시간 환율을 받았습니다 · 1,000동 ≈ 50.9원', 'ok')
    const note = document.querySelector<HTMLElement>('#rates-note')!
    expect(note.textContent).toContain('실시간 환율')
    expect(note.dataset.kind).toBe('ok')

    showRatesNote('실시간 환율을 받지 못했습니다', 'error')
    expect(note.dataset.kind).toBe('error')
  })

  it('draws the rate note from the live table once it arrives', () => {
    mount()
    const note = () => document.querySelector('#krw-note')!.textContent ?? ''
    expect(note()).toContain('2026년 기준')
    applyRates(parseRates(LIVE_PAYLOAD)!)
    refreshRateNote()
    expect(note()).toContain('실시간 환율 적용')
    resetRates()
  })
})

describe('1.3.7: a saved MacroDroid webhook is a voice in the Even WebView', () => {
  const WEBHOOK = 'https://trigger.macrodroid.com/a/b'
  const soundKo = () => document.querySelector<HTMLButtonElement>('#tts-test-ko')!
  const soundVi = () => document.querySelector<HTMLButtonElement>('#tts-test-vi')!
  const speakBtn = () => document.querySelector<HTMLButtonElement>('#speak-btn')!
  const testNote = () => document.querySelector('#tts-test-note')!.textContent ?? ''
  const voiceNote = () => document.querySelector('#tts-note')!.textContent ?? ''

  it('unlocks the sound tests and 🔊 다시 읽기 at boot, with the webhook wording', () => {
    // happy-dom has no speech synthesis, as the Even WebView does not.
    mount({ ttsWebhookUrl: WEBHOOK })
    expect(soundKo().disabled).toBe(false)
    expect(soundVi().disabled).toBe(false)
    expect(speakBtn().hidden).toBe(false)
    expect(testNote()).toContain('MacroDroid 웹훅으로 이어폰/스피커에 읽어 줍니다.')
    expect(testNote()).not.toContain('이 화면에서는')
    expect(voiceNote()).not.toContain('이 화면에서는')
  })

  it('keeps them locked with no webhook and no speech engine', () => {
    mount()
    expect(soundKo().disabled).toBe(true)
    expect(soundVi().disabled).toBe(true)
    expect(speakBtn().hidden).toBe(true)
    expect(testNote()).toContain('이 화면에서는')
    expect(voiceNote()).toContain('이 화면에서는')
  })

  it('unlocks on the same Save that stores the webhook, and locks when it is cleared', () => {
    const { handlers } = mount()
    expect(soundKo().disabled).toBe(true)
    const input = document.querySelector<HTMLInputElement>('#set-tts-webhook')!
    const form = document.querySelector<HTMLFormElement>('#settings-form')!

    input.value = WEBHOOK
    form.dispatchEvent(new Event('submit'))
    expect(handlers.onSave).toHaveBeenCalledWith(
      expect.objectContaining({ ttsWebhookUrl: WEBHOOK }),
    )
    // No restart: the tap works as soon as the form is saved.
    expect(soundKo().disabled).toBe(false)
    expect(soundVi().disabled).toBe(false)
    expect(speakBtn().hidden).toBe(false)

    input.value = ''
    form.dispatchEvent(new Event('submit'))
    expect(soundKo().disabled).toBe(true)
    expect(soundVi().disabled).toBe(true)
    expect(speakBtn().hidden).toBe(true)
    expect(testNote()).toContain('이 화면에서는')
  })
})
