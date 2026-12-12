import { describe, expect, it } from 'vitest'
import {
  BROADCAST_RMS,
  Segmenter,
  SENSITIVITY_RMS,
  pcmToInt16,
  scenePreset,
} from '../src/vad'
import { startLiveStream } from '../src/stream'
import type { GeminiResult } from '../src/gemini'

// 10 ms frames of 160 samples at a constant amplitude.
function frame(amp: number): Uint8Array {
  const b = new Uint8Array(320)
  const v = new DataView(b.buffer)
  for (let i = 0; i < 160; i++) v.setInt16(i * 2, i % 2 ? amp : -amp, true)
  return b
}
const feed = (s: { push: (b: Uint8Array) => void } | { sendPcm: (b: Uint8Array) => void }, amp: number, ms: number) => {
  for (let i = 0; i < ms / 10; i++) {
    if ('push' in s) s.push(frame(amp))
    else s.sendPcm(frame(amp))
  }
}

describe('Segmenter', () => {
  it('emits one utterance per spoken phrase, including the pre-roll', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 50, 1000) // quiet room
    feed(s, 5000, 1000) // speech
    feed(s, 50, 1000) // silence ends it
    expect(out).toHaveLength(1)
    // 300 ms pre-roll (with the first 150 ms of speech inside it) + the rest of
    // the 1000 ms of speech + 600 ms trailing silence
    expect(out[0].length / 16).toBeGreaterThan(1700)
    expect(out[0].length / 16).toBeLessThan(1850)
  })

  it('ends a line of film dialogue on a short pause instead of holding 15 s', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 50, 500)
    feed(s, 5000, 800)
    feed(s, 50, 700) // 700 ms of quiet: enough, where 850 ms used to be required
    expect(out).toHaveLength(1)
  })

  it('cuts unbroken sound (a film soundtrack) into 5 s pieces with no silence at all', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 5000, 12000) // 12 s of loud audio, never a pause
    expect(out).toHaveLength(2)
    for (const pcm of out) {
      expect(pcm.length / 16).toBeGreaterThan(4800)
      expect(pcm.length / 16).toBeLessThan(5200)
    }
  })

  it('hears quiet, slightly distant speech (the mic used to miss it)', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 20, 2000) // near-silent room settles the noise floor
    feed(s, 180, 900) // soft voice, RMS 180 — below the old 400 floor
    feed(s, 20, 1200)
    expect(out).toHaveLength(1)
    expect(SENSITIVITY_RMS.high).toBeLessThan(200)
  })

  it('lets the sensitivity setting change the floor', () => {
    const strict: Int16Array[] = []
    const s = new Segmenter((p) => strict.push(p), { sensitivity: 'low' })
    feed(s, 20, 1000)
    feed(s, 250, 900)
    feed(s, 20, 1200)
    expect(strict).toHaveLength(0)
  })

  it('picks the loudness floor from the listening scene', () => {
    expect(scenePreset('conversation', 'high').minRms).toBe(SENSITIVITY_RMS.high)
    expect(scenePreset('conversation', 'low').minRms).toBe(SENSITIVITY_RMS.low)
    expect(scenePreset('broadcast', 'low').minRms).toBe(BROADCAST_RMS)
    expect(BROADCAST_RMS).toBeLessThan(SENSITIVITY_RMS.high)
    expect(scenePreset('broadcast').noiseFactor).toBeLessThan(scenePreset('conversation').noiseFactor)
  })

  it('keeps a faint TV across the room in broadcast mode only', () => {
    // A hotel room at amp 20, then a TV at amp 60 — clearer than the room but
    // far below a voice at the table.
    const rows = (scene: 'conversation' | 'broadcast') => {
      const out: Int16Array[] = []
      const s = new Segmenter((p) => out.push(p), { scene })
      feed(s, 20, 2000)
      feed(s, 60, 900)
      feed(s, 20, 1200)
      return out
    }
    expect(rows('conversation')).toHaveLength(0)
    expect(rows('broadcast')).toHaveLength(1)
  })

  it('still ignores short clicks when listening for a broadcast', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p), { scene: 'broadcast' })
    feed(s, 20, 500)
    feed(s, 8000, 50)
    feed(s, 20, 2000)
    expect(out).toHaveLength(0)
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

  it('sends in-progress snapshots while speech continues, then the final', () => {
    const finals: Int16Array[] = []
    const partials: Int16Array[] = []
    const s = new Segmenter((p) => finals.push(p), {
      partialMs: 1000,
      maxPartials: 3,
      onPartial: (p) => partials.push(p),
    })
    feed(s, 20, 500)
    feed(s, 5000, 4500)
    feed(s, 20, 1000)
    expect(partials.length).toBeGreaterThanOrEqual(2)
    expect(partials.length).toBeLessThanOrEqual(3)
    // Each snapshot is what was spoken so far.
    expect(partials[0].length).toBeLessThan(partials[1].length)
    expect(finals).toHaveLength(1)
    // 4.5 s of speech plus pre-roll and trailing silence, capped at 5 s.
    expect(finals[0].length / 16).toBeGreaterThan(4500)
    expect(finals[0].length / 16).toBeLessThanOrEqual(5000)
  })

  it('reports when speech starts', () => {
    let starts = 0
    const s = new Segmenter(() => {}, { onStart: () => starts++ })
    feed(s, 20, 500)
    feed(s, 5000, 500)
    feed(s, 20, 1200)
    expect(starts).toBe(1)
  })

  it('flush sends speech in progress', () => {
    const out: Int16Array[] = []
    const s = new Segmenter((p) => out.push(p))
    feed(s, 5000, 500)
    s.flush()
    expect(out).toHaveLength(1)
  })

  it('reads little-endian samples, even from a plain array', () => {
    expect([...pcmToInt16(new Uint8Array([0x01, 0x00, 0xff, 0xff]))]).toEqual([1, -1])
    expect([...pcmToInt16([0x01, 0x00, 0xff, 0xff] as unknown as Uint8Array)]).toEqual([1, -1])
  })
})

describe('startLiveStream', () => {
  const vi: GeminiResult = { language: 'vi', original: 'Xin chào', translation: '안녕하세요' }

  function streamWith(opts: {
    translate: (pcm: Int16Array, kind: 'final' | 'interim') => Promise<GeminiResult>
    hasKey?: boolean
    livePreview?: boolean
  }) {
    const finals: GeminiResult[] = []
    const interims: GeminiResult[] = []
    const busy: number[] = []
    const statuses: string[] = []
    const s = startLiveStream(
      {
        translate: opts.translate,
        hasKey: opts.hasKey ?? true,
        livePreview: opts.livePreview ?? true,
      },
      {
        onFinal: (r) => finals.push(r),
        onInterim: (r) => interims.push(r),
        onStatus: (st, detail) => statuses.push(detail ?? st),
        onBusy: (n) => busy.push(n),
      },
    )
    return { s, finals, interims, busy, statuses }
  }

  it('sends a finished utterance to the engine and reports the result', async () => {
    const { s, finals, busy } = streamWith({ translate: async () => vi, livePreview: false })
    feed(s, 5000, 1500)
    feed(s, 50, 1200)
    await new Promise((r) => setTimeout(r, 20))
    expect(finals).toEqual([vi])
    expect(busy).toContain(1)
    expect(busy[busy.length - 1]).toBe(0)
  })

  it('updates the lens with a snapshot before the sentence ends', async () => {
    const seen: string[] = []
    const { s, interims } = streamWith({
      translate: async (_pcm, kind) => {
        seen.push(kind)
        return kind === 'interim' ? { ...vi, translation: '안녕하' } : vi
      },
    })
    feed(s, 5000, 4000) // still speaking
    await new Promise((r) => setTimeout(r, 40))
    expect(interims.length).toBeGreaterThanOrEqual(1)
    expect(interims[0].translation).toBe('안녕하')
    expect(seen[0]).toBe('interim')
  })

  it('keeps snapshots off when simultaneous mode is disabled', async () => {
    let calls = 0
    const { s, interims } = streamWith({
      translate: async (_pcm, kind) => {
        if (kind === 'interim') calls++
        return vi
      },
      livePreview: false,
    })
    feed(s, 5000, 4000)
    await new Promise((r) => setTimeout(r, 30))
    expect(calls).toBe(0)
    expect(interims).toHaveLength(0)
  })

  it('ignores audio shorter than a quarter second', async () => {
    let calls = 0
    const { s, finals } = streamWith({
      translate: async () => {
        calls++
        return vi
      },
    })
    s.sendPcm(frame(9000))
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toBe(0)
    expect(finals).toHaveLength(0)
  })

  it('keeps results in speaking order even when a later request answers first', async () => {
    const order: string[] = []
    let n = 0
    const { s, finals } = streamWith({
      translate: async () => {
        const id = ++n
        await new Promise((r) => setTimeout(r, id === 1 ? 30 : 0))
        order.push(`done${id}`)
        return { language: 'vi', original: `c${id}`, translation: `문장${id}` }
      },
      livePreview: false,
    })
    feed(s, 5000, 1500)
    feed(s, 50, 1200)
    feed(s, 5000, 1500)
    feed(s, 50, 1200)
    await new Promise((r) => setTimeout(r, 80))
    expect(order).toEqual(['done2', 'done1'])
    expect(finals.map((r) => r.original)).toEqual(['c1', 'c2'])
  })

  it('drops a snapshot that answers after the final one started', async () => {
    let releaseInterim: (() => void) | null = null
    const interims: GeminiResult[] = []
    const finals: GeminiResult[] = []
    const s = startLiveStream(
      {
        hasKey: true,
        minGapMs: 0,
        translate: async (_pcm, kind) => {
          if (kind === 'interim') {
            await new Promise<void>((r) => (releaseInterim = r))
            return { language: 'vi', original: 'Xin', translation: '늦은' }
          }
          return { language: 'vi', original: 'Xin chào', translation: '안녕하세요' }
        },
      },
      { onFinal: (r) => finals.push(r), onInterim: (r) => interims.push(r), onStatus: () => {} },
    )
    feed(s, 5000, 2500) // snapshot request is now waiting
    feed(s, 50, 1200) // sentence ends -> final request
    await new Promise((r) => setTimeout(r, 10))
    releaseInterim!()
    await new Promise((r) => setTimeout(r, 20))
    expect(finals).toHaveLength(1)
    expect(interims).toHaveLength(0)
  })

  it('keeps working when a snapshot hits the rate limit', async () => {
    const { s, finals, statuses } = streamWith({
      translate: async (_pcm, kind) => {
        if (kind === 'interim') throw new Error('Groq 무료 사용량 한도에 걸렸습니다. 잠시 뒤 자동으로 다시 됩니다.')
        return vi
      },
    })
    feed(s, 5000, 4000)
    feed(s, 50, 1200)
    await new Promise((r) => setTimeout(r, 30))
    expect(finals).toEqual([vi])
    expect(statuses.every((t) => !t.includes('한도'))).toBe(true)
  })

  it('refuses to start without a key', () => {
    const { s, statuses } = streamWith({ translate: async () => vi, hasKey: false })
    expect(statuses[0]).toContain('키')
    s.close()
  })

  it('translates every 5 s of unbroken film audio instead of waiting 15 s', async () => {
    const { s, finals } = streamWith({ translate: async () => vi, livePreview: false })
    feed(s, 5000, 12000) // a movie playing: loud the whole time
    await new Promise((r) => setTimeout(r, 30))
    expect(finals.length).toBeGreaterThanOrEqual(2)
  })
})
