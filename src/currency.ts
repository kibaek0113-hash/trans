// Local money → Korean won, for the phone card.
//
// A traveler reads "35만 동" and still has to do the arithmetic before knowing
// whether a bowl of phở is cheap. This module finds prices and currency
// mentions in the Korean translation and appends a clean Korean-won note:
//
//   35만 동 → 35만 동 (약 1.8만 원)
//   $20     → $20 (약 2.8만 원)
//
// It is deterministic and offline on purpose: no rate API, no request, no key.
// The rates below are 2026 reference values (1,000đ ≈ 50.5원, $1 ≈ 1,420원,
// 100¥ ≈ 940원, 1€ ≈ 1,500원, 1฿ ≈ 41원, 1¥ ≈ 196원); they are close enough to
// tell cheap from expensive, and the note always says "약" (about).

export type CurrencyCode = 'VND' | 'USD' | 'JPY' | 'EUR' | 'THB' | 'CNY'

export interface CurrencyRate {
  code: CurrencyCode
  nameKo: string
  /** Korean won for one unit of this currency (2026 reference). */
  krwPerUnit: number
}

/**
 * Reference rates, 2026. `VND` is per đồng: 1,000đ ≈ 50.5원. Changing a number
 * here changes every conversion in the app, and the UI note is built from these
 * values, so there is no second place to keep in step.
 */
export const CURRENCY_RATES: Record<CurrencyCode, CurrencyRate> = {
  VND: { code: 'VND', nameKo: '베트남 동', krwPerUnit: 0.0505 },
  USD: { code: 'USD', nameKo: '미국 달러', krwPerUnit: 1420 },
  JPY: { code: 'JPY', nameKo: '일본 엔', krwPerUnit: 9.4 },
  EUR: { code: 'EUR', nameKo: '유로', krwPerUnit: 1500 },
  THB: { code: 'THB', nameKo: '태국 바트', krwPerUnit: 41 },
  CNY: { code: 'CNY', nameKo: '중국 위안', krwPerUnit: 196 },
}

/** The one-line note under the “현지 화폐 → 원화” switch. */
export function rateNote(): string {
  return '기준 환율: 1,000동 ≈ 50.5원 · 1달러 ≈ 1,420원 · 100엔 ≈ 940원 · 1유로 ≈ 1,500원 · 1바트 ≈ 41원 · 1위안 ≈ 196원 (2026년 기준, 약식)'
}

// ── Numbers ─────────────────────────────────────────────────────────────────

const NUMBER = String.raw`\d{1,3}(?:[.,\u00a0 ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`

/** `35`, `17,500,000`, `17.500.000`, `1.500,50` … → a number, or NaN. */
export function parseAmount(raw: string): number {
  const t = raw.replace(/[\s\u00a0]/g, '')
  if (!t) return NaN
  if (/^\d{1,3}(?:\.\d{3})+$/.test(t)) return Number(t.replace(/\./g, ''))
  if (/^\d{1,3}(?:,\d{3})+$/.test(t)) return Number(t.replace(/,/g, ''))
  if (/^\d{1,3}(?:\.\d{3})+,\d+$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'))
  if (/^\d{1,3}(?:,\d{3})+\.\d+$/.test(t)) return Number(t.replace(/,/g, ''))
  return Number(t.replace(',', '.'))
}

const MULTIPLIERS: Record<string, number> = { 만: 1e4, 천: 1e3, 백: 100 }

function trimDecimal(n: number): string {
  const rounded = Math.round(n * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function withCommas(n: number): string {
  return Math.round(n).toLocaleString('ko-KR')
}

/**
 * Korean-won text for an amount: 만 단위 under 1억, 억 above it, and a rounded
 * won figure for pocket change. Rounding is deliberate — the wearer needs
 * "about 1.8만 원", not five significant digits on a lens-sized card.
 */
export function formatWon(won: number): string {
  if (!Number.isFinite(won) || won <= 0) return ''
  if (won >= 1e8) {
    const eok = won / 1e8
    return `${eok >= 100 ? withCommas(eok) : trimDecimal(eok)}억 원`
  }
  if (won >= 1e4) {
    const man = won / 1e4
    return `${man >= 100 ? withCommas(man) : trimDecimal(man)}만 원`
  }
  // Below 만 원: hundreds for notes and coins, tens for the very small.
  const step = won >= 1000 ? 100 : 10
  const rounded = Math.round(won / step) * step
  if (rounded < 10) return ''
  return `${withCommas(rounded)}원`
}

// ── Finding prices ──────────────────────────────────────────────────────────

export interface PriceMatch {
  /** The text as it appeared, e.g. `35만 동`. */
  raw: string
  /** Where it starts in the scanned text. */
  index: number
  currency: CurrencyCode
  /** The amount in the local currency (multiplier applied). */
  amount: number
  /** The same amount in won, before rounding to words. */
  won: number
  /** `약 1.8만 원` — the note to append. */
  label: string
}

const PREFIX_SYMBOLS: { symbol: string; currency: CurrencyCode }[] = [
  { symbol: 'US$', currency: 'USD' },
  { symbol: '$', currency: 'USD' },
  { symbol: '€', currency: 'EUR' },
  { symbol: '₫', currency: 'VND' },
  { symbol: '฿', currency: 'THB' },
  { symbol: '¥', currency: 'JPY' },
]

/** Suffix words, longest first so `달러` wins over `러`. */
const SUFFIX_UNITS: { unit: string; currency: CurrencyCode }[] = [
  { unit: 'VND', currency: 'VND' },
  { unit: 'USD', currency: 'USD' },
  { unit: 'JPY', currency: 'JPY' },
  { unit: 'EUR', currency: 'EUR' },
  { unit: 'THB', currency: 'THB' },
  { unit: 'CNY', currency: 'CNY' },
  { unit: 'RMB', currency: 'CNY' },
  { unit: '동', currency: 'VND' },
  { unit: 'đ', currency: 'VND' },
  { unit: '₫', currency: 'VND' },
  { unit: '달러', currency: 'USD' },
  { unit: '불', currency: 'USD' },
  { unit: '엔', currency: 'JPY' },
  { unit: '円', currency: 'JPY' },
  { unit: '유로', currency: 'EUR' },
  { unit: '바트', currency: 'THB' },
  { unit: 'บาท', currency: 'THB' },
  { unit: '위안', currency: 'CNY' },
  { unit: '元', currency: 'CNY' },
]

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const PREFIX_PATTERN = PREFIX_SYMBOLS.map((p) => escapeRe(p.symbol)).join('|')
const SUFFIX_PATTERN = SUFFIX_UNITS.map((u) => escapeRe(u.unit)).join('|')

// `$20`, `₫50,000` … or `20달러`, `35만 동`, `17,500,000đ`, `1,500엔`.
const PRICE_RE = new RegExp(
  String.raw`(?:${PREFIX_PATTERN})\s*(${NUMBER})` +
    String.raw`|(${NUMBER})\s*(만|천|백)?\s*(${SUFFIX_PATTERN})`,
  'g',
)

function currencyOf(prefix: string | undefined, suffix: string | undefined): CurrencyCode | null {
  if (prefix) {
    const hit = PREFIX_SYMBOLS.find((p) => p.symbol === prefix)
    return hit ? hit.currency : null
  }
  if (suffix) {
    const hit = SUFFIX_UNITS.find((u) => u.unit === suffix)
    return hit ? hit.currency : null
  }
  return null
}

/** Every price the text mentions, in reading order. */
export function findPrices(text: string): PriceMatch[] {
  const out: PriceMatch[] = []
  if (!text) return out
  PRICE_RE.lastIndex = 0
  for (let m = PRICE_RE.exec(text); m; m = PRICE_RE.exec(text)) {
    const prefix = m[1] ? (m[0].slice(0, m[0].indexOf(m[1])) || '').trim() : undefined
    const numberRaw = m[1] ?? m[2]
    const multiplier = m[3] ? (MULTIPLIERS[m[3]] ?? 1) : 1
    const suffix = m[1] ? undefined : m[4]
    const currency = currencyOf(prefix || undefined, suffix)
    if (!currency || !numberRaw) continue
    const base = parseAmount(numberRaw)
    if (!Number.isFinite(base) || base <= 0) continue
    const amount = base * multiplier
    const won = amount * CURRENCY_RATES[currency].krwPerUnit
    const label = formatWon(won)
    if (!label) continue
    out.push({
      raw: m[0],
      index: m.index,
      currency,
      amount,
      won,
      label: `약 ${label}`,
    })
  }
  return out
}

export interface AnnotateOptions {
  /** At most this many notes in one text (a long menu would be unreadable). */
  max?: number
  /** Already-annotated text is left alone (running twice must not double up). */
  currency?: CurrencyCode[]
}

const ANNOTATION_RE = /^[ \t]*\((?:약|약\s)[^)]*원\)/

/**
 * Appends `(약 …원)` after each price it understands. Idempotent: a price that
 * already carries a note is skipped, so re-rendering the same bubble never
 * stacks "약 1.8만 원 (약 1.8만 원)".
 */
export function annotateKrw(text: string, opts: AnnotateOptions = {}): string {
  if (!text) return text
  const max = opts.max ?? 6
  const only = opts.currency
  const matches = findPrices(text).filter((m) => !only || only.includes(m.currency))
  if (!matches.length) return text
  const seen = new Set<string>()
  let out = ''
  let at = 0
  let added = 0
  for (const m of matches) {
    const end = m.index + m.raw.length
    if (end <= at) continue
    if (ANNOTATION_RE.test(text.slice(end))) continue
    const key = `${m.currency}:${m.amount}`
    if (seen.has(key)) continue
    if (added >= max) break
    seen.add(key)
    out += text.slice(at, end) + ` (${m.label})`
    at = end
    added++
  }
  return out + text.slice(at)
}

/** One near price from the whole text, for a compact card. */
export function firstKrw(text: string): string {
  return findPrices(text)[0]?.label ?? ''
}
