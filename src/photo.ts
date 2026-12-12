// Prepares a camera photo for the vision request: shrink it on an offscreen
// canvas so a 12-megapixel phone shot becomes a small JPEG (about 200–400 KB)
// that uploads quickly and fits the vision APIs' limits.

export const MAX_PHOTO_EDGE = 1280
export const PHOTO_QUALITY = 0.82

/** Keeps the aspect ratio and never enlarges a small photo. */
export function fitSize(
  width: number,
  height: number,
  maxEdge = MAX_PHOTO_EDGE,
): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 }
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export interface LoadedImage {
  source: CanvasImageSource
  width: number
  height: number
  cleanup: () => void
}

/**
 * Reads the file as a `data:` URL. This is the fallback for a WebView where
 * `URL.createObjectURL` is missing, throws, or hands back a URL the <img> cannot
 * load — which happens on some Android WebViews straight after the camera
 * activity returns. A data URL has no lifetime to lose.
 */
export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const Reader = (globalThis as { FileReader?: typeof FileReader }).FileReader
    if (typeof Reader !== 'function') {
      reject(new Error('사진을 읽지 못했습니다. 다른 사진을 선택해 주세요.'))
      return
    }
    try {
      const reader = new Reader()
      reader.onload = () => {
        const out = typeof reader.result === 'string' ? reader.result : ''
        if (out) resolve(out)
        else reject(new Error('사진을 읽지 못했습니다. 다른 사진을 선택해 주세요.'))
      }
      reader.onerror = () => reject(new Error('사진을 읽지 못했습니다. 다른 사진을 선택해 주세요.'))
      reader.onabort = () => reject(new Error('사진 읽기가 취소되었습니다. 다시 선택해 주세요.'))
      reader.readAsDataURL(file)
    } catch {
      reject(new Error('사진을 읽지 못했습니다. 다른 사진을 선택해 주세요.'))
    }
  })
}

/** Loads an <img> from a URL or data URL and reports its real size. */
function imageFromSrc(src: string, revoke?: () => void): Promise<LoadedImage> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('사진을 열지 못했습니다. 다른 사진을 선택해 주세요.'))
    el.src = src
  })
    .then((img) => {
      if (!(img.naturalWidth > 0) || !(img.naturalHeight > 0)) {
        throw new Error('사진 크기를 읽지 못했습니다. 다른 사진을 선택해 주세요.')
      }
      return {
        source: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        cleanup: () => revoke?.(),
      }
    })
    .catch((e: unknown) => {
      revoke?.()
      throw e
    })
}

/**
 * Decodes the chosen file into something `drawImage` accepts. Three routes, most
 * efficient first, because each one fails on some Android WebView:
 * `createImageBitmap`, an object URL, then a `data:` URL read by FileReader.
 */
export async function loadImage(file: Blob): Promise<LoadedImage> {
  const createBitmap = (globalThis as { createImageBitmap?: typeof createImageBitmap }).createImageBitmap
  if (typeof createBitmap === 'function') {
    try {
      const bitmap = await createBitmap(file)
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close?.(),
        }
      }
      bitmap.close?.()
    } catch {
      /* the <img> paths below work in every WebView */
    }
  }

  // Object URL first (no base64 in memory for a 12 MP shot) …
  let objectUrl = ''
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      objectUrl = URL.createObjectURL(file)
    }
  } catch {
    objectUrl = ''
  }
  if (objectUrl) {
    try {
      return await imageFromSrc(objectUrl, () => URL.revokeObjectURL(objectUrl))
    } catch {
      /* … then the data URL, which some Android WebViews need to decode a file */
    }
  }

  const dataUrl = await readAsDataUrl(file)
  return imageFromSrc(dataUrl)
}

/** Downscales the chosen photo and returns a `data:image/jpeg;base64,…` URL. */
export async function photoToDataUrl(file: Blob): Promise<string> {
  if (!file || file.size === 0) throw new Error('사진을 선택하지 않았습니다.')
  if (typeof document === 'undefined') throw new Error('이 화면에서는 사진을 처리할 수 없습니다.')
  const image = await loadImage(file)
  try {
    const size = fitSize(image.width, image.height)
    if (!size.width || !size.height) throw new Error('사진 크기를 읽지 못했습니다.')
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('사진을 변환하지 못했습니다. 다시 시도해 주세요.')
    ctx.drawImage(image.source, 0, 0, size.width, size.height)
    const url = canvas.toDataURL('image/jpeg', PHOTO_QUALITY)
    if (!/^data:image\/jpeg/i.test(url)) throw new Error('사진을 변환하지 못했습니다. 다시 시도해 주세요.')
    return url
  } finally {
    image.cleanup()
  }
}
