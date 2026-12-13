// Thin layer over the Even Hub SDK bridge.
// Inside the Even app it talks to the real glasses. In a normal browser (for
// development and for the phone-only preview) it falls back to a preview: the
// lens is drawn on the page and the computer's microphone stands in for the
// glasses mic.

import {
  AudioInputSource,
  CreateStartUpPageContainer,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import { SAMPLE_RATE } from './vad'
import type { MicSource } from './settings'

export const LENS_W = 576
export const LENS_H = 288
export const LINE_H = 27
export const PAD = 4
export const STATUS_H = 34

export const STATUS_ID = 1
export const STATUS_NAME = 'status'
export const BODY_ID = 2
export const BODY_NAME = 'body'

/** Lines the body can hold when it uses the whole area under the status bar. */
export const LENS_LINES_MAX = Math.floor((LENS_H - STATUS_H - 2 * PAD) / LINE_H)

export type GlassesInput =
  | 'tap'
  | 'doubleTap'
  | 'scrollUp'
  | 'scrollDown'
  | 'foregroundExit'
  | 'foregroundEnter'

/** Result of opening a microphone, including which route actually works. */
export interface MicStart {
  ok: boolean
  /** 'bridge' = the Even app delivers audio; 'browser' = WebView getUserMedia. */
  via: 'bridge' | 'browser'
  /** Human-readable reason when ok is false. */
  error?: string
}

export interface Glasses {
  readonly isReal: boolean
  getItem(key: string): Promise<string>
  setItem(key: string, value: string): Promise<void>
  createPage(status: string, body: string, lines?: number): Promise<boolean>
  setStatus(text: string): Promise<void>
  setBody(text: string): Promise<void>
  startMic(source: MicSource): Promise<MicStart>
  stopMic(): Promise<void>
  onAudio(cb: (pcm: Uint8Array) => void): void
  onInput(cb: (input: GlassesInput) => void): void
  exit(): Promise<void>
}

/**
 * Body area: below the one-line status bar.
 *
 * 1.3.8: `lines` is the height of the body in lines — the G2 only scrolls a
 * `TextContainer` whose content overflows it, so a short lens (4 lines) makes
 * the same recent transcript scrollable inside a smaller window instead of
 * filling the whole lens. Omitted: the whole area (9 lines).
 */
export function bodyGeometry(lines = LENS_LINES_MAX) {
  const want = Number.isFinite(lines) ? Math.max(1, Math.floor(lines)) : LENS_LINES_MAX
  const maxLines = Math.min(want, LENS_LINES_MAX)
  return {
    y: STATUS_H,
    width: LENS_W,
    height: maxLines * LINE_H + 2 * PAD,
    maxWidth: LENS_W - 2 * PAD - 8,
    maxLines,
  }
}

/** Hosts may hand audio over as Uint8Array, number[] or base64 — normalise it. */
export function toPcmBytes(raw: unknown): Uint8Array | null {
  if (!raw) return null
  if (raw instanceof Uint8Array) return raw
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (Array.isArray(raw)) {
    return Uint8Array.from(raw as number[])
  }
  if (typeof raw === 'string') {
    try {
      const bin = atob(raw)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
      return out
    } catch {
      return null
    }
  }
  const obj = raw as { length?: number }
  if (typeof obj.length === 'number') {
    const out = new Uint8Array(obj.length)
    for (let i = 0; i < obj.length; i++) out[i] = (raw as Record<number, number>)[i] ?? 0
    return out
  }
  return null
}

// The SDK can break the BLE link if calls overlap, and a call can hang. Every
// call goes through one queue with a timeout.
function makeQueue() {
  let chain: Promise<unknown> = Promise.resolve()
  return function serial<T>(label: string, fn: () => Promise<T>, ms = 4000): Promise<T> {
    const run = chain.then(() =>
      Promise.race([
        fn(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
      ]),
    )
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}

function pageLayout(status: string, body: string, lines = LENS_LINES_MAX) {
  const g = bodyGeometry(lines)
  return {
    containerTotalNum: 2,
    textObject: [
      new TextContainerProperty({
        xPosition: 0,
        yPosition: 0,
        width: LENS_W,
        height: STATUS_H,
        borderWidth: 0,
        paddingLength: PAD,
        containerID: STATUS_ID,
        containerName: STATUS_NAME,
        content: status,
        textColor: 2,
        isEventCapture: 0,
      }),
      new TextContainerProperty({
        xPosition: 0,
        yPosition: g.y,
        width: LENS_W,
        height: g.height,
        borderWidth: 0,
        paddingLength: PAD,
        containerID: BODY_ID,
        containerName: BODY_NAME,
        content: body,
        // Taps land here so the wearer can pause/resume with the temple.
        isEventCapture: 1,
      }),
    ],
  }
}

function classify(eventType: OsEventTypeList | undefined, present: boolean): GlassesInput | null {
  if (!present) return null
  // 1.3.8: a temple swipe arrives as a SCROLL boundary event on the text
  // container (or as a system event). The firmware scrolls the overflowing
  // body itself; the app only learns that the wearer is reading (main.ts
  // restarts the clock that blanks the lens).
  if (eventType === OsEventTypeList.SCROLL_TOP_EVENT) return 'scrollUp'
  if (eventType === OsEventTypeList.SCROLL_BOTTOM_EVENT) return 'scrollDown'
  // On hardware a plain tap can arrive with eventType undefined (CLICK_EVENT = 0).
  if (eventType === undefined || eventType === OsEventTypeList.CLICK_EVENT) return 'tap'
  if (eventType === OsEventTypeList.DOUBLE_CLICK_EVENT) return 'doubleTap'
  if (eventType === OsEventTypeList.FOREGROUND_EXIT_EVENT) return 'foregroundExit'
  if (eventType === OsEventTypeList.FOREGROUND_ENTER_EVENT) return 'foregroundEnter'
  return null
}

/** The same mapping, named for tests. */
export const classifyInput = classify

export class RealGlasses implements Glasses {
  readonly isReal = true
  private serial = makeQueue()
  private audioCbs: ((pcm: Uint8Array) => void)[] = []
  private inputCbs: ((i: GlassesInput) => void)[] = []
  private created = false

  /** When the host last handed us audio, to detect a silently dead mic. */
  private audioAt = 0
  /** True while the WebView's own microphone is filling in for the bridge. */
  private browserMic = false
  private stopBrowser: (() => void) | null = null
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  private lastError = ''

  constructor(private bridge: EvenAppBridge) {
    bridge.onEvenHubEvent((event) => {
      const raw = event.audioEvent?.audioPcm
      if (raw) {
        const pcm = toPcmBytes(raw)
        if (!pcm || !pcm.length) return
        this.audioAt = Date.now()
        // The WebView mic already provides audio; do not double-feed the stream.
        if (this.browserMic) return
        for (const cb of this.audioCbs) cb(pcm)
        return
      }
      const input =
        classify(event.textEvent?.eventType, !!event.textEvent) ??
        classify(event.sysEvent?.eventType, !!event.sysEvent) ??
        classify(event.listEvent?.eventType, !!event.listEvent)
      if (input) for (const cb of this.inputCbs) cb(input)
    })
  }

  async getItem(key: string) {
    try {
      return (await this.bridge.getLocalStorage(key)) ?? ''
    } catch {
      return ''
    }
  }

  async setItem(key: string, value: string) {
    await this.bridge.setLocalStorage(key, value)
  }

  async createPage(status: string, body: string, lines = LENS_LINES_MAX) {
    const layout = pageLayout(status, body, lines)
    if (this.created) {
      return this.serial('rebuild', () => this.bridge.rebuildPageContainer(new RebuildPageContainer(layout)))
    }
    const res = await this.serial('create', () =>
      this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(layout)),
    )
    this.created = res === 0
    return this.created
  }

  async setStatus(text: string) {
    await this.upgrade(STATUS_ID, STATUS_NAME, text)
  }

  async setBody(text: string) {
    await this.upgrade(BODY_ID, BODY_NAME, text)
  }

  private async upgrade(id: number, name: string, content: string) {
    try {
      await this.serial('text', () =>
        this.bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: id, containerName: name, content })),
      )
    } catch (err) {
      console.warn('[glasses] text update failed', err)
    }
  }

  async startMic(source: MicSource): Promise<MicStart> {
    this.clearFallback()
    await this.stopBrowserMic()
    this.audioAt = 0
    this.lastError = ''

    if (source === 'browser') return this.startBrowserMic()

    const src = source === 'phone' ? AudioInputSource.Phone : AudioInputSource.Glasses
    let ok = false
    try {
      ok = await this.serial('mic on', () => this.bridge.audioControl(true, src), 6000)
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
      console.warn('[glasses] audioControl failed', err)
    }

    if (!ok) {
      console.warn('[glasses] audioControl returned false for', src, this.lastError)
      if (source === 'phone') {
        // The host refused its phone mic: listen through the WebView instead.
        const fallback = await this.startBrowserMic()
        if (fallback.ok) return fallback
        return {
          ok: false,
          via: 'bridge',
          error: `휴대폰 마이크를 열지 못했습니다. ${fallback.error ?? ''}`.trim(),
        }
      }
      return {
        ok: false,
        via: 'bridge',
        error: this.lastError.includes('timed out')
          ? '안경 마이크 응답이 없습니다. 안경 연결을 확인하거나 위에서 휴대폰 마이크를 고르세요.'
          : '안경 마이크를 열지 못했습니다. 위에서 휴대폰 마이크를 골라 보세요.',
      }
    }

    if (source === 'phone') {
      // Some hosts answer "true" but never actually push PCM. Give the bridge
      // 1.5 s, then fill in with the WebView microphone as well.
      this.fallbackTimer = setTimeout(() => {
        this.fallbackTimer = null
        if (this.audioAt) return
        console.warn('[glasses] no audio from host phone mic, opening WebView mic')
        void this.startBrowserMic()
      }, 1500)
    }
    return { ok: true, via: 'bridge' }
  }

  private async startBrowserMic(): Promise<MicStart> {
    if (this.stopBrowser) return { ok: true, via: 'browser' }
    try {
      this.stopBrowser = await startBrowserMic((pcm) => {
        this.audioAt = Date.now()
        for (const cb of this.audioCbs) cb(pcm)
      })
      this.browserMic = true
      return { ok: true, via: 'browser' }
    } catch (err) {
      this.stopBrowser = null
      this.browserMic = false
      this.lastError = err instanceof Error ? err.message : String(err)
      return { ok: false, via: 'browser', error: this.lastError }
    }
  }

  private async stopBrowserMic() {
    this.browserMic = false
    const stop = this.stopBrowser
    this.stopBrowser = null
    stop?.()
  }

  private clearFallback() {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer)
    this.fallbackTimer = null
  }

  async stopMic() {
    this.clearFallback()
    await this.stopBrowserMic()
    try {
      await this.serial('mic off', () => this.bridge.audioControl(false))
    } catch {
      /* ignore */
    }
  }

  onAudio(cb: (pcm: Uint8Array) => void) {
    this.audioCbs.push(cb)
  }

  onInput(cb: (i: GlassesInput) => void) {
    this.inputCbs.push(cb)
  }

  async exit() {
    this.clearFallback()
    await this.stopBrowserMic()
    await this.serial('exit', () => this.bridge.shutDownPageContainer(1))
  }
}

/** Browser preview: lens drawn in #lens-preview, computer mic via Web Audio. */
class PreviewGlasses implements Glasses {
  readonly isReal = false
  private audioCbs: ((pcm: Uint8Array) => void)[] = []
  private inputCbs: ((i: GlassesInput) => void)[] = []
  private stopAudio: (() => void) | null = null
  private status = ''
  private body = ''
  private lines = LENS_LINES_MAX
  /** The preview element takes one set of listeners, however often it rebuilds. */
  private bound = false

  async getItem(key: string) {
    try {
      return localStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  }

  async setItem(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
    } catch {
      /* private mode */
    }
  }

  async createPage(status: string, body: string, lines = LENS_LINES_MAX) {
    this.status = status
    this.body = body
    this.lines = lines
    this.draw()
    if (this.bound) return true
    this.bound = true
    const lens = document.getElementById('lens-preview')
    lens?.addEventListener('click', () => this.inputCbs.forEach((cb) => cb('tap')))
    lens?.addEventListener('dblclick', () => this.inputCbs.forEach((cb) => cb('doubleTap')))
    // A wheel over the preview stands in for a temple swipe on the glasses.
    lens?.addEventListener('wheel', (e) => {
      const input: GlassesInput = e.deltaY < 0 ? 'scrollUp' : 'scrollDown'
      for (const cb of this.inputCbs) cb(input)
    })
    return true
  }

  async setStatus(text: string) {
    this.status = text
    this.draw()
  }

  async setBody(text: string) {
    this.body = text
    this.draw()
  }

  private draw() {
    const s = document.querySelector('#lens-preview .lens-status')
    const b = document.querySelector('#lens-preview .lens-body') as HTMLElement | null
    if (s) s.textContent = this.status
    if (b) {
      b.textContent = this.body
      // The real body container is only `lines` tall, so the preview is too:
      // one wheel notch scrolls the same recent transcript the temple would.
      b.style.height = `${(this.lines / LENS_LINES_MAX) * 88}%`
    }
  }

  async startMic(): Promise<MicStart> {
    if (this.stopAudio) return { ok: true, via: 'browser' }
    try {
      this.stopAudio = await startBrowserMic((pcm) => this.audioCbs.forEach((cb) => cb(pcm)))
      return { ok: true, via: 'browser' }
    } catch (err) {
      this.stopAudio = null
      console.warn('[preview] mic unavailable', err)
      return { ok: false, via: 'browser', error: err instanceof Error ? err.message : String(err) }
    }
  }

  async stopMic() {
    this.stopAudio?.()
    this.stopAudio = null
  }

  onAudio(cb: (pcm: Uint8Array) => void) {
    this.audioCbs.push(cb)
  }

  onInput(cb: (i: GlassesInput) => void) {
    this.inputCbs.push(cb)
  }

  async exit() {
    await this.stopMic()
  }
}

/** Converts float samples (-1..1) to PCM s16le bytes. */
export function floatToPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return out
}

/** Linear resampling, used when the WebView ignores the 16 kHz request. */
export function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to || !input.length) return input
  const ratio = from / to
  const len = Math.max(1, Math.round(input.length / ratio))
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(input.length - 1, i0 + 1)
    const frac = pos - i0
    out[i] = input[i0] * (1 - frac) + input[i1] * frac
  }
  return out
}

export function describeMicError(err: unknown): string {
  const name = (err as { name?: string })?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '마이크 권한이 거부되었습니다. Even 앱(또는 브라우저) 설정에서 마이크를 허용하세요.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '마이크를 찾지 못했습니다.'
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '다른 앱이 마이크를 쓰고 있습니다. 통화·녹음 앱을 닫고 다시 시도하세요.'
  }
  return err instanceof Error ? err.message : '마이크를 열지 못했습니다.'
}

/** Opens whichever microphone this environment can actually give us. */
export async function startBrowserMic(onPcm: (pcm: Uint8Array) => void): Promise<() => void> {
  const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  if (!media?.getUserMedia) throw new Error('이 화면에서는 마이크를 쓸 수 없습니다. 휴대폰에서 열어 주세요.')
  let stream: MediaStream
  try {
    stream = await media.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
  } catch (err) {
    throw new Error(describeMicError(err))
  }

  // Ask for 16 kHz; if the WebView refuses that rate, take the native rate and
  // resample, so a missing 16 kHz support cannot make the app deaf.
  let ctx: AudioContext
  try {
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
  } catch {
    ctx = new AudioContext()
  }

  const src = ctx.createMediaStreamSource(stream)
  const proc = ctx.createScriptProcessor(2048, 1, 1)
  proc.onaudioprocess = (e) => {
    const data = e.inputBuffer.getChannelData(0)
    const pcm = floatToPcm16(ctx.sampleRate === SAMPLE_RATE ? data : resample(data, ctx.sampleRate, SAMPLE_RATE))
    onPcm(pcm)
  }
  src.connect(proc)
  proc.connect(ctx.destination)

  // Browsers (and Android WebViews) start audio suspended until the page is
  // touched; keep trying for a few seconds so a fresh open starts listening.
  const resume = () => {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  }
  resume()
  const tick = setInterval(resume, 500)
  const stopTick = setTimeout(() => clearInterval(tick), 6000)
  document.addEventListener('pointerdown', resume, { once: false })
  document.addEventListener('visibilitychange', resume)

  return () => {
    clearInterval(tick)
    clearTimeout(stopTick)
    document.removeEventListener('pointerdown', resume)
    document.removeEventListener('visibilitychange', resume)
    proc.onaudioprocess = null
    proc.disconnect()
    src.disconnect()
    stream.getTracks().forEach((t) => t.stop())
    void ctx.close().catch(() => {})
  }
}

function hasNativeBridge(): boolean {
  const w = window as unknown as { flutter_inappwebview?: { callHandler?: unknown } }
  return typeof w.flutter_inappwebview?.callHandler === 'function'
}

/** Connects to the Even app, or returns the browser preview after a short wait. */
export async function connectGlasses(timeoutMs = 2500): Promise<Glasses> {
  const deadline = Date.now() + timeoutMs
  while (!hasNativeBridge() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100))
  }
  if (!hasNativeBridge()) return new PreviewGlasses()
  const bridge = await waitForEvenAppBridge()
  return new RealGlasses(bridge)
}
