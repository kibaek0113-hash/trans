import { describe, expect, it } from 'vitest'
import { MAX_PHOTO_EDGE, fitSize } from '../src/photo'

describe('fitSize', () => {
  it('shrinks a phone photo to the 1280 px edge, keeping its shape', () => {
    expect(fitSize(4032, 3024)).toEqual({ width: 1280, height: 960 })
    expect(fitSize(3024, 4032)).toEqual({ width: 960, height: 1280 })
  })

  it('never enlarges a small photo', () => {
    expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 })
    expect(fitSize(MAX_PHOTO_EDGE, MAX_PHOTO_EDGE)).toEqual({ width: 1280, height: 1280 })
  })

  it('keeps at least one pixel and rejects a broken size', () => {
    expect(fitSize(5000, 10)).toEqual({ width: 1280, height: 3 })
    expect(fitSize(0, 100)).toEqual({ width: 0, height: 0 })
    expect(fitSize(Number.NaN, 100)).toEqual({ width: 0, height: 0 })
  })
})
