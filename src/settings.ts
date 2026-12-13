import { GEMINI_DEFAULT_MODEL } from './gemini'
import { GEMINI_LIVE_MODEL } from './gemini-live'
import { DEEPGRAM_MODEL } from './deepgram'
import { GROQ_CHAT_MODEL, GROQ_STT_MODEL } from './groq'
import { DEFAULT_TARGET_LANG, isLanguageCode } from './languages'
import type { LensDensity, LensOrder } from './lens'
import type { ListenScene, Sensitivity } from './vad'
import { isValidToken, normalizeRelayUrl, normalizeWebhookUrl } from './relay'

export type MicSource = 'glasses' | 'phone' | 'browser'

/**
 * Which service does speech recognition + translation.
 * - deepgram: live WebSocket recognition (about 0.5 s behind the speaker).
 * - gemini-live: 1.3.9 — Gemini 4 Live 통역 translates while the other person
 *   still speaks and returns Korean speech + subtitles in one stream.
 * - groq / gemini: one finished sentence at a time, uploaded as audio.
 */
export type Engine = 'deepgram' | 'gemini-live' | 'groq' | 'gemini'

/** What the lens is allowed to show. */
export type Mode = 'vnOnly' | 'both'

export interface Settings {
  engine: Engine
  /**
   * The language the other person speaks: a catalog code (`vi`, `de`, `ja` …) or
   * `auto` to let the engine detect it. 1.3.4 made this a setting; `vi` stays the
   * default so an upgraded install behaves exactly as before.
   */
  targetLang: string
  /** Deepgram key (console.deepgram.com). Live recognition; free credit. */
  deepgramKey: string
  deepgramModel: string
  /** Groq key (console.groq.com/keys). Free, no card, works in Vietnam. */
  groqKey: string
  groqSttModel: string
  groqChatModel: string
  /** Google AI Studio key (Gemini). Stored on this device only. */
  geminiKey: string
  geminiModel: string
  /**
   * 1.3.9 model id for the Gemini 4 Live translation engine. Normally the
   * default; kept as a setting so a renamed model needs no new version.
   */
  geminiLiveModel: string
  micSource: MicSource
  /** How easily quiet speech starts an utterance. */
  sensitivity: Sensitivity
  /** Conversation at the table, or a TV/broadcast heard from far away. */
  listenScene: ListenScene
  /** Update the lens while someone is still speaking (simultaneous mode). */
  livePreview: boolean
  /** vnOnly: lens gets Vietnamese speech only. both: my Korean also gets a phone card. */
  mode: Mode
  /** Lens shows the Vietnamese original together with its Korean translation. */
  bilingualLens: boolean
  /** Which line comes first when both are shown. */
  lensOrder: LensOrder
  /** Advanced: also print what I said (Korean) on the lens. */
  showMineOnLens: boolean
  /** Read the other person's Korean translation aloud (speechSynthesis). */
  ttsKo: boolean
  /** Read my Korean, in the other person's language, aloud for them. */
  ttsTarget: boolean
  /** Speaking rate for both voice-reading directions. */
  ttsRate: number
  /**
   * How much of the conversation the lens carries. `compact` (1.3.5 default)
   * keeps the newest 4 lines so the field of view stays clean while walking;
   * `full` keeps the 9 lines that fit.
   */
  lensDensity: LensDensity
  /** 💬 Suggest two replies to the other person's sentence, with 한글 발음. */
  showReplies: boolean
  /** 💰 Append `(약 1.8만 원)` after a price in the translation. */
  showKrw: boolean
  /**
   * Seconds of silence after which only the lens is blanked (0 = never). The
   * phone keeps the whole conversation; this is for the wearer's field of view.
   */
  autoClearSec: number
  /**
   * 1.3.6 Vercel relay base, e.g. `https://txdenton.vercel.app` ('' = off). With
   * it and a token, the phone may be locked while MacroDroid takes the photo.
   */
  relayUrl: string
  /** This phone's room name on the relay; 6+ characters, made on the phone. */
  relayToken: string
  /** MacroDroid trigger URL that reads a line through the phone's own voice. */
  ttsWebhookUrl: string
}

export const SETTINGS_KEY = 'vn-only-trans.settings.v1'

/**
 * Translation models older builds shipped as their default. A Groq project may
 * block one of them, and a saved value that still equals one is that old
 * default rather than a choice the wearer made, so it moves to the current one.
 */
const LEGACY_GROQ_CHAT_MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  // Groq shut these down (Maverick 2026-03-09, Scout 2026-07-17); a device that
  // saved 1.3.3's default must not keep asking for a model that no longer exists.
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
]

export const DEFAULT_SETTINGS: Settings = {
  // Deepgram streams while the other person is still speaking, but it needs a
  // key with free credit; Groq stays the default for a fresh install because it
  // is free and needs no card.
  engine: 'groq',
  targetLang: DEFAULT_TARGET_LANG,
  deepgramKey: '',
  deepgramModel: DEEPGRAM_MODEL,
  groqKey: '',
  groqSttModel: GROQ_STT_MODEL,
  groqChatModel: GROQ_CHAT_MODEL,
  geminiKey: '',
  geminiModel: GEMINI_DEFAULT_MODEL,
  geminiLiveModel: GEMINI_LIVE_MODEL,
  // The glasses mic struggles in a noisy street; the phone mic is the safe default.
  micSource: 'phone',
  sensitivity: 'high',
  listenScene: 'conversation',
  livePreview: true,
  mode: 'vnOnly',
  // 1.3.2: the wearer asked for the Vietnamese original and the Korean
  // translation to sit on the lens together, original first.
  bilingualLens: true,
  lensOrder: 'vi-ko',
  showMineOnLens: false,
  // 1.3.3: voice reading is opt-in. It shares the phone's own TTS voices, so it
  // costs nothing and works with Bluetooth earbuds, but a silent start is the
  // safe default in a shop or on the street.
  ttsKo: false,
  ttsTarget: false,
  ttsRate: 1.05,
  // 1.3.5: the wearer said the lens carried too much text at once, so the
  // default is the short window and the 9-line log is the opt-in.
  lensDensity: 'compact',
  showReplies: false,
  showKrw: true,
  autoClearSec: 10,
  // 1.3.6: the relay and the MacroDroid voice are opt-in; both start empty and
  // nothing is sent anywhere until the wearer pastes an address.
  relayUrl: '',
  relayToken: '',
  ttsWebhookUrl: '',
}

export function parseSettings(raw: string | null | undefined): Settings {
  if (!raw) return { ...DEFAULT_SETTINGS }
  try {
    const obj = JSON.parse(raw) as Partial<Settings>
    const s = { ...DEFAULT_SETTINGS, ...obj }
    // Settings saved before the Groq upgrade: keep the key that user already has
    // and switch the mic to the phone, which is what the old build could not do well.
    const legacy = !('engine' in obj)
    if (legacy) {
      if (!s.groqKey && s.geminiKey) s.engine = 'gemini'
      s.micSource = 'phone'
    }
    // A code this build does not know (or a hand-edited value) falls back to the
    // language the app shipped with rather than breaking recognition.
    if (!isLanguageCode(s.targetLang)) s.targetLang = DEFAULT_TARGET_LANG
    if (s.engine !== 'groq' && s.engine !== 'gemini' && s.engine !== 'deepgram' && s.engine !== 'gemini-live') {
      s.engine = 'groq'
    }
    if (!['glasses', 'phone', 'browser'].includes(s.micSource)) s.micSource = 'phone'
    if (!['high', 'normal', 'low'].includes(s.sensitivity)) s.sensitivity = 'high'
    if (s.listenScene !== 'broadcast' && s.listenScene !== 'conversation') s.listenScene = 'conversation'
    if (s.mode !== 'vnOnly' && s.mode !== 'both') s.mode = 'vnOnly'
    s.groqKey = typeof s.groqKey === 'string' ? s.groqKey.trim() : ''
    s.geminiKey = typeof s.geminiKey === 'string' ? s.geminiKey.trim() : ''
    s.deepgramKey = typeof s.deepgramKey === 'string' ? s.deepgramKey.trim() : ''
    if (typeof s.deepgramModel !== 'string' || !s.deepgramModel.trim()) s.deepgramModel = DEEPGRAM_MODEL
    if (typeof s.groqSttModel !== 'string' || !s.groqSttModel.trim()) s.groqSttModel = GROQ_STT_MODEL
    if (typeof s.groqChatModel !== 'string' || !s.groqChatModel.trim()) s.groqChatModel = GROQ_CHAT_MODEL
    // The old builds hard-coded this model and some Groq projects block it, so a
    // saved value still equal to it is the old default, not a choice: move on to
    // the current best model. 1.3.0's default (llama-3.1-8b-instant) is migrated
    // the same way, so an existing install picks up the better translation.
    if (LEGACY_GROQ_CHAT_MODELS.includes(s.groqChatModel)) s.groqChatModel = GROQ_CHAT_MODEL
    if (typeof s.geminiModel !== 'string' || !s.geminiModel.trim()) s.geminiModel = GEMINI_DEFAULT_MODEL
    if (typeof s.geminiLiveModel !== 'string' || !s.geminiLiveModel.trim()) s.geminiLiveModel = GEMINI_LIVE_MODEL
    // A Groq engine with an empty Groq key but a saved Gemini key would look
    // broken; fall back to the key the user actually has.
    if (s.engine === 'groq' && !s.groqKey.trim() && s.geminiKey.trim()) s.engine = 'gemini'
    s.livePreview = s.livePreview !== false
    // Older installs have no bilingual key: they get the bilingual lens too,
    // which is what this version was asked for. A saved false stays false.
    s.bilingualLens = s.bilingualLens !== false
    s.lensOrder = s.lensOrder === 'ko-vi' ? 'ko-vi' : 'vi-ko'
    s.showMineOnLens = !!s.showMineOnLens
    s.ttsKo = s.ttsKo === true
    // 1.3.4 renamed ttsVi (a Vietnamese build) to ttsTarget (any language). A
    // saved ttsVi is the same wish — read my Korean aloud for the other person —
    // so it carries over; a saved ttsTarget wins if both are present.
    const saved = obj as { ttsRate?: unknown; speechRate?: unknown; ttsVi?: unknown; ttsTarget?: unknown }
    s.ttsTarget = typeof saved.ttsTarget === 'boolean' ? saved.ttsTarget : saved.ttsVi === true
    // 1.3.3 replaced the old autoSpeak/speechRate pair with ttsKo/ttsVi/ttsRate.
    // The old rate is still the wearer's choice, so carry it over; the old
    // autoSpeak switch is not carried over, because it also switched on Korean
    // recognition and now lives on its own card (off unless chosen).
    const oldRate = saved.speechRate
    if (
      typeof saved.ttsRate !== 'number' &&
      typeof oldRate === 'number' &&
      oldRate >= 0.5 &&
      oldRate <= 1.5
    ) {
      s.ttsRate = oldRate
    }
    if (typeof s.ttsRate !== 'number' || !(s.ttsRate >= 0.5 && s.ttsRate <= 1.5)) {
      s.ttsRate = DEFAULT_SETTINGS.ttsRate
    }
    // 1.3.5 display switches. An install that saved 1.3.4 settings has none of
    // them and gets the defaults: a short lens, won conversion on, replies off.
    s.lensDensity = s.lensDensity === 'full' ? 'full' : 'compact'
    s.showReplies = s.showReplies === true
    s.showKrw = s.showKrw !== false
    const clear = s.autoClearSec
    s.autoClearSec =
      typeof clear === 'number' && Number.isFinite(clear) && clear >= 0 && clear <= 600
        ? Math.round(clear)
        : DEFAULT_SETTINGS.autoClearSec
    // 1.3.6: an address pasted with a stray `/api/relay` or trailing slash is
    // reduced to the base, and anything that is not http(s) is dropped rather
    // than kept as a broken setting.
    s.relayUrl = normalizeRelayUrl(s.relayUrl)
    s.relayToken = typeof s.relayToken === 'string' ? s.relayToken.trim() : ''
    // A saved token that is too short is kept as typed so the wearer can see
    // what is wrong, but `hasRelay` stays false until it is usable.
    s.ttsWebhookUrl = normalizeWebhookUrl(s.ttsWebhookUrl)
    return s
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

/** True when the relay has both an address and a usable room name. */
export function hasRelay(s: Settings): boolean {
  return !!normalizeRelayUrl(s.relayUrl) && isValidToken(s.relayToken)
}

/** True when a MacroDroid webhook can read a line through the phone. */
export function hasSpeechWebhook(s: Settings): boolean {
  return !!normalizeWebhookUrl(s.ttsWebhookUrl)
}
