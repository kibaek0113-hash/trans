// @vitest-environment happy-dom
// Loads the real index.html and drives the phone screen without a browser, so a
// broken element id or a missing handler fails here instead of on the phone.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '../src/settings'
import { Transcript } from '../src/transcript'
import { mountUi, renderConversation, setMode, setPauseButton, setStatus, showKeyCheck } from '../src/ui'

const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
const bodyHtml = html
  .slice(html.indexOf('<body>') + 6, html.indexOf('</body>'))
  .replace(/<script[\s\S]*?<\/script>/g, '')

function mount(overrides: Partial<Settings> = {}) {
  document.body.innerHTML = bodyHtml
  const settings: Settings = { ...DEFAULT_SETTINGS, geminiKey: 'KEY', ...overrides }
  const handlers = {
    onSave: vi.fn(),
    onMode: vi.fn(),
    onTogglePause: vi.fn(),
    onClear: vi.fn(),
    onSpeak: vi.fn(),
    onCheckKey: vi.fn(),
  }
  mountUi(settings, true, handlers)
  return { settings, handlers }
}

beforeAll(() => {
  // happy-dom has no speech synthesis; the UI must cope with that.
  expect('speechSynthesis' in window).toBe(false)
})

describe('phone screen', () => {
  it('starts in the Vietnamese-only mode', () => {
    mount()
    expect(document.querySelector('#mode-vn')?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector<HTMLElement>('#show-card')?.hidden).toBe(true)
    expect(document.querySelector('#mode-desc')?.textContent).toContain('베트남어로 들린 말만')
  })

  it('switches to the both-languages mode and reports it', () => {
    const { handlers } = mount()
    document.querySelector<HTMLButtonElement>('#mode-both')!.click()
    expect(handlers.onMode).toHaveBeenCalledWith('both')
    expect(document.querySelector<HTMLElement>('#show-card')?.hidden).toBe(false)
    expect(document.querySelector('#mode-desc')?.textContent).toContain('폰 화면에 크게')
  })

  it('saves the typed key, model and toggles', () => {
    const { handlers } = mount()
    document.querySelector<HTMLInputElement>('#set-key')!.value = ' NEW-KEY '
    document.querySelector<HTMLInputElement>('#set-model')!.value = 'gemini-2.5-flash'
    document.querySelector<HTMLInputElement>('#set-mine')!.checked = true
    document.querySelector<HTMLInputElement>('#set-speak')!.checked = false
    document.querySelector<HTMLFormElement>('#settings-form')!.dispatchEvent(new Event('submit'))
    const saved = handlers.onSave.mock.calls[0][0] as Settings
    expect(saved.geminiKey).toBe('NEW-KEY')
    expect(saved.geminiModel).toBe('gemini-2.5-flash')
    expect(saved.showMineOnLens).toBe(true)
    expect(saved.autoSpeak).toBe(false)
    expect(document.querySelector('#save-note')?.textContent).toContain('저장했습니다')
  })

  it('sends the key check with the current model', () => {
    const { handlers } = mount()
    document.querySelector<HTMLInputElement>('#set-key')!.value = 'K'
    document.querySelector<HTMLInputElement>('#set-model')!.value = 'gemini-2.5-flash'
    document.querySelector<HTMLButtonElement>('#check-btn')!.click()
    expect(handlers.onCheckKey).toHaveBeenCalledWith('K', 'gemini-2.5-flash')
  })

  it('asks before nothing: an empty key still reaches the check, which explains it', () => {
    const { handlers } = mount()
    document.querySelector<HTMLInputElement>('#set-key')!.value = ''
    document.querySelector<HTMLButtonElement>('#check-btn')!.click()
    expect(handlers.onCheckKey).toHaveBeenCalledWith('', DEFAULT_SETTINGS.geminiModel)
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

    showKeyCheck('키가 정상입니다', 'ok')
    expect(document.querySelector('#check-note')?.getAttribute('data-kind')).toBe('ok')

    setMode('both')
    expect(document.querySelector('#mode-both')?.getAttribute('aria-selected')).toBe('true')
  })

  it('opens the lens preview and mimics taps in the browser preview', () => {
    document.body.innerHTML = bodyHtml
    const handlers = {
      onSave: vi.fn(),
      onMode: vi.fn(),
      onTogglePause: vi.fn(),
      onClear: vi.fn(),
      onSpeak: vi.fn(),
      onCheckKey: vi.fn(),
    }
    mountUi({ ...DEFAULT_SETTINGS, micSource: 'browser' }, false, handlers)
    expect(document.querySelector<HTMLElement>('#preview-note')?.hidden).toBe(false)
    expect(document.querySelector<HTMLDetailsElement>('#lens-box')?.open).toBe(true)
    expect(document.querySelector<HTMLSelectElement>('#set-mic')?.value).toBe('browser')
  })
})
