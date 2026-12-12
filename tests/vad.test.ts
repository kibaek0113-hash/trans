import { describe, expect, it } from 'vitest'
import { Segmenter, pcmToInt16 } from '../src/vad'
import { startGeminiStream } from '../src/gemini-stream'
import type { GeminiResult } from '../src/gemini'

// 10 ms frames of 160 samples at a constant amplitude.
function frame(amp: number): Uint8Array {
  const b = new Uint8Array(320)
  const v = new DataView(b.buffer)
  for (let i = 0; i < 160; i++) v.setInt16(i * 2, i % 2 ? amp : -amp, true)
  return b
}
const feed = (s: Segmenter, amp: number, ms: number) => {
  for (let i = 0; i < ms / 10; i++) s.push(frame(amp))
}

describe('Segmenter', () => {
  it('emits one utterance per spoken phrase, including the pre-roll', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 50, 1000) // quiet room
    feed(s, 5000, 1000) // speech
    feed(s, 50, 1000) // silence ends it
    expect(out).toHaveLength(1)
    // ~300 ms pre-roll + 1000 ms speech + 850 ms trailing silence
    expect(out[0].length / 16).toBeGreaterThan(1900)
    expect(out[0].length / 16).toBeLessThan(2400)
  })

  it('ignores short clicks', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 50, 500)
    feed(s, 8000, 50)
    feed(s, 50, 2000)
    expect(out).toHaveLength(0)
  })

  it('cuts very long speech into pieces', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p), { maxUtteranceMs: 3000 })
    feed(s, 5000, 7000)
    expect(out.length).toBe(2)
  })

  it('flush sends speech in progress', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 5000, 500)
    s.flush()
    expect(out).toHaveLength(1)
  })

  it('reads little-endian samples', () => {
    expect([...pcmToInt16(new Uint8Array([0x01, 0x00, 0xff, 0xff]))]).toEqual([1, -1])
  })
})

describe('startGeminiStream', () => {
  const vi: GeminiResult = { language: 'vi', original: 'Xin chào', translation: '안녕하세요' }

  function streamWith(translate: (pcm: Int16Array) => Promise<GeminiResult>) {
    const got: GeminiResult[] = []
    const busy: number[] = []
    const s = startGeminiStream({ apiKey: 'k', translate }, {
      onResult: (r) => got.push(r),
      onStatus: () => {},
      onBusy: (n) => busy.push(n),
    })
    return { s, got, busy }
  }

  it('sends a finished utterance to Gemini and reports the result', async () => {
    const { s, got, busy } = streamWith(async () => vi)
    feedSegment(s)
    await new Promise((r) => setTimeout(r, 10))
    expect(got).toEqual([vi])
    expect(busy).toContain(1)
    expect(busy[busy.length - 1]).toBe(0)
  })

  it('ignores audio shorter than a quarter second', async () => {
    let calls = 0
    const { s, got } = streamWith(async () => {
      calls++
      return vi
    })
    s.sendPcm(frame(9000))
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toBe(0)
    expect(got).toHaveLength(0)
  })

  it('keeps results in speaking order even when a later request answers first', async () => {
    const order: string[] = []
    let n = 0
    const { s, got } = streamWith(async () => {
      const id = ++n
      await new Promise((r) => setTimeout(r, id === 1 ? 30 : 0))
      order.push(`done${id}`)
      return { language: 'vi', original: `c${id}`, translation: `문장${id}` }
    })
    feedSegment(s)
    feedSegment(s)
    await new Promise((r) => setTimeout(r, 80))
    expect(order).toEqual(['done2', 'done1'])
    expect(got.map((r) => r.original)).toEqual(['c1', 'c2'])
  })
})

function feedSegment(s: { sendPcm: (b: Uint8Array) => void }) {
  for (let i = 0; i < 150; i++) s.sendPcm(frame(5000)) // 1.5 s of speech
  for (let i = 0; i < 120; i++) s.sendPcm(frame(50)) // 1.2 s of silence ends it
}
