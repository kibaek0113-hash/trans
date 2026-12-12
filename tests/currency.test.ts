import { describe, expect, it } from 'vitest'
import {
  CURRENCY_RATES,
  annotateKrw,
  findPrices,
  firstKrw,
  formatWon,
  parseAmount,
  rateNote,
} from '../src/currency'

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
