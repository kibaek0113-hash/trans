import { describe, expect, it, vi } from 'vitest'
import {
  CAMERA_CONSTRAINTS,
  CameraError,
  cameraErrorKind,
  cameraHelpText,
  cameraSupported,
  capturePhoto,
  openCamera,
  stopCamera,
} from '../src/camera'

function fakeCanvas(options: { ctx?: boolean; dataUrl?: string } = {}) {
  const drawImage = vi.fn()
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() =>
      options.ctx === false ? null : { drawImage },
    ),
    toDataURL: vi.fn(() => options.dataUrl ?? 'data:image/jpeg;base64,AAAA'),
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, drawImage, raw: canvas }
}

describe('camera support', () => {
  it('sees getUserMedia when the host has it', () => {
    expect(cameraSupported({ mediaDevices: { getUserMedia: () => Promise.resolve() } })).toBe(true)
    expect(cameraSupported({ mediaDevices: {} })).toBe(false)
    expect(cameraSupported({})).toBe(false)
    expect(cameraSupported(undefined)).toBe(false)
  })

  it('asks for the rear camera and no audio', () => {
    const video = CAMERA_CONSTRAINTS.video as MediaTrackConstraints & { facingMode: { ideal: string } }
    expect(video.facingMode.ideal).toBe('environment')
    expect(CAMERA_CONSTRAINTS.audio).toBe(false)
  })
})

describe('camera errors', () => {
  it('names what the WebView refused', () => {
    expect(cameraErrorKind({ name: 'NotAllowedError', message: 'Permission denied' })).toBe('denied')
    expect(cameraErrorKind({ name: 'NotFoundError' })).toBe('notfound')
    expect(cameraErrorKind({ name: 'OverconstrainedError' })).toBe('notfound')
    expect(cameraErrorKind({ name: 'NotReadableError' })).toBe('busy')
    expect(cameraErrorKind({ name: 'TypeError' })).toBe('unsupported')
    expect(cameraErrorKind(new CameraError('x', 'insecure'))).toBe('insecure')
    expect(cameraErrorKind(new Error('boom'))).toBe('unknown')
  })

  it('always points at the album, the route known to work in this host', () => {
    for (const kind of ['unsupported', 'insecure', 'denied', 'notfound', 'busy', 'unknown'] as const) {
      expect(cameraHelpText(kind)).toContain('앨범에서 고르기')
    }
    expect(cameraHelpText('notready')).toContain('📸')
  })

  it('turns a refusal into a CameraError carrying its kind', async () => {
    const devices = {
      getUserMedia: () => Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })),
    }
    await expect(openCamera(devices)).rejects.toMatchObject({ kind: 'denied' })
    await expect(openCamera(undefined)).rejects.toMatchObject({ kind: 'unsupported' })
  })

  it('hands back the stream the host opened', async () => {
    const stream = { getTracks: () => [] } as unknown as MediaStream
    const devices = { getUserMedia: vi.fn().mockResolvedValue(stream) }
    await expect(openCamera(devices)).resolves.toBe(stream)
    expect(devices.getUserMedia).toHaveBeenCalledWith(CAMERA_CONSTRAINTS)
  })

  it('stops every track so the camera light goes out', () => {
    const stop = vi.fn()
    stopCamera({ getTracks: () => [{ stop }, { stop }] } as unknown as MediaStream)
    expect(stop).toHaveBeenCalledTimes(2)
    expect(() => stopCamera(null)).not.toThrow()
  })
})

describe('capturePhoto', () => {
  it('draws the frame shrunk to 1280 px and returns a JPEG data URL', () => {
    const { canvas, drawImage, raw } = fakeCanvas()
    const url = capturePhoto({ videoWidth: 4032, videoHeight: 3024 }, canvas)
    expect(url).toBe('data:image/jpeg;base64,AAAA')
    expect(raw.width).toBe(1280)
    expect(raw.height).toBe(960)
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1280, 960)
    expect(raw.toDataURL).toHaveBeenCalledWith('image/jpeg', expect.any(Number))
  })

  it('asks for a moment when the preview has no frame yet', () => {
    const { canvas } = fakeCanvas()
    expect(() => capturePhoto({ videoWidth: 0, videoHeight: 0 }, canvas)).toThrow(CameraError)
    try {
      capturePhoto({ videoWidth: 0, videoHeight: 0 }, canvas)
    } catch (e) {
      expect((e as CameraError).kind).toBe('notready')
    }
  })

  it('says the album works when the host cannot draw a canvas', () => {
    const { canvas } = fakeCanvas({ ctx: false })
    expect(() => capturePhoto({ videoWidth: 100, videoHeight: 100 }, canvas)).toThrow(/앨범에서 고르기/)
  })

  it('refuses anything that is not an image data URL', () => {
    const { canvas } = fakeCanvas({ dataUrl: 'about:blank' })
    expect(() => capturePhoto({ videoWidth: 100, videoHeight: 100 }, canvas)).toThrow(CameraError)
  })
})
