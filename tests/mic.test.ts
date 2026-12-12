// @vitest-environment happy-dom
// The user's report was "the microphone does not pick up any sound". These
// tests pin the three fixed paths: a refused phone mic, a refused glasses mic,
// and a host that says "ok" but never delivers audio.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { RealGlasses } from '../src/glasses'

function fakeBridge(control: (on: boolean, source?: string) => boolean | Promise<boolean>) {
  const listeners: ((e: unknown) => void)[] = []
  const audioControl = vi.fn(async (on: boolean, source?: string) => control(on, source))
  const bridge = {
    onEvenHubEvent: (cb: (e: unknown) => void) => {
      listeners.push(cb)
      return () => {}
    },
    audioControl,
    getLocalStorage: async () => '',
    setLocalStorage: async () => {},
    textContainerUpgrade: async () => true,
    createStartUpPageContainer: async () => 0,
    rebuildPageContainer: async () => true,
    shutDownPageContainer: async () => true,
  }
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    glasses: new RealGlasses(bridge as any),
    audioControl,
    emitAudio: (pcm: unknown) => listeners.forEach((cb) => cb({ audioEvent: { audioPcm: pcm } })),
  }
}

function stubMedia(getUserMedia: (c: unknown) => Promise<unknown>) {
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('RealGlasses microphone', () => {
  it('falls back to the WebView mic when the host refuses the phone mic', async () => {
    const getUserMedia = vi.fn(async () => {
      throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
    })
    stubMedia(getUserMedia)
    const { glasses, audioControl } = fakeBridge((_on, source) => source !== 'phone')
    const r = await glasses.startMic('phone')
    expect(audioControl).toHaveBeenCalledWith(true, 'phone')
    expect(getUserMedia).toHaveBeenCalled()
    expect(r.ok).toBe(false)
    expect(r.error).toContain('휴대폰 마이크')
    expect(r.error).toContain('권한')
  })

  it('explains a refused glasses mic and points at the phone mic', async () => {
    const { glasses, audioControl } = fakeBridge(() => false)
    const r = await glasses.startMic('glasses')
    expect(audioControl).toHaveBeenCalledWith(true, 'glasses')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('휴대폰 마이크')
  })

  it('opens the WebView mic when the host answers ok but stays silent', async () => {
    vi.useFakeTimers()
    const getUserMedia = vi.fn(async () => {
      throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
    })
    stubMedia(getUserMedia)
    const { glasses } = fakeBridge(() => true)
    const r = await glasses.startMic('phone')
    expect(r).toEqual({ ok: true, via: 'bridge' })
    await vi.advanceTimersByTimeAsync(1600)
    expect(getUserMedia).toHaveBeenCalled()
  })

  it('does not open a second mic once the host is delivering audio', async () => {
    vi.useFakeTimers()
    const getUserMedia = vi.fn(async () => {
      throw new Error('should not be called')
    })
    stubMedia(getUserMedia)
    const { glasses, emitAudio } = fakeBridge(() => true)
    const got: Uint8Array[] = []
    glasses.onAudio((pcm) => got.push(pcm))
    await glasses.startMic('phone')
    emitAudio(new Uint8Array([1, 0, 2, 0]))
    await vi.advanceTimersByTimeAsync(1600)
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(got).toHaveLength(1)
  })

  it('accepts audio sent as a plain array or base64', async () => {
    const { glasses, emitAudio } = fakeBridge(() => true)
    const got: Uint8Array[] = []
    glasses.onAudio((pcm) => got.push(pcm))
    await glasses.startMic('phone')
    emitAudio([1, 0, 2, 0])
    emitAudio('AQACAA==')
    expect(got).toHaveLength(2)
    expect([...got[0]]).toEqual([1, 0, 2, 0])
    expect([...got[1]]).toEqual([1, 0, 2, 0])
  })
})
