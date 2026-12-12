import { GEMINI_DEFAULT_MODEL } from './gemini'

export type MicSource = 'glasses' | 'phone' | 'browser'

/** What the lens is allowed to show. */
export type Mode = 'vnOnly' | 'both'

export interface Settings {
  /** Google AI Studio key (Gemini). Stored on this device only. */
  geminiKey: string
  geminiModel: string
  micSource: MicSource
  /** vnOnly: lens gets Vietnamese speech only. both: my Korean also gets a phone card. */
  mode: Mode
  /** Advanced: also print what I said (Korean) on the lens. */
  showMineOnLens: boolean
  /** Read my Vietnamese translation aloud (both mode). */
  autoSpeak: boolean
  speechRate: number
}

export const SETTINGS_KEY = 'vn-only-trans.settings.v1'

export const DEFAULT_SETTINGS: Settings = {
  geminiKey: '',
  geminiModel: GEMINI_DEFAULT_MODEL,
  micSource: 'glasses',
  mode: 'vnOnly',
  showMineOnLens: false,
  autoSpeak: true,
  speechRate: 0.9,
}

export function parseSettings(raw: string | null | undefined): Settings {
  if (!raw) return { ...DEFAULT_SETTINGS }
  try {
    const obj = JSON.parse(raw) as Partial<Settings>
    const s = { ...DEFAULT_SETTINGS, ...obj }
    if (!['glasses', 'phone', 'browser'].includes(s.micSource)) s.micSource = 'glasses'
    if (s.mode !== 'vnOnly' && s.mode !== 'both') s.mode = 'vnOnly'
    s.geminiKey = typeof s.geminiKey === 'string' ? s.geminiKey.trim() : ''
    if (typeof s.geminiModel !== 'string' || !s.geminiModel.trim()) s.geminiModel = GEMINI_DEFAULT_MODEL
    s.showMineOnLens = !!s.showMineOnLens
    s.autoSpeak = !!s.autoSpeak
    if (typeof s.speechRate !== 'number' || !(s.speechRate >= 0.5 && s.speechRate <= 1.5)) {
      s.speechRate = DEFAULT_SETTINGS.speechRate
    }
    return s
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}
