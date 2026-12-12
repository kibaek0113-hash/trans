// Builds the text shown on the glasses lens.
//
// By default the lens carries the Korean translation of Vietnamese speech:
// Korean, English, noise — everything else stays on the phone. Since 1.3.2 the
// wearer can also put the Vietnamese original on the lens, on the line above or
// below its translation (bilingual), and — with the advanced switch — their own
// Korean with its Vietnamese translation.
//
// Pure logic: the width function is passed in, so tests can use a fake one.

import type { Utterance } from './transcript'

/** Which language comes first when the lens shows both. */
export type LensOrder = 'vi-ko' | 'ko-vi'

export interface LensOptions {
  /** Pixel width available for text. */
  maxWidth: number
  /** Number of lines that fit on the lens. */
  maxLines: number
  /** Also print what I said (Korean) on the lens. */
  showMine: boolean
  /** Print the Vietnamese original together with its Korean translation. */
  bilingual?: boolean
  /** Line order when both are shown. */
  order?: LensOrder
  measure: (text: string) => number
}

export const MINE_PREFIX = '나: '
export const WAITING = '…'

// Korean-only lens (the default): ASCII, Hangul and the punctuation the
// firmware font is known to draw. Any Latin-extended character that slips into
// a translation is dropped here rather than drawn with a glyph we cannot vouch
// for on the hardware.
const KOREAN_ONLY =
  /[^\n\x20-\x7E\u00B7\u2010-\u2027\u3000-\u303F\uAC00-\uD7A3\u3130-\u318F\u1100-\u11FF\uFF01-\uFF5E]/g

// Vietnamese keeps its diacritics: the G2 font measures every precomposed
// Vietnamese letter (@evenrealities/pretext has an advance width for ế, ạ, ử,
// Đf …), so 1.3.2 draws the original as it is written. Thai, Chinese, emoji and
// lone combining marks are still dropped — the firmware has no glyph for those.
// (One range from Latin-1 to Latin Extended-Additional would also swallow Thai,
// so the Vietnamese blocks are listed one by one.)
const VIETNAMESE =
  /[^\n\x20-\x7E\u00C0-\u00FF\u0100-\u017F\u01A0-\u01B0\u1EA0-\u1EF9\u00B7\u2010-\u2027\u3000-\u303F\uAC00-\uD7A3\u3130-\u318F\u1100-\u11FF\uFF01-\uFF5E]/g

function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .trim()
}

export function sanitizeLensText(text: string): string {
  return tidy(text.normalize('NFC').replace(KOREAN_ONLY, ''))
}

/** The Vietnamese original, diacritics and all. */
export function sanitizeVietnamese(text: string): string {
  return tidy(text.normalize('NFC').replace(VIETNAMESE, ''))
}

interface Entry {
  text: string
}

interface Pair {
  vi: string
  ko: string
}

/** The two lines of one utterance, in the order the wearer chose. */
function pairLines(p: Pair, order: LensOrder): string[] {
  const lines = order === 'ko-vi' ? [p.ko, p.vi] : [p.vi, p.ko]
  return lines.filter((t) => !!t)
}

interface EntryOptions {
  showMine: boolean
  bilingual: boolean
  order: LensOrder
}

function entries(list: Utterance[], o: EntryOptions): Entry[] {
  const out: Entry[] = []
  for (const u of list) {
    if (u.lang === 'vi') {
      const ko = sanitizeLensText(u.translation)
      if (!o.bilingual) {
        // Still being spoken: show the provisional Korean with a trailing
        // ellipsis so the wearer knows more is coming.
        if (!ko) {
          if (u.live) out.push({ text: WAITING })
          continue
        }
        out.push({ text: u.live ? `${ko} ${WAITING}` : ko })
        continue
      }
      // Bilingual: the original above (or below) its translation. Only the
      // translation is provisional, so the ellipsis goes on that line.
      const vi = sanitizeVietnamese(u.original)
      const lines = pairLines({ vi, ko: u.live && ko ? `${ko} ${WAITING}` : ko }, o.order)
      if (!lines.length) {
        if (u.live) out.push({ text: WAITING })
        continue
      }
      for (const text of lines) out.push({ text })
    } else if (u.lang === 'ko' && o.showMine) {
      const ko = sanitizeLensText(u.original)
      if (!ko) continue
      const mine = MINE_PREFIX + ko
      if (!o.bilingual) {
        out.push({ text: mine })
        continue
      }
      // My Korean and the Vietnamese the other person hears, same order rule.
      const lines = pairLines({ vi: sanitizeVietnamese(u.translation), ko: mine }, o.order)
      for (const text of lines) out.push({ text })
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
  for (const e of entries(list, {
    showMine: opts.showMine,
    bilingual: opts.bilingual === true,
    order: opts.order === 'ko-vi' ? 'ko-vi' : 'vi-ko',
  })) {
    const clean = e.text.trim()
    if (!clean) continue
    lines.push(...wrap(clean, opts.maxWidth, opts.measure))
  }
  return lines.slice(-opts.maxLines).join('\n')
}
