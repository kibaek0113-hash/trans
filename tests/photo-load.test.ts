// @vitest-environment happy-dom
// The photo loader's fallback chain, which is what decides whether a camera shot
// ever reaches the translator. Some Android WebViews cannot load an object URL
// right after the camera activity returns, so the data-URL route has to work.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadImage, readAsDataUrl } from '../src/photo'

const FILE = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xdb])], { type: 'image/jpeg' })

/** A stand-in <img> that "loads" only for the sources the test allows. */
function stubImage(okFor: (src: string) => boolean) {
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    naturalWidth = 0
    naturalHeight = 0
    set src(value: string) {
      const ok = okFor(value)
      setTimeout(() => {
        if (!ok) {
          this.onerror?.()
          return
        }
        this.naturalWidth = 1000
        this.naturalHeight = 800
        this.onload?.()
      }, 0)
    }
  }
  vi.stubGlobal('Image', FakeImage as unknown as typeof Image)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('readAsDataUrl', () => {
  it('reads a file into a data URL', async () => {
    const out = await readAsDataUrl(FILE)
    expect(out.startsWith('data:image/jpeg;base64,')).toBe(true)
  })

  it('reports a missing FileReader instead of throwing something raw', async () => {
    vi.stubGlobal('FileReader', undefined)
    await expect(readAsDataUrl(FILE)).rejects.toThrow(/사진을 읽지 못했습니다/)
  })
})

describe('loadImage fallbacks', () => {
  it('uses the object URL when the WebView can decode it', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    stubImage(() => true)
    const made: string[] = []
    vi.stubGlobal('URL', {
      createObjectURL: () => {
        made.push('blob')
        return 'blob:photo-1'
      },
      revokeObjectURL: () => {},
    })
    const loaded = await loadImage(FILE)
    expect(made).toEqual(['blob'])
    expect(loaded.width).toBe(1000)
    expect(loaded.height).toBe(800)
  })

  it('falls back to a data URL when createObjectURL throws', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    stubImage((src) => src.startsWith('data:'))
    vi.stubGlobal('URL', {
      createObjectURL: () => {
        throw new Error('createObjectURL is not allowed here')
      },
      revokeObjectURL: () => {},
    })
    const loaded = await loadImage(FILE)
    expect(loaded.width).toBe(1000)
  })

  it('falls back to a data URL when the object URL will not load', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    // Exactly the Android case: the blob URL is handed back but never decodes.
    stubImage((src) => src.startsWith('data:'))
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:broken',
      revokeObjectURL: () => {},
    })
    const loaded = await loadImage(FILE)
    expect(loaded.width).toBe(1000)
  })

  it('says the photo could not be opened when every route fails', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    stubImage(() => false)
    await expect(loadImage(FILE)).rejects.toThrow(/사진을 열지 못했습니다/)
  })
})
