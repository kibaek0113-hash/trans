// Keeps the conversation as a simple ordered list of utterances.
// Every engine result becomes one entry; the lens renderer decides which
// entries are allowed on the glasses (the other person's speech and, when
// asked, the wearer's own).
//
// Simultaneous mode updates one entry while it is spoken: setLive() fills the
// provisional translation, commit() replaces it with the finished one.

import type { ReplySuggestion } from './replies'

/** `ko` for the wearer, a catalog code for the other person, `other` for noise. */
export type Lang = string

export const MY_LANG = 'ko'
export const NOISE_LANG = 'other'

export interface Utterance {
  id: number
  /** Language actually spoken. `ko` = the wearer, `other` = noise, else a code. */
  lang: Lang
  /** What was said, in its own script (empty for unidentifiable noise). */
  original: string
  /** Korean for the other person's speech, the target language for my Korean. */
  translation: string
  /** Timestamp, for the phone log. */
  at: number
  /** Provisional: still being spoken, the translation may change. */
  live?: boolean
  /** 💬 Replies suggested for this sentence (1.3.5), newest only on the lens. */
  replies?: ReplySuggestion[]
}

const MAX_UTTERANCES = 200

export class Transcript {
  private list: Utterance[] = []
  private nextId = 1
  /** Utterances still being spoken, by the stream's key. */
  private live = new Map<string, Utterance>()

  /** Adds one result. Returns null when there is nothing worth showing. */
  add(lang: Lang, original: string, translation: string, at = Date.now()): Utterance | null {
    const o = original.trim()
    const t = translation.trim()
    if (!o && !t) return null
    const u: Utterance = { id: this.nextId++, lang, original: o, translation: t, at }
    this.push(u)
    return u
  }

  /** Creates or updates the provisional entry for one utterance. */
  setLive(key: string, lang: Lang, original: string, translation: string, at = Date.now()): Utterance {
    const o = original.trim()
    const t = translation.trim()
    const existing = this.live.get(key)
    if (existing) {
      existing.lang = lang
      existing.original = o
      existing.translation = t
      existing.live = true
      return existing
    }
    const u: Utterance = { id: this.nextId++, lang, original: o, translation: t, at, live: true }
    this.live.set(key, u)
    this.push(u)
    return u
  }

  /**
   * Replaces the provisional entry of an utterance with its final answer.
   * Returns null when the final answer says there was nothing to show, which
   * also removes the provisional entry it had.
   */
  commit(key: string, lang: Lang, original: string, translation: string, at = Date.now()): Utterance | null {
    const o = original.trim()
    const t = translation.trim()
    const existing = this.live.get(key)
    if (existing) {
      this.live.delete(key)
      if (!o && !t) {
        // The finished answer says there was nothing, but the wearer already
        // read the provisional translation: keep it rather than make it vanish.
        if (existing.translation) {
          existing.live = false
          return existing
        }
        this.remove(existing)
        return null
      }
      existing.lang = lang
      existing.original = o
      existing.translation = t
      existing.live = false
      existing.at = at
      return existing
    }
    if (!o && !t) return null
    const u: Utterance = { id: this.nextId++, lang, original: o, translation: t, at }
    this.push(u)
    return u
  }

  /** Drops the provisional entry (stream stopped, or it turned out to be noise). */
  dropLive(key?: string): void {
    if (key === undefined) {
      for (const u of this.live.values()) this.remove(u)
      this.live.clear()
      return
    }
    const u = this.live.get(key)
    if (!u) return
    this.live.delete(key)
    this.remove(u)
  }

  view(): Utterance[] {
    return this.list
  }

  /** Attaches reply suggestions to one finished sentence. */
  setReplies(id: number, replies: ReplySuggestion[]): Utterance | undefined {
    const u = this.list.find((e) => e.id === id)
    if (!u) return undefined
    u.replies = replies
    return u
  }

  /** The newest finished sentence from the other person, with or without replies. */
  lastOtherFinal(): Utterance | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const u = this.list[i]
      if (u.lang !== MY_LANG && u.lang !== NOISE_LANG && !u.live && u.translation) return u
    }
    return undefined
  }

  clear(): void {
    this.list = []
    this.live.clear()
  }

  /** Newest entry that came from the other person, in Korean. */
  lastOther(): Utterance | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const u = this.list[i]
      if (u.lang !== MY_LANG && u.lang !== NOISE_LANG && u.translation) return u
    }
    return undefined
  }

  /** @deprecated 1.3.3 name, when the other side could only be Vietnamese. */
  lastVietnamese(): Utterance | undefined {
    return this.lastOther()
  }

  /** Newest entry that came from the wearer (Korean). */
  lastKorean(): Utterance | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      if (this.list[i].lang === MY_LANG) return this.list[i]
    }
    return undefined
  }

  private push(u: Utterance) {
    this.list.push(u)
    if (this.list.length > MAX_UTTERANCES) this.list.splice(0, this.list.length - MAX_UTTERANCES)
  }

  private remove(u: Utterance) {
    const i = this.list.indexOf(u)
    if (i >= 0) this.list.splice(i, 1)
  }
}
