import { GEMINI_DEFAULT_MODEL } from './gemini'
import { DEEPGRAM_MODEL } from './deepgram'
import { GROQ_CHAT_MODEL, GROQ_STT_MODEL } from './groq'
import type { LensOrder } from './lens'
import type { ListenScene, Sensitivity } from './vad'

export type MicSource = 'glasses' | 'phone' | 'browser'

/**
 * Which service does speech recognition + translation.
 * - deepgram: live WebSocket recognition (about 0.5 s behind the speaker).
 * - groq / gemini: one finished sentence at a time, uploaded as audio.
 */
export type Engine = 'deepgram' | 'groq' | 'gemini'

/** What the lens is allowed to show. */
export type Mode = 'vnOnly' | 'both'

export interface Settings {
  engine: Engine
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
  /** Read my Korean, in Vietnamese, aloud for the other person. */
  ttsVi: boolean
  /** Speaking rate for both voice-reading directions. */
  ttsRate: number
}

export const SETTINGS_KEY = 'vn-only-trans.settings.v1'

/**
 * Translation models older builds shipped as their default. A Groq project may
 * block one of them, and a saved value that still equals one is that old
 * default rather than a choice the wearer made, so it moves to the current one.
 */
const LEGACY_GROQ_CHAT_MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']

export const DEFAULT_SETTINGS: Settings = {
  // Deepgram streams while the other person is still speaking, but it needs a
  // key with free credit; Groq stays the default for a fresh install because it
  // is free and needs no card.
  engine: 'groq',
  deepgramKey: '',
  deepgramModel: DEEPGRAM_MODEL,
  groqKey: '',
  groqSttModel: GROQ_STT_MODEL,
  groqChatModel: GROQ_CHAT_MODEL,
  geminiKey: '',
  geminiModel: GEMINI_DEFAULT_MODEL,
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
  ttsVi: false,
  ttsRate: 1.05,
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
    if (s.engine !== 'groq' && s.engine !== 'gemini' && s.engine !== 'deepgram') s.engine = 'groq'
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
    s.ttsVi = s.ttsVi === true
    // 1.3.3 replaced the old autoSpeak/speechRate pair with ttsKo/ttsVi/ttsRate.
    // The old rate is still the wearer's choice, so carry it over; the old
    // autoSpeak switch is not carried over, because it also switched on Korean
    // recognition and now lives on its own card (off unless chosen).
    const saved = obj as { ttsRate?: unknown; speechRate?: unknown }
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
    return s
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}
