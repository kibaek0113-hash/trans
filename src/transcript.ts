// Keeps the conversation as a simple ordered list of utterances.
// Every result from Gemini becomes one entry; the lens renderer decides which
// entries are allowed on the glasses (Vietnamese only, by default).

export type Lang = 'vi' | 'ko' | 'other'

export interface Utterance {
  id: number
  /** Language actually spoken. `vi` = the other person, `ko` = the wearer. */
  lang: Lang
  /** What was said, in its own script (empty for unidentifiable noise). */
  original: string
  /** Korean for `vi`, Vietnamese for `ko`, empty otherwise. */
  translation: string
  /** Timestamp, for the phone log. */
  at: number
}

const MAX_UTTERANCES = 200

export class Transcript {
  private list: Utterance[] = []
  private nextId = 1

  /** Adds one result. Returns null when there is nothing worth showing. */
  add(lang: Lang, original: string, translation: string, at = Date.now()): Utterance | null {
    const o = original.trim()
    const t = translation.trim()
    if (!o && !t) return null
    const u: Utterance = { id: this.nextId++, lang, original: o, translation: t, at }
    this.list.push(u)
    if (this.list.length > MAX_UTTERANCES) this.list.splice(0, this.list.length - MAX_UTTERANCES)
    return u
  }

  view(): Utterance[] {
    return this.list
  }

  clear(): void {
    this.list = []
  }

  /** Newest entry that came from the other person (Vietnamese). */
  lastVietnamese(): Utterance | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      if (this.list[i].lang === 'vi' && this.list[i].translation) return this.list[i]
    }
    return undefined
  }

  /** Newest entry that came from the wearer (Korean). */
  lastKorean(): Utterance | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      if (this.list[i].lang === 'ko') return this.list[i]
    }
    return undefined
  }
}
