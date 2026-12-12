// The Vercel relay (api/relay.js in this repository) as this app uses it.
//
// Why it exists: inside the Even app's WebView the camera-app callback can be
// dropped, and a locked phone cannot take a photo at all. The relay is a small
// room on the internet named by the wearer's own token:
//
//   1) this app arms the room            POST ?action=arm&token=…&seconds=120
//   2) MacroDroid polls the room, sees "1", takes the photo and uploads it
//                                        POST ?action=photo&token=… (raw image)
//   3) this app takes the photo out      GET  ?action=photo&token=…&raw=1&consume=1
//
// Nothing here talks to the model: the photo goes back through the same
// explainPhoto pipeline as a photo from the phone's own camera.

export const MIN_TOKEN_LENGTH = 6
export const MAX_TOKEN_LENGTH = 200
/** The window the wearer opens with one press of 📡. */
export const RELAY_ARM_SECONDS = 120
/** How often the app asks the room whether a photo has arrived. */
export const RELAY_POLL_MS = 1500
export const RELAY_PATH = '/api/relay'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  const f = (globalThis as { fetch?: typeof fetch }).fetch
  if (!f) return Promise.reject(new Error('fetch is not available here'))
  return f(input, init)
}

function hostIsPlausible(hostname: string): boolean {
  if (!hostname) return false
  if (hostname === 'localhost') return true
  // A LAN relay (http://192.168.0.5:3000) is a legitimate test target.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true
  return hostname.includes('.')
}

function withScheme(text: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text
  // "javascript:alert(1)" must not become "https://javascript:alert(1)".
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return ''
  return `https://${text}`
}

/**
 * The base the wearer pasted, reduced to `scheme://host[:port]` (no path, no
 * trailing slash). A pasted `https://txdenton.vercel.app/api/relay?action=arm`
 * becomes the base again instead of nesting `/api/relay/api/relay`.
 */
export function normalizeRelayUrl(raw: unknown): string {
  let text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return ''
  text = text.replace(/[?#].*$/, '')
  text = text.replace(/\/+$/, '')
  text = text.replace(/\/api\/relay$/i, '')
  text = text.replace(/\/+$/, '')
  const candidate = withScheme(text)
  if (!candidate) return ''
  try {
    const u = new URL(candidate)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    if (!hostIsPlausible(u.hostname)) return ''
    return candidate
  } catch {
    return ''
  }
}

/** A MacroDroid trigger URL keeps its own path and query (only trimmed). */
export function normalizeWebhookUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return ''
  const candidate = withScheme(text)
  if (!candidate) return ''
  try {
    const u = new URL(candidate)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    if (!hostIsPlausible(u.hostname)) return ''
    return candidate
  } catch {
    return ''
  }
}

/** The relay refuses a token shorter than 6 characters; so does this app. */
export function isValidToken(token: unknown): boolean {
  const t = typeof token === 'string' ? token.trim() : ''
  return t.length >= MIN_TOKEN_LENGTH && t.length <= MAX_TOKEN_LENGTH && !/\s/.test(t)
}

/** A fresh room name. 32 hex characters: long enough that nobody guesses it. */
export function generateToken(bytes = 16): string {
  const n = Math.max(8, Math.min(32, bytes))
  const c = (globalThis as { crypto?: Crypto }).crypto
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint8Array(n)
    c.getRandomValues(buf)
    return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
  }
  let out = ''
  while (out.length < n * 2) out += Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
  return out.slice(0, n * 2)
}

/** `https://host/api/relay`, or '' when the address is not usable. */
export function relayEndpoint(base: unknown): string {
  const normalized = normalizeRelayUrl(base)
  return normalized ? `${normalized}${RELAY_PATH}` : ''
}

function query(endpoint: string, params: Record<string, string | number>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) search.set(key, String(value))
  return `${endpoint}?${search.toString()}`
}

export function armUrl(base: unknown, token: string, seconds = RELAY_ARM_SECONDS): string {
  const endpoint = relayEndpoint(base)
  return endpoint ? query(endpoint, { action: 'arm', token, seconds }) : ''
}

export function pollUrl(base: unknown, token: string): string {
  const endpoint = relayEndpoint(base)
  return endpoint ? query(endpoint, { action: 'poll', format: 'json', token }) : ''
}

export function photoUrl(base: unknown, token: string, consume = true): string {
  const endpoint = relayEndpoint(base)
  return endpoint ? query(endpoint, { action: 'photo', token, raw: 1, consume: consume ? 1 : 0 }) : ''
}

export function healthUrl(base: unknown): string {
  const endpoint = relayEndpoint(base)
  return endpoint ? query(endpoint, { action: 'health' }) : ''
}

export interface RelayAnswer {
  ok: boolean
  message?: string
}

/** Opens the 2-minute window. */
export async function armRelay(
  base: unknown,
  token: string,
  seconds = RELAY_ARM_SECONDS,
  f: FetchLike = defaultFetch,
): Promise<RelayAnswer> {
  if (!relayEndpoint(base)) return { ok: false, message: '중계 서버 주소를 확인해 주세요.' }
  if (!isValidToken(token)) return { ok: false, message: `토큰은 ${MIN_TOKEN_LENGTH}자 이상이어야 합니다.` }
  try {
    const res = await f(armUrl(base, token, seconds), { method: 'POST', cache: 'no-store' })
    const data = (await res.json().catch(() => null)) as RelayAnswer | null
    if (!res.ok || !data || data.ok !== true) {
      return {
        ok: false,
        message: data && data.message ? data.message : `중계 서버가 응답하지 않습니다 (${res.status}).`,
      }
    }
    return { ok: true }
  } catch {
    return { ok: false, message: '중계 서버에 연결하지 못했습니다. 주소와 인터넷을 확인하세요.' }
  }
}

/**
 * Closes the window early. Without this the room stays open for its full two
 * minutes after the wearer cancels, and MacroDroid would still take a photo
 * nobody is waiting for.
 */
export async function disarmRelay(
  base: unknown,
  token: string,
  f: FetchLike = defaultFetch,
): Promise<RelayAnswer> {
  const endpoint = relayEndpoint(base)
  if (!endpoint || !isValidToken(token)) return { ok: false, message: '중계 서버 주소와 토큰을 확인해 주세요.' }
  try {
    const res = await f(query(endpoint, { action: 'disarm', token }), { method: 'POST', cache: 'no-store' })
    return res.ok ? { ok: true } : { ok: false, message: `중계 서버가 응답하지 않습니다 (${res.status}).` }
  } catch {
    return { ok: false, message: '중계 서버에 연결하지 못했습니다.' }
  }
}

export interface RelayStatus {  ok: boolean
  armed: boolean
  hasPhoto: boolean
  /** Milliseconds left in the window, 0 when it is closed. */
  remainingMs: number
  message?: string
}

/** Whether the room is still open and whether a photo is already waiting. */
export async function pollRelay(
  base: unknown,
  token: string,
  f: FetchLike = defaultFetch,
): Promise<RelayStatus> {
  const url = pollUrl(base, token)
  if (!url) return { ok: false, armed: false, hasPhoto: false, remainingMs: 0, message: '중계 서버 주소를 확인해 주세요.' }
  if (!isValidToken(token)) {
    return { ok: false, armed: false, hasPhoto: false, remainingMs: 0, message: `토큰은 ${MIN_TOKEN_LENGTH}자 이상이어야 합니다.` }
  }
  try {
    const res = await f(url, { cache: 'no-store' })
    const data = (await res.json().catch(() => null)) as (Partial<RelayStatus> & { message?: string }) | null
    if (!res.ok || !data || data.ok !== true) {
      return {
        ok: false,
        armed: false,
        hasPhoto: false,
        remainingMs: 0,
        message: data && data.message ? data.message : `중계 서버가 응답하지 않습니다 (${res.status}).`,
      }
    }
    return {
      ok: true,
      armed: data.armed === true,
      hasPhoto: data.hasPhoto === true,
      remainingMs: Number.isFinite(Number(data.remainingMs)) ? Math.max(0, Number(data.remainingMs)) : 0,
    }
  } catch {
    return { ok: false, armed: false, hasPhoto: false, remainingMs: 0, message: '중계 서버에 연결하지 못했습니다.' }
  }
}

export interface RelayPhoto {
  ok: boolean
  /** The relay's own data URL, when it answered with JSON instead of bytes. */
  dataUrl?: string
  /** Raw image bytes, to be shrunk like a phone photo. */
  blob?: Blob
  message?: string
}

/**
 * Takes the waiting photo out of the room. `raw=1` gives the bytes so they go
 * through the same downscale as a camera photo; a JSON answer (nothing waiting)
 * carries the data URL instead.
 */
export async function fetchRelayPhoto(
  base: unknown,
  token: string,
  f: FetchLike = defaultFetch,
): Promise<RelayPhoto> {
  const url = photoUrl(base, token, true)
  if (!url) return { ok: false, message: '중계 서버 주소를 확인해 주세요.' }
  try {
    const res = await f(url, { cache: 'no-store' })
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { message?: string } | null
      return { ok: false, message: data && data.message ? data.message : `사진을 받지 못했습니다 (${res.status}).` }
    }
    const type = (res.headers?.get?.('content-type') ?? '').toLowerCase()
    if (type.startsWith('image/')) {
      const blob = await res.blob()
      if (!blob || !(blob.size > 0)) return { ok: false, message: '중계 서버의 사진이 비어 있습니다.' }
      return { ok: true, blob }
    }
    const data = (await res.json().catch(() => null)) as { hasPhoto?: boolean; dataUrl?: string; message?: string } | null
    if (data && data.hasPhoto === true && typeof data.dataUrl === 'string' && /^data:image\//i.test(data.dataUrl)) {
      return { ok: true, dataUrl: data.dataUrl }
    }
    return { ok: false, message: (data && data.message) || '중계 서버에 사진이 없습니다.' }
  } catch {
    return { ok: false, message: '중계 서버에서 사진을 받지 못했습니다. 인터넷을 확인하세요.' }
  }
}

export interface RelayHealth extends RelayAnswer {
  service?: string
  version?: string
}

/** The “중계 서버 확인” button: proves the address and says how it stores state. */
export async function checkRelay(base: unknown, f: FetchLike = defaultFetch): Promise<RelayHealth> {
  const url = healthUrl(base)
  if (!url) return { ok: false, message: '중계 서버 주소를 확인해 주세요.' }
  try {
    const res = await f(url, { cache: 'no-store' })
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; service?: string; version?: string; kv?: boolean; store?: string; message?: string }
      | null
    if (!res.ok || !data || data.ok !== true) {
      return {
        ok: false,
        message: (data && data.message) || `중계 서버가 응답하지 않습니다 (${res.status}). 주소를 확인하세요.`,
      }
    }
    const durable = data.kv === true || data.store === 'kv'
    return {
      ok: true,
      service: data.service,
      version: data.version,
      message: `중계 서버 연결됨 · ${durable ? 'KV 저장소' : '메모리 저장소 (사진이 사라질 수 있어요)'}${
        data.version ? ` · v${data.version}` : ''
      }`,
    }
  } catch {
    return { ok: false, message: '중계 서버에 연결하지 못했습니다. 주소와 인터넷을 확인하세요.' }
  }
}

/**
 * The body that asks MacroDroid to stop the line it is reading. The macro
 * compares the body it stored and runs its “음성 중지” action for this one.
 */
export const STOP_BODY = '__STOP__'

/**
 * The type the line is sent as. `text/plain` is a CORS-safelisted value, so the
 * request stays “simple” (no preflight) and the WebView sends it as it is.
 */
export const WEBHOOK_CONTENT_TYPE = 'text/plain;charset=UTF-8'

/**
 * Hands one line to the MacroDroid trigger as the POST **body**.
 *
 * 1.0.3 sent `GET <웹훅>?text=…`, and MacroDroid's webhook trigger reads a GET
 * into `{webhook_query_params}`, so its text variable came out as `"Text"` or
 * `"text=…"` instead of the narration. A POST whose body is the plain line —
 * `text/plain` is CORS-safelisted, so this stays a simple request with no
 * preflight in the Even WebView — lets the macro's “문자열 변수에 본문 저장”
 * receive the clean UTF-8 text, with no prefix and no URL encoding.
 *
 * `no-cors` because the macro only needs the hit: reading a cross-origin answer
 * is blocked here and nothing uses it.
 */
export async function postWebhook(
  url: unknown,
  body: string,
  f: FetchLike = defaultFetch,
): Promise<RelayAnswer> {
  const target = normalizeWebhookUrl(url)
  if (!target) return { ok: false, message: 'MacroDroid 웹훅 주소를 확인해 주세요.' }
  try {
    await f(target, {
      method: 'POST',
      mode: 'no-cors',
      cache: 'no-store',
      headers: { 'Content-Type': WEBHOOK_CONTENT_TYPE },
      body,
    })
    return { ok: true }
  } catch {
    return { ok: false, message: 'MacroDroid 웹훅을 부르지 못했습니다. 주소와 인터넷을 확인하세요.' }
  }
}

/**
 * Hands the narration to MacroDroid so the phone speaks it natively — the Even
 * WebView has no speech engine, and a phone in a pocket still has one.
 */
export async function sendSpeechWebhook(
  url: unknown,
  text: string,
  f: FetchLike = defaultFetch,
): Promise<RelayAnswer> {
  const line = text.trim()
  if (!line) return { ok: false, message: '읽을 해설이 없습니다.' }
  return postWebhook(url, line, f)
}

/**
 * Cuts a line MacroDroid is already reading. Only the phone can stop its own
 * speech, so 정지 in the Even WebView sends this instead of giving up.
 */
export async function sendStopWebhook(
  url: unknown,
  f: FetchLike = defaultFetch,
): Promise<RelayAnswer> {
  return postWebhook(url, STOP_BODY, f)
}
