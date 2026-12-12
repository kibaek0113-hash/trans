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

interface LoadedImage {
  source: CanvasImageSource
  width: number
  height: number
  cleanup: () => void
}

async function loadImage(file: Blob): Promise<LoadedImage> {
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
      /* the <img> path below works in every WebView */
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('사진을 열지 못했습니다. 다른 사진을 선택해 주세요.'))
      el.src = url
    })
    if (!(img.naturalWidth > 0) || !(img.naturalHeight > 0)) {
      throw new Error('사진 크기를 읽지 못했습니다. 다른 사진을 선택해 주세요.')
    }
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      cleanup: () => URL.revokeObjectURL(url),
    }
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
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
