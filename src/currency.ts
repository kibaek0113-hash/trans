// Local money → Korean won, for the phone card.
//
// A traveler reads "35만 동" and still has to do the arithmetic before knowing
// whether a bowl of phở is cheap. This module finds prices and currency
// mentions in the Korean translation and appends a clean Korean-won note:
//
//   35만 동 → 35만 동 (약 1.8만 원)
//   $20     → $20 (약 2.8만 원)
//
// The rates below are 2026 reference values (1,000đ ≈ 50.5원, $1 ≈ 1,420원,
// 100¥ ≈ 940원, 1€ ≈ 1,500원, 1฿ ≈ 41원, 1¥ ≈ 196원); they are close enough to
// tell cheap from expensive, and the note always says "약" (about).
//
// 1.3.6: those values are the fallback now. On startup (and on a manual or
// silent refresh) the app asks a free, keyless, CORS-open API for today's rates
// and every conversion below uses them; when the phone is offline or the answer
// does not arrive, the 2026 table is still there and the note says so.

export type CurrencyCode = 'VND' | 'USD' | 'JPY' | 'EUR' | 'THB' | 'CNY'

export const CURRENCY_CODES: CurrencyCode[] = ['VND', 'USD', 'JPY', 'EUR', 'THB', 'CNY']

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
  const body =
    `1,000동 ≈ ${rateFigure('VND')}원 · 1달러 ≈ ${rateFigure('USD')}원 · ` +
    `100엔 ≈ ${rateFigure('JPY')}원 · 1유로 ≈ ${rateFigure('EUR')}원 · ` +
    `1바트 ≈ ${rateFigure('THB')}원 · 1위안 ≈ ${rateFigure('CNY')}원`
  return rateSource === 'live'
    ? `실시간 환율 적용 (${rateUpdatedAt} 기준, open.er-api.com): ${body}`
    : `기준 환율: ${body} (2026년 기준, 약식 — 실시간 환율을 받지 못했습니다)`
}

// ── Live rates (1.3.6) ──────────────────────────────────────────────────────
//
// `https://open.er-api.com/v6/latest/KRW` needs no key and answers with
// `Access-Control-Allow-Origin: *`, so the Even WebView can read it. Its
// `rates` are "1 KRW = X of that currency", the inverse of what this module
// wants (won for one unit).
//
// The static table above is never replaced, only used until (and whenever) the
// network fails: a conversion that silently disappeared would be worse than a
// slightly stale one.

export const RATES_URL = 'https://open.er-api.com/v6/latest/KRW'
export const RATES_TIMEOUT_MS = 4500

/** `live` = fetched this session; `fallback` = the 2026 reference table. */
export type RateSource = 'live' | 'fallback'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  const f = (globalThis as { fetch?: typeof fetch }).fetch
  if (!f) return Promise.reject(new Error('fetch is not available here'))
  return f(input, init)
}

function staticRates(): Record<CurrencyCode, number> {
  const out = {} as Record<CurrencyCode, number>
  for (const code of CURRENCY_CODES) out[code] = CURRENCY_RATES[code].krwPerUnit
  return out
}

let activeRates: Record<CurrencyCode, number> = staticRates()
let rateSource: RateSource = 'fallback'
/** Local clock time of the last live answer, e.g. `12/13 04:02`. */
let rateUpdatedAt = ''

/** Won for one unit of `code` — live when fetched, the 2026 table otherwise. */
export function krwPerUnit(code: CurrencyCode): number {
  const live = activeRates[code]
  return Number.isFinite(live) && live > 0 ? live : CURRENCY_RATES[code].krwPerUnit
}

export function ratesSource(): RateSource {
  return rateSource
}

/** `12/13 04:02` for a live fetch, `''` for the fallback table. */
export function ratesUpdatedAt(): string {
  return rateSource === 'live' ? rateUpdatedAt : ''
}

/** Back to the 2026 table. Used by tests; nothing in the app calls it. */
export function resetRates(): void {
  activeRates = staticRates()
  rateSource = 'fallback'
  rateUpdatedAt = ''
}

export interface ParsedRates {
  /** Won for one unit, for every currency this app converts. */
  rates: Record<CurrencyCode, number>
  /** When the provider says it updated (ms epoch), else the local clock. */
  updatedAt: number
}

/**
 * Reads the provider's payload. `null` for anything that is not a complete,
 * plausible set — a partial answer must not leave one currency unconverted.
 */
export function parseRates(payload: unknown, now = Date.now()): ParsedRates | null {
  const data = payload as
    | { result?: unknown; rates?: Record<string, unknown>; time_last_update_utc?: unknown }
    | null
  if (!data || typeof data !== 'object') return null
  if (data.result !== 'success' || !data.rates || typeof data.rates !== 'object') return null
  const rates = {} as Record<CurrencyCode, number>
  for (const code of CURRENCY_CODES) {
    const perKrw = Number((data.rates as Record<string, unknown>)[code])
    if (!Number.isFinite(perKrw) || perKrw <= 0) return null
    const won = 1 / perKrw
    // Outside this window it is a broken payload, not a market.
    if (!(won > 0.0001 && won < 1_000_000)) return null
    rates[code] = won
  }
  const stamp = typeof data.time_last_update_utc === 'string' ? Date.parse(data.time_last_update_utc) : NaN
  return { rates, updatedAt: Number.isFinite(stamp) ? stamp : now }
}

/** `12/13 04:02` in the wearer's own clock. */
export function formatRateTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

/** Keeps a parsed answer as the rates every conversion uses from now on. */
export function applyRates(parsed: ParsedRates): void {
  activeRates = { ...staticRates(), ...parsed.rates }
  rateSource = 'live'
  rateUpdatedAt = formatRateTime(parsed.updatedAt)
}

/** The won figure as the note prints it: 1,000동 / 100엔 / 1달러 … */
function rateFigure(code: CurrencyCode): string {
  const won = krwPerUnit(code)
  if (code === 'VND') return trimDecimal(won * 1000)
  if (code === 'JPY') return withCommas(won * 100)
  return withCommas(won)
}

export interface RatesResult {
  ok: boolean
  source: RateSource
  /** A line for the phone screen. */
  message: string
}

/**
 * Fetches the live rates and keeps them. Never throws: a timeout, an offline
 * phone or a changed payload leaves the earlier rates in place and says so.
 */
export async function fetchLiveRates(
  f: FetchLike = defaultFetch,
  timeoutMs = RATES_TIMEOUT_MS,
): Promise<RatesResult> {
  const Controller = (globalThis as { AbortController?: typeof AbortController }).AbortController
  const controller = Controller ? new Controller() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  ;(timer as unknown as { unref?: () => void })?.unref?.()
  const fellBack = () =>
    rateSource === 'live' ? '마지막으로 받은 환율로 계산합니다.' : '저장된 기준 환율로 계산합니다.'
  try {
    const res = await f(RATES_URL, { cache: 'no-store', signal: controller?.signal })
    if (!res.ok) {
      return { ok: false, source: rateSource, message: `실시간 환율을 받지 못했습니다 (${res.status}). ${fellBack()}` }
    }
    const parsed = parseRates(await res.json().catch(() => null))
    if (!parsed) {
      return { ok: false, source: rateSource, message: `실시간 환율 형식이 달라 받지 못했습니다. ${fellBack()}` }
    }
    applyRates(parsed)
    return { ok: true, source: 'live', message: `실시간 환율을 받았습니다 · 1,000동 ≈ ${rateFigure('VND')}원` }
  } catch {
    return {
      ok: false,
      source: rateSource,
      message: `실시간 환율을 받지 못했습니다(인터넷 또는 시간 초과). ${fellBack()}`,
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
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
    const won = amount * krwPerUnit(currency)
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
