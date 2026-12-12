// In-page camera: the shutter lives inside this WebView.
//
// Why this exists (1.3.5): on a real Android Even WebView, `<input type="file"
// capture="environment">` opens the phone's camera *app*, and when that app
// finishes the WebView is recreated — the chosen photo is gone. `getUserMedia`
// never leaves the page: the preview is a <video> element here, the shutter
// draws that frame onto a <canvas>, and the JPEG goes straight to vision.ts.
//
// Picking from the album (`🖼️ 앨범에서 고르기`) stays beside it, and every
// failure below names it, because a host may refuse camera access entirely.
//
// Pure helpers are exported so the failure paths and the frame maths are tested
// without a real camera (tests/camera.test.ts).

import { MAX_PHOTO_EDGE, PHOTO_QUALITY, fitSize } from './photo'

/** What the page asks the host for: the rear camera, at a useful size. */
export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
  },
}

export type CameraErrorKind =
  | 'unsupported'
  | 'insecure'
  | 'denied'
  | 'notfound'
  | 'busy'
  | 'notready'
  | 'unknown'

export class CameraError extends Error {
  constructor(
    message: string,
    readonly kind: CameraErrorKind = 'unknown',
  ) {
    super(message)
  }
}

interface MediaDevicesLike {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
}

/** Whether this page can open a camera at all (no permission asked yet). */
export function cameraSupported(nav: unknown = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  const n = nav as { mediaDevices?: MediaDevicesLike } | undefined
  return typeof n?.mediaDevices?.getUserMedia === 'function'
}

/** The WebView hands a DOMException whose `name` says exactly what went wrong. */
export function cameraErrorKind(e: unknown): CameraErrorKind {
  if (e instanceof CameraError) return e.kind
  const err = e as { name?: unknown; message?: unknown } | null
  const name = typeof err?.name === 'string' ? err.name : ''
  const message = typeof err?.message === 'string' ? err.message : ''
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'notfound'
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'busy'
    case 'TypeError':
      return 'unsupported'
    default:
      break
  }
  if (/not allowed|permission|denied/i.test(message)) return 'denied'
  if (/not found|no camera|device.*not/i.test(message)) return 'notfound'
  return 'unknown'
}

/**
 * What the phone shows when the camera does not open. Every sentence ends at the
 * one route that is known to work in this host: the album.
 */
export function cameraHelpText(kind: CameraErrorKind): string {
  switch (kind) {
    case 'unsupported':
      return '이 화면에서는 바로 찍기를 쓸 수 없습니다. “🖼️ 앨범에서 고르기”로 사진을 골라 주세요.'
    case 'insecure':
      return '카메라는 https 주소에서만 열립니다. “🖼️ 앨범에서 고르기”로 사진을 골라 주세요.'
    case 'denied':
      return '카메라 권한이 거부되었습니다. Even 앱 설정에서 카메라를 허용하거나, “🖼️ 앨범에서 고르기”로 사진을 골라 주세요.'
    case 'notfound':
      return '카메라를 찾지 못했습니다. “🖼️ 앨범에서 고르기”로 사진을 골라 주세요.'
    case 'busy':
      return '다른 앱이 카메라를 쓰고 있습니다. 그 앱을 닫고 다시 누르거나 “🖼️ 앨범에서 고르기”를 쓰세요.'
    case 'notready':
      return '카메라 화면이 아직 준비되지 않았습니다. 잠시 뒤 📸 버튼을 다시 눌러 주세요.'
    default:
      return '카메라를 열지 못했습니다. “🖼️ 앨범에서 고르기”로 사진을 골라 주세요.'
  }
}

/** Opens the rear camera; a refusal becomes a CameraError with its own kind. */
export async function openCamera(
  mediaDevices: MediaDevicesLike | undefined,
  constraints: MediaStreamConstraints = CAMERA_CONSTRAINTS,
): Promise<MediaStream> {
  if (typeof mediaDevices?.getUserMedia !== 'function') {
    throw new CameraError(cameraHelpText('unsupported'), 'unsupported')
  }
  try {
    return await mediaDevices.getUserMedia(constraints)
  } catch (e) {
    const kind = cameraErrorKind(e)
    const why = e instanceof Error && e.message ? ` (${e.message})` : ''
    throw new CameraError(`${cameraHelpText(kind)}${why}`, kind)
  }
}

/** Stops every track so the camera light goes out and the app can use it again. */
export function stopCamera(stream: MediaStream | null | undefined): void {
  if (!stream) return
  try {
    for (const track of stream.getTracks()) track.stop()
  } catch {
    /* a host that hands over a half-built stream must not break the screen */
  }
}

interface VideoSize {
  videoWidth: number
  videoHeight: number
}

/**
 * Draws the current video frame onto the canvas and returns a JPEG data URL,
 * shrunk the same way a picked photo is (see photo.ts) so the vision request
 * stays small.
 */
export function capturePhoto(
  video: VideoSize,
  canvas: HTMLCanvasElement,
  maxEdge = MAX_PHOTO_EDGE,
  quality = PHOTO_QUALITY,
): string {
  const source = fitSize(video?.videoWidth ?? 0, video?.videoHeight ?? 0, maxEdge)
  if (!source.width || !source.height) {
    throw new CameraError(cameraHelpText('notready'), 'notready')
  }
  canvas.width = source.width
  canvas.height = source.height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new CameraError('이 화면에서는 사진을 만들지 못했습니다. “🖼️ 앨범에서 고르기”로 사진을 골라 주세요.', 'unsupported')
  }
  try {
    ctx.drawImage(video as unknown as CanvasImageSource, 0, 0, source.width, source.height)
  } catch {
    throw new CameraError(cameraHelpText('notready'), 'notready')
  }
  const dataUrl = canvas.toDataURL('image/jpeg', quality)
  if (!/^data:image\//.test(dataUrl)) {
    throw new CameraError('사진을 만들지 못했습니다. “🖼️ 앨범에서 고르기”로 사진을 골라 주세요.', 'unsupported')
  }
  return dataUrl
}
