// The Vercel relay client (1.3.6): addresses, room names, and the four calls
// that open, watch, take from and close the room — plus the MacroDroid webhook
// that reads a line through the phone.
import { describe, expect, it } from 'vitest'
import {
  MIN_TOKEN_LENGTH,
  RELAY_ARM_SECONDS,
  RELAY_PATH,
  STOP_BODY,
  WEBHOOK_CONTENT_TYPE,
  armRelay,
  armUrl,
  checkRelay,
  disarmRelay,
  fetchRelayPhoto,
  generateToken,
  healthUrl,
  isValidToken,
  normalizeRelayUrl,
  normalizeWebhookUrl,
  photoUrl,
  pollRelay,
  pollUrl,
  postWebhook,
  relayEndpoint,
  sendSpeechWebhook,
  sendStopWebhook,
} from '../src/relay'

type Call = { url: string; init?: RequestInit }
type Handler = (call: Call) => Response | Promise<Response>

function fakeFetch(handler: Handler) {
  const calls: Call[] = []
  const f = async (url: string, init?: RequestInit) => {
    const call = { url, init }
    calls.push(call)
    return handler(call)
  }
  return { f, calls }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('normalizeRelayUrl', () => {
  it('accepts a bare host and adds https', () => {
    expect(normalizeRelayUrl('txdenton.vercel.app')).toBe('https://txdenton.vercel.app')
    expect(normalizeRelayUrl(' https://txdenton.vercel.app/ ')).toBe('https://txdenton.vercel.app')
  })

  it('reduces a pasted endpoint back to the base instead of nesting it', () => {
    expect(normalizeRelayUrl('https://txdenton.vercel.app/api/relay')).toBe('https://txdenton.vercel.app')
    expect(normalizeRelayUrl('https://txdenton.vercel.app/api/relay?action=arm&token=abcdef')).toBe(
      'https://txdenton.vercel.app',
    )
  })

  it('keeps a LAN address for testing and a port', () => {
    expect(normalizeRelayUrl('http://192.168.0.5:3000')).toBe('http://192.168.0.5:3000')
    expect(normalizeRelayUrl('http://localhost:3000/')).toBe('http://localhost:3000')
    // `localhost:3000` reads as a scheme, not a host, so it is refused rather
    // than guessed at.
    expect(normalizeRelayUrl('localhost:3000')).toBe('')
  })

  it('refuses anything that is not an http(s) address', () => {
    expect(normalizeRelayUrl('')).toBe('')
    expect(normalizeRelayUrl('   ')).toBe('')
    expect(normalizeRelayUrl('javascript:alert(1)')).toBe('')
    expect(normalizeRelayUrl('ftp://example.com')).toBe('')
    expect(normalizeRelayUrl('nodots')).toBe('')
    expect(normalizeRelayUrl(42)).toBe('')
  })
})

describe('normalizeWebhookUrl', () => {
  it('keeps the path and the query a MacroDroid trigger needs', () => {
    expect(normalizeWebhookUrl('https://trigger.macrodroid.com/abc/def')).toBe(
      'https://trigger.macrodroid.com/abc/def',
    )
    expect(normalizeWebhookUrl('trigger.macrodroid.com/abc?id=1')).toBe(
      'https://trigger.macrodroid.com/abc?id=1',
    )
  })

  it('refuses a non-http address', () => {
    expect(normalizeWebhookUrl('javascript:alert(1)')).toBe('')
    expect(normalizeWebhookUrl('')).toBe('')
  })
})

describe('tokens', () => {
  it('needs six characters and no whitespace', () => {
    expect(isValidToken('12345')).toBe(false)
    expect(isValidToken('123456')).toBe(true)
    expect(isValidToken('has space')).toBe(false)
    expect(isValidToken('')).toBe(false)
    expect(isValidToken('x'.repeat(201))).toBe(false)
    expect(MIN_TOKEN_LENGTH).toBe(6)
  })

  it('makes a long random room name', () => {
    const a = generateToken()
    const b = generateToken()
    expect(a).toMatch(/^[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
    expect(isValidToken(a)).toBe(true)
  })
})

describe('endpoints', () => {
  it('builds the relay path from the base', () => {
    expect(relayEndpoint('https://txdenton.vercel.app')).toBe(`https://txdenton.vercel.app${RELAY_PATH}`)
    expect(relayEndpoint('')).toBe('')
  })

  it('arms for two minutes by default', () => {
    const url = new URL(armUrl('https://txdenton.vercel.app', 'abcdef', RELAY_ARM_SECONDS))
    expect(url.pathname).toBe(RELAY_PATH)
    expect(url.searchParams.get('action')).toBe('arm')
    expect(url.searchParams.get('token')).toBe('abcdef')
    expect(url.searchParams.get('seconds')).toBe('120')
  })

  it('asks for a JSON poll and a raw, consuming photo', () => {
    const poll = new URL(pollUrl('https://txdenton.vercel.app', 'abcdef'))
    expect(poll.searchParams.get('action')).toBe('poll')
    expect(poll.searchParams.get('format')).toBe('json')

    const photo = new URL(photoUrl('https://txdenton.vercel.app', 'abcdef'))
    expect(photo.searchParams.get('action')).toBe('photo')
    expect(photo.searchParams.get('raw')).toBe('1')
    expect(photo.searchParams.get('consume')).toBe('1')

    expect(new URL(healthUrl('https://txdenton.vercel.app')).searchParams.get('action')).toBe('health')
  })
})

describe('armRelay', () => {
  it('opens the room with a POST', async () => {
    const { f, calls } = fakeFetch(() => json({ ok: true }))
    await expect(armRelay('https://txdenton.vercel.app', 'abcdef', 120, f)).resolves.toEqual({ ok: true })
    expect(calls[0].init?.method).toBe('POST')
    expect(calls[0].url).toContain('action=arm')
  })

  it('says why when the server refuses or the network is down', async () => {
    const refused = fakeFetch(() => json({ ok: false, message: '방이 가득 찼습니다' }, 409))
    await expect(armRelay('https://txdenton.vercel.app', 'abcdef', 120, refused.f)).resolves.toEqual({
      ok: false,
      message: '방이 가득 찼습니다',
    })

    const broken = fakeFetch(() => {
      throw new Error('offline')
    })
    const answer = await armRelay('https://txdenton.vercel.app', 'abcdef', 120, broken.f)
    expect(answer.ok).toBe(false)
    expect(answer.message).toContain('중계 서버에 연결하지 못했습니다')
  })

  it('checks the address and the token before sending anything', async () => {
    const { f, calls } = fakeFetch(() => json({ ok: true }))
    expect((await armRelay('', 'abcdef', 120, f)).ok).toBe(false)
    expect((await armRelay('https://txdenton.vercel.app', '123', 120, f)).ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
})

describe('disarmRelay', () => {
  it('closes the room so MacroDroid does not photograph for nobody', async () => {
    const { f, calls } = fakeFetch(() => json({ ok: true }))
    await expect(disarmRelay('https://txdenton.vercel.app', 'abcdef', f)).resolves.toEqual({ ok: true })
    expect(calls[0].init?.method).toBe('POST')
    expect(calls[0].url).toContain('action=disarm')
  })
})

describe('pollRelay', () => {
  it('reports the window and whether a photo is waiting', async () => {
    const { f } = fakeFetch(() => json({ ok: true, armed: true, hasPhoto: true, remainingMs: 4200.5 }))
    await expect(pollRelay('https://txdenton.vercel.app', 'abcdef', f)).resolves.toEqual({
      ok: true,
      armed: true,
      hasPhoto: true,
      remainingMs: 4200.5,
    })
  })

  it('treats a closed or malformed window as closed', async () => {
    const { f } = fakeFetch(() => json({ ok: true }))
    expect(await pollRelay('https://txdenton.vercel.app', 'abcdef', f)).toMatchObject({
      ok: true,
      armed: false,
      hasPhoto: false,
      remainingMs: 0,
    })
  })

  it('survives a server that answers with nothing', async () => {
    const { f } = fakeFetch(() => new Response('not json', { status: 502 }))
    const status = await pollRelay('https://txdenton.vercel.app', 'abcdef', f)
    expect(status.ok).toBe(false)
    expect(status.armed).toBe(false)
    expect(status.message).toContain('502')
  })
})

describe('fetchRelayPhoto', () => {
  it('hands over the raw bytes so they shrink like a camera photo', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4])
    const { f } = fakeFetch(() => new Response(bytes, { status: 200, headers: { 'content-type': 'image/jpeg' } }))
    const photo = await fetchRelayPhoto('https://txdenton.vercel.app', 'abcdef', f)
    expect(photo.ok).toBe(true)
    expect(photo.blob?.size).toBe(4)
    expect(photo.dataUrl).toBeUndefined()
  })

  it('takes a data URL when the server answers with JSON', async () => {
    const { f } = fakeFetch(() =>
      json({ ok: true, hasPhoto: true, dataUrl: 'data:image/jpeg;base64,AAAA' }),
    )
    const photo = await fetchRelayPhoto('https://txdenton.vercel.app', 'abcdef', f)
    expect(photo).toMatchObject({ ok: true, dataUrl: 'data:image/jpeg;base64,AAAA' })
  })

  it('says when there is no photo or the answer is broken', async () => {
    const empty = fakeFetch(() => json({ ok: true, hasPhoto: false, message: '사진이 없습니다' }))
    expect((await fetchRelayPhoto('https://txdenton.vercel.app', 'abcdef', empty.f)).message).toBe(
      '사진이 없습니다',
    )

    const emptyBlob = fakeFetch(() => new Response(new Uint8Array([]), { headers: { 'content-type': 'image/png' } }))
    expect(await fetchRelayPhoto('https://txdenton.vercel.app', 'abcdef', emptyBlob.f)).toMatchObject({
      ok: false,
    })
  })
})

describe('checkRelay', () => {
  it('names the storage the relay uses', async () => {
    const kv = fakeFetch(() => json({ ok: true, service: 'relay', version: '1.2', kv: true }))
    const answer = await checkRelay('https://txdenton.vercel.app', kv.f)
    expect(answer.ok).toBe(true)
    expect(answer.message).toContain('KV 저장소')
    expect(answer.message).toContain('v1.2')

    const memory = fakeFetch(() => json({ ok: true, service: 'relay' }))
    expect((await checkRelay('https://txdenton.vercel.app', memory.f)).message).toContain('메모리 저장소')
  })

  it('passes on the server\'s own words when it refuses', async () => {
    const { f } = fakeFetch(() => json({ ok: false, message: '주소 오류' }, 404))
    expect(await checkRelay('https://txdenton.vercel.app', f)).toMatchObject({ ok: false, message: '주소 오류' })
  })
})

describe('MacroDroid webhook', () => {
  it('POSTs the plain line as the body, with a CORS-safelisted type', async () => {
    const { f, calls } = fakeFetch(() => new Response('', { status: 200 }))
    await expect(postWebhook('https://trigger.macrodroid.com/a/b', '안녕하세요', f)).resolves.toEqual({ ok: true })
    expect(calls[0].url).toBe('https://trigger.macrodroid.com/a/b')
    expect(calls[0].init).toMatchObject({
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': WEBHOOK_CONTENT_TYPE },
      body: '안녕하세요',
    })
  })

  it('trims the line and refuses an empty one', async () => {
    const { f, calls } = fakeFetch(() => new Response('', { status: 200 }))
    await sendSpeechWebhook('https://trigger.macrodroid.com/a/b', '  읽을 말  ', f)
    expect(calls[0].init?.body).toBe('읽을 말')
    expect((await sendSpeechWebhook('https://trigger.macrodroid.com/a/b', '   ', f)).ok).toBe(false)
  })

  it('sends the stop body the macro compares against', async () => {
    const { f, calls } = fakeFetch(() => new Response('', { status: 200 }))
    await sendStopWebhook('https://trigger.macrodroid.com/a/b', f)
    expect(calls[0].init?.body).toBe(STOP_BODY)
    expect(STOP_BODY).toBe('__STOP__')
  })

  it('says so when the address is unusable or the request fails', async () => {
    const ok = fakeFetch(() => new Response('', { status: 200 }))
    expect((await postWebhook('nope', 'x', ok.f)).message).toContain('웹훅 주소')

    const broken = fakeFetch(() => {
      throw new Error('offline')
    })
    const answer = await postWebhook('https://trigger.macrodroid.com/a/b', 'x', broken.f)
    expect(answer.ok).toBe(false)
    expect(answer.message).toContain('웹훅을 부르지 못했습니다')
  })
})

describe('relay flow', () => {
  it('arms, polls, takes the photo and closes the room', async () => {
    const seen: string[] = []
    const { f, calls } = fakeFetch(({ url }) => {
      const action = new URL(url).searchParams.get('action')
      seen.push(action ?? '')
      if (action === 'arm') return json({ ok: true })
      if (action === 'poll') return json({ ok: true, armed: true, hasPhoto: true, remainingMs: 1000 })
      if (action === 'photo')
        return new Response(new Uint8Array([9, 9]), { headers: { 'content-type': 'image/jpeg' } })
      return json({ ok: true })
    })

    expect((await armRelay('https://txdenton.vercel.app', 'abcdef', 120, f)).ok).toBe(true)
    const status = await pollRelay('https://txdenton.vercel.app', 'abcdef', f)
    expect(status.hasPhoto).toBe(true)
    const photo = await fetchRelayPhoto('https://txdenton.vercel.app', 'abcdef', f)
    expect(photo.blob?.size).toBe(2)
    await disarmRelay('https://txdenton.vercel.app', 'abcdef', f)

    expect(seen).toEqual(['arm', 'poll', 'photo', 'disarm'])
    expect(calls.every((c) => c.url.startsWith('https://txdenton.vercel.app/api/relay?'))).toBe(true)
  })
})
