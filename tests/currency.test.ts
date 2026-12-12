import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENCY_RATES,
  RATES_URL,
  annotateKrw,
  applyRates,
  fetchLiveRates,
  findPrices,
  firstKrw,
  formatRateTime,
  formatWon,
  krwPerUnit,
  parseAmount,
  parseRates,
  rateNote,
  ratesSource,
  resetRates,
} from '../src/currency'

// Every test starts from the 2026 table: a live answer kept by one test must not
// leak into the next one.
afterEach(() => resetRates())

/** The shape open.er-api.com really answers with (trimmed to what we read). */
const LIVE = {
  result: 'success',
  provider: 'https://www.exchangerate-api.com',
  time_last_update_utc: 'Sat, 12 Dec 2026 00:02:32 +0000',
  base_code: 'KRW',
  rates: {
    KRW: 1,
    VND: 19.655389,
    USD: 0.000755,
    JPY: 0.121672,
    EUR: 0.000698,
    THB: 0.025621,
    CNY: 0.005026,
  },
}

describe('parseAmount', () => {
  it('reads plain, comma-grouped and Vietnamese dot-grouped numbers', () => {
    expect(parseAmount('35')).toBe(35)
    expect(parseAmount('17,500,000')).toBe(17_500_000)
    expect(parseAmount('17.500.000')).toBe(17_500_000)
    expect(parseAmount('1.500,50')).toBeCloseTo(1500.5)
    expect(parseAmount('1,500.50')).toBeCloseTo(1500.5)
    expect(parseAmount('50.5')).toBeCloseTo(50.5)
  })
})

describe('formatWon', () => {
  it('uses 만 and 억 the way a Korean reads money', () => {
    expect(formatWon(17_675)).toBe('1.8만 원')
    expect(formatWon(883_750)).toBe('88.4만 원')
    expect(formatWon(1_234_000)).toBe('123만 원')
    expect(formatWon(15_000_000)).toBe('1,500만 원')
    expect(formatWon(150_000_000)).toBe('1.5억 원')
    expect(formatWon(28_400)).toBe('2.8만 원')
    expect(formatWon(14_100)).toBe('1.4만 원')
    expect(formatWon(2_525)).toBe('2,500원')
    expect(formatWon(50.5)).toBe('50원')
  })

  it('answers nothing for an amount too small to matter', () => {
    expect(formatWon(0)).toBe('')
    expect(formatWon(-5)).toBe('')
    expect(formatWon(Number.NaN)).toBe('')
    expect(formatWon(2)).toBe('')
  })
})

describe('findPrices', () => {
  it('finds đồng prices, with and without a multiplier', () => {
    const one = findPrices('35만 동')
    expect(one).toHaveLength(1)
    expect(one[0]).toMatchObject({ currency: 'VND', amount: 350_000, label: '약 1.8만 원' })

    const two = findPrices('입장료 17,500,000동')
    expect(two[0]).toMatchObject({ currency: 'VND', amount: 17_500_000, label: '약 88.4만 원' })
  })

  it('finds the đ, VND and dot-grouped spellings', () => {
    expect(findPrices('50,000đ')[0]).toMatchObject({ currency: 'VND', amount: 50_000 })
    expect(findPrices('50,000 VND')[0]).toMatchObject({ currency: 'VND', amount: 50_000 })
    expect(findPrices('17.500.000đ')[0]).toMatchObject({ currency: 'VND', amount: 17_500_000 })
  })

  it('finds dollar, yen, euro, baht and yuan prices by symbol and by name', () => {
    expect(findPrices('$20')[0]).toMatchObject({ currency: 'USD', amount: 20, label: '약 2.8만 원' })
    expect(findPrices('20달러')[0]).toMatchObject({ currency: 'USD', amount: 20 })
    expect(findPrices('1,500엔')[0]).toMatchObject({ currency: 'JPY', amount: 1500, label: '약 1.4만 원' })
    expect(findPrices('¥1,500')[0]).toMatchObject({ currency: 'JPY', amount: 1500 })
    expect(findPrices('15유로')[0]).toMatchObject({ currency: 'EUR', amount: 15 })
    expect(findPrices('€15')[0]).toMatchObject({ currency: 'EUR', amount: 15 })
    expect(findPrices('500바트')[0]).toMatchObject({ currency: 'THB', amount: 500 })
    expect(findPrices('฿500')[0]).toMatchObject({ currency: 'THB', amount: 500 })
    expect(findPrices('200위안')[0]).toMatchObject({ currency: 'CNY', amount: 200 })
  })

  it('leaves Korean won and bare numbers alone', () => {
    expect(findPrices('1만 5천 원')).toEqual([])
    expect(findPrices('3번째 12시')).toEqual([])
    expect(findPrices('')).toEqual([])
  })

  it('uses the 2026 reference rates', () => {
    expect(CURRENCY_RATES.VND.krwPerUnit).toBeCloseTo(0.0505)
    expect(CURRENCY_RATES.USD.krwPerUnit).toBe(1420)
    expect(CURRENCY_RATES.JPY.krwPerUnit).toBeCloseTo(9.4)
    expect(CURRENCY_RATES.EUR.krwPerUnit).toBe(1500)
    expect(CURRENCY_RATES.THB.krwPerUnit).toBe(41)
    expect(CURRENCY_RATES.CNY.krwPerUnit).toBe(196)
    expect(rateNote()).toContain('1,000동 ≈ 50.5원')
  })
})

describe('live rates (1.3.6)', () => {
  it('inverts the provider: its rates are "1 KRW = X", ours "won for one unit"', () => {
    const parsed = parseRates(LIVE)
    expect(parsed).not.toBeNull()
    expect(parsed!.rates.VND).toBeCloseTo(1 / 19.655389, 6)
    expect(parsed!.rates.USD).toBeCloseTo(1 / 0.000755, 6)
    expect(parsed!.updatedAt).toBe(Date.parse('Sat, 12 Dec 2026 00:02:32 +0000'))
  })

  it('refuses a partial, broken or failed payload instead of converting one currency wrong', () => {
    expect(parseRates(null)).toBeNull()
    expect(parseRates({})).toBeNull()
    expect(parseRates({ result: 'error' })).toBeNull()
    expect(parseRates({ ...LIVE, rates: { ...LIVE.rates, USD: undefined } })).toBeNull()
    expect(parseRates({ ...LIVE, rates: { ...LIVE.rates, USD: 0 } })).toBeNull()
    expect(parseRates({ ...LIVE, rates: { ...LIVE.rates, USD: 'cheap' } })).toBeNull()
  })

  it('falls back to the local clock when the provider sends no usable time', () => {
    const parsed = parseRates({ ...LIVE, time_last_update_utc: 'yesterday' }, 1_700_000_000_000)
    expect(parsed!.updatedAt).toBe(1_700_000_000_000)
  })

  it('keeps the fetched rates for every conversion and says so', () => {
    expect(ratesSource()).toBe('fallback')
    applyRates(parseRates(LIVE)!)
    expect(ratesSource()).toBe('live')
    expect(krwPerUnit('USD')).toBeCloseTo(1324.5, 1)

    // 35만 동 at the live rate (50.88원 per 1,000đ) is still "약 1.8만 원";
    // $20 is 2.6만 원 at 1,325원, not 2.8만 원 at the 2026 table.
    expect(annotateKrw('$20')).toBe('$20 (약 2.6만 원)')
    const note = rateNote()
    expect(note).toContain('실시간 환율 적용')
    expect(note).toContain('1,000동 ≈ 50.9원')
    expect(note).toContain('1달러 ≈ 1,325원')
    expect(note).not.toContain('2026년 기준')
  })

  it('goes back to the table on reset (the app never calls it, tests do)', () => {
    applyRates(parseRates(LIVE)!)
    resetRates()
    expect(ratesSource()).toBe('fallback')
    expect(krwPerUnit('USD')).toBe(1420)
    expect(rateNote()).toContain('2026년 기준')
  })

  it('formats the provider time in the wearer\u2019s own clock', () => {
    const ms = new Date(2026, 11, 13, 4, 2).getTime()
    expect(formatRateTime(ms)).toBe('12/13 04:02')
    expect(formatRateTime(Number.NaN)).toBe('')
  })

  it('fetches, keeps and reports the rates', async () => {
    const seen: string[] = []
    const f = async (url: string) => {
      seen.push(url)
      return new Response(JSON.stringify(LIVE), { status: 200 })
    }
    const result = await fetchLiveRates(f)
    expect(result).toMatchObject({ ok: true, source: 'live' })
    expect(result.message).toContain('1,000동 ≈ 50.9원')
    expect(seen).toEqual([RATES_URL])
    expect(ratesSource()).toBe('live')
  })

  it('keeps the fallback and explains why when the network fails', async () => {
    const offline = async () => {
      throw new Error('offline')
    }
    const result = await fetchLiveRates(offline)
    expect(result.ok).toBe(false)
    expect(result.source).toBe('fallback')
    expect(result.message).toContain('저장된 기준 환율')
    expect(ratesSource()).toBe('fallback')

    const refused = async () => new Response('nope', { status: 503 })
    expect((await fetchLiveRates(refused)).message).toContain('503')

    const odd = async () => new Response('{"result":"error"}', { status: 200 })
    const oddResult = await fetchLiveRates(odd)
    expect(oddResult.ok).toBe(false)
    expect(oddResult.message).toContain('형식')
  })

  it('does not throw away the last live rates when a later refresh fails', async () => {
    applyRates(parseRates(LIVE)!)
    const offline = async () => {
      throw new Error('offline')
    }
    const result = await fetchLiveRates(offline)
    expect(result.source).toBe('live')
    expect(result.message).toContain('마지막으로 받은 환율')
    expect(krwPerUnit('USD')).toBeCloseTo(1324.5, 1)
  })
})

describe('annotateKrw', () => {
  it('appends the won note right after the price', () => {
    expect(annotateKrw('쌀국수 35만 동')).toBe('쌀국수 35만 동 (약 1.8만 원)')
    expect(annotateKrw('커피 $20')).toBe('커피 $20 (약 2.8만 원)')
    expect(annotateKrw('라멘 1,500엔')).toBe('라멘 1,500엔 (약 1.4만 원)')
  })

  it('notes several prices in one sentence', () => {
    expect(annotateKrw('맥주 50,000đ, 쌀국수 35,000đ')).toBe(
      '맥주 50,000đ (약 2,500원), 쌀국수 35,000đ (약 1,800원)',
    )
  })

  it('is idempotent: a price that already has a note is left alone', () => {
    const once = annotateKrw('쌀국수 35만 동')
    expect(annotateKrw(once)).toBe(once)
  })

  it('does not repeat the same amount twice in one text', () => {
    expect(annotateKrw('50,000đ … 50,000đ')).toBe('50,000đ (약 2,500원) … 50,000đ')
  })

  it('caps the notes so a long menu stays readable', () => {
    const text = '$1 $2 $3 $4 $5 $6 $7 $8'
    expect(annotateKrw(text).match(/약 /g)?.length).toBe(6)
    expect(annotateKrw(text, { max: 2 }).match(/약 /g)?.length).toBe(2)
  })

  it('leaves text without a foreign price untouched', () => {
    expect(annotateKrw('얼마예요?')).toBe('얼마예요?')
    expect(annotateKrw('')).toBe('')
  })

  it('hands the first note to a compact card', () => {
    expect(firstKrw('쌀국수 35만 동, 맥주 50,000đ')).toBe('약 1.8만 원')
    expect(firstKrw('없음')).toBe('')
  })
})
