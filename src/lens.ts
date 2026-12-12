// Builds the text shown on the glasses lens.
//
// This is where the app's rule is enforced: the lens only ever receives the
// Korean translation of Vietnamese speech. Korean, English, noise — everything
// else stays on the phone.
//
// Pure logic: the width function is passed in, so tests can use a fake one.

import type { Utterance } from './transcript'

export interface LensOptions {
  /** Pixel width available for text. */
  maxWidth: number
  /** Number of lines that fit on the lens. */
  maxLines: number
  /** Also print what I said (Korean) on the lens. */
  showMine: boolean
  measure: (text: string) => number
}

export const MINE_PREFIX = '나: '
export const WAITING = '…'

// The lens is 576×288 with room for ~40 Hangul characters per line, so only the
// Korean translation goes up. Vietnamese originals stay on the phone, and any
// Latin-extended character that slips into a translation is dropped here rather
// than drawn with a glyph we cannot vouch for on the hardware.
const UNSUPPORTED = /[^\n\x20-\x7E\u00B7\u2010-\u2027\u3000-\u303F\uAC00-\uD7A3\u3130-\u318F\u1100-\u11FF\uFF01-\uFF5E]/g

export function sanitizeLensText(text: string): string {
  return text
    .replace(UNSUPPORTED, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .trim()
}

interface Entry {
  text: string
}

function entries(list: Utterance[], showMine: boolean): Entry[] {
  const out: Entry[] = []
  for (const u of list) {
    if (u.lang === 'vi') {
      const text = sanitizeLensText(u.translation)
      // Still being spoken: show the provisional Korean with a trailing ellipsis
      // so the wearer knows more is coming.
      if (!text) {
        if (u.live) out.push({ text: WAITING })
        continue
      }
      out.push({ text: u.live ? `${text} ${WAITING}` : text })
    } else if (u.lang === 'ko' && showMine) {
      const text = sanitizeLensText(u.original)
      if (!text) continue
      out.push({ text: MINE_PREFIX + text })
    }
  }
  return out
}

/** Splits one paragraph into lines no wider than maxWidth. */
export function wrap(text: string, maxWidth: number, measure: (t: string) => number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(' ')) {
      if (!word) continue
      const cand = line ? `${line} ${word}` : word
      if (measure(cand) <= maxWidth) {
        line = cand
        continue
      }
      if (line) lines.push(line)
      if (measure(word) <= maxWidth) {
        line = word
        continue
      }
      // A single word wider than the lens: break it by character.
      let chunk = ''
      for (const ch of word) {
        if (measure(chunk + ch) <= maxWidth) chunk += ch
        else {
          if (chunk) lines.push(chunk)
          chunk = ch
        }
      }
      line = chunk
    }
    if (line) lines.push(line)
  }
  return lines
}

/** Returns the newest lines that fit on the lens, joined with newlines. */
export function renderLens(list: Utterance[], opts: LensOptions): string {
  const lines: string[] = []
  for (const e of entries(list, opts.showMine)) {
    const clean = e.text.trim()
    if (!clean) continue
    lines.push(...wrap(clean, opts.maxWidth, opts.measure))
  }
  return lines.slice(-opts.maxLines).join('\n')
}
