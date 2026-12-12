// Builds the text shown on the glasses lens.
//
// By default the lens carries the Korean translation of what the other person
// said: everything else stays on the phone. The wearer can also put the original
// on the lens, on the line above or below its translation (bilingual), and — with
// the advanced switch — their own Korean with its translation.
//
// 1.3.4: "the other person's language" is whatever the wearer selected. The G2
// font draws Latin letters (with the accented ones — see sanitizeLatin) and
// Hangul, and nothing else, so a Cyrillic, Greek, Thai, Arabic, Devanagari,
// kana or hanzi original is NOT sent to the lens: it would come out as boxes.
// The original stays on the phone card, which draws every script, and the lens
// keeps the clean Korean line.
//
// Pure logic: the width function is passed in, so tests can use a fake one.

import type { Utterance } from './transcript'
import { MY_LANG, latinLensSafe } from './languages'

/** Which line comes first when the lens shows both (`original` vs Korean). */
export type LensOrder = 'vi-ko' | 'ko-vi'

/**
 * How much of the conversation the lens carries. `compact` is the 1.3.5
 * default: the newest 4 lines only, so the field of view stays airy while
 * walking. `full` keeps the 9 lines the body area can draw.
 */
export type LensDensity = 'compact' | 'full'

/** The short window: about one bilingual utterance, two Korean-only ones. */
export const COMPACT_LINES = 4
/** The whole body area of a 576×288 lens (see bodyGeometry). */
export const FULL_LINES = 9

/** Lines the lens may use for the chosen density, never more than fit. */
export function lensMaxLines(density: LensDensity | string | undefined, available = FULL_LINES): number {
  const fit = Number.isFinite(available) ? Math.max(1, Math.floor(available)) : FULL_LINES
  const want = density === 'full' ? FULL_LINES : COMPACT_LINES
  return Math.min(want, fit)
}

export const NOISE_LANG = 'other'

export interface LensOptions {
  /** Pixel width available for text. */
  maxWidth: number
  /** Number of lines that fit on the lens. */
  maxLines: number
  /** Also print what I said (Korean) on the lens. */
  showMine: boolean
  /** Print the original together with its Korean translation. */
  bilingual?: boolean
  /** Line order when both are shown. */
  order?: LensOrder
  /** The language the other person speaks: decides if its own script may go up. */
  targetLang?: string
  /** 💬 The newest reply suggestion, one line at the bottom (showReplies). */
  reply?: { text: string; pron: string } | null
  measure: (text: string) => number
}

export const MINE_PREFIX = '나: '
export const REPLY_PREFIX = '답: '
export const WAITING = '…'

// Korean-only lens (the default): ASCII, Hangul and the punctuation the
// firmware font is known to draw. Any Latin-extended character that slips into
// a translation is dropped here rather than drawn with a glyph we cannot vouch
// for on the hardware.
const KOREAN_ONLY =
  /[^\n\x20-\x7E\u00B7\u2010-\u2027\u3000-\u303F\uAC00-\uD7A3\u3130-\u318F\u1100-\u11FF\uFF01-\uFF5E]/g

// The original, in a Latin script: the G2 font measures every precomposed
// Vietnamese, German, Polish, Turkish, Czech, Romanian and Hungarian letter
// (checked against @evenrealities/pretext: ế ạ ử Đ ü ß ł ş ı ř Ș Ț ő ű all have
// an advance width), so those are drawn as written. Thai, Cyrillic, Greek,
// Arabic, Devanagari, kana, hanzi and emoji have no glyph — those languages are
// kept off the lens entirely by latinOrLensSafe before we ever get here, and
// any that slips through is dropped rather than drawn as a box.
const LATIN_LENS =
  /[^\n\x20-\x7E\u00C0-\u024F\u1E00-\u1EF9\u00B7\u2010-\u2027\u3000-\u303F\uAC00-\uD7A3\u3130-\u318F\u1100-\u11FF\uFF01-\uFF5E]/g

function tidy(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .trim()
}

export function sanitizeLensText(text: string): string {
  return tidy(text.normalize('NFC').replace(KOREAN_ONLY, ''))
}

/** A Latin-script original, diacritics and all (see LATIN_LENS). */
export function sanitizeLatin(text: string): string {
  return tidy(text.normalize('NFC').replace(LATIN_LENS, ''))
}

/** @deprecated 1.3.3 name for sanitizeLatin, kept for older call sites. */
export const sanitizeVietnamese = sanitizeLatin

interface Entry {
  text: string
}

interface Pair {
  original: string
  ko: string
}

/** The two lines of one utterance, in the order the wearer chose. */
function pairLines(p: Pair, order: LensOrder): string[] {
  const lines = order === 'ko-vi' ? [p.ko, p.original] : [p.original, p.ko]
  return lines.filter((t) => !!t)
}

interface EntryOptions {
  showMine: boolean
  bilingual: boolean
  order: LensOrder
  /** The other person's own script can be drawn on the lens. */
  originalSafe: boolean
}

function entries(list: Utterance[], o: EntryOptions): Entry[] {
  const out: Entry[] = []
  for (const u of list) {
    if (u.lang === MY_LANG) {
      if (!o.showMine) continue
      const mine = sanitizeLensText(u.original)
      if (!mine) continue
      if (!o.bilingual) {
        out.push({ text: MINE_PREFIX + mine })
        continue
      }
      // My Korean and the translation the other person hears. If that language
      // cannot be drawn, only my Korean goes up (the phone shows both).
      const other = o.originalSafe ? sanitizeLatin(u.translation) : ''
      const lines = pairLines({ original: other, ko: MINE_PREFIX + mine }, o.order)
      for (const text of lines) out.push({ text })
      continue
    }
    if (u.lang === NOISE_LANG) continue

    // The other person's speech: Korean is what the wearer reads.
    const ko = sanitizeLensText(u.translation)
    const original = o.bilingual && o.originalSafe ? sanitizeLatin(u.original) : ''
    if (!o.bilingual || !original) {
      // Still being spoken: show the provisional Korean with a trailing
      // ellipsis so the wearer knows more is coming.
      if (!ko) {
        if (u.live) out.push({ text: WAITING })
        continue
      }
      out.push({ text: u.live ? `${ko} ${WAITING}` : ko })
      continue
    }
    // Only the translation is provisional, so the ellipsis goes on that line.
    const lines = pairLines({ original, ko: u.live && ko ? `${ko} ${WAITING}` : ko }, o.order)
    if (!lines.length) {
      if (u.live) out.push({ text: WAITING })
      continue
    }
    for (const text of lines) out.push({ text })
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

/** The one-line reply hint: the reply itself when its script is drawable. */
export function replyLine(
  reply: { text: string; pron: string },
  originalSafe: boolean,
): string {
  const text = originalSafe ? sanitizeLatin(reply.text) : ''
  const pron = sanitizeLensText(reply.pron)
  if (!text && !pron) return ''
  if (text && pron) return `${REPLY_PREFIX}${text} (${pron})`
  return `${REPLY_PREFIX}${text || pron}`
}

/** Returns the newest lines that fit on the lens, joined with newlines. */
export function renderLens(list: Utterance[], opts: LensOptions): string {
  const originalSafe = latinLensSafe(opts.targetLang)
  const lines: string[] = []
  for (const e of entries(list, {
    showMine: opts.showMine,
    bilingual: opts.bilingual === true,
    order: opts.order === 'ko-vi' ? 'ko-vi' : 'vi-ko',
    originalSafe,
  })) {
    const clean = e.text.trim()
    if (!clean) continue
    lines.push(...wrap(clean, opts.maxWidth, opts.measure))
  }
  // The reply hint sits at the bottom, and is the first thing dropped when the
  // chosen window is already full.
  const hint = opts.reply ? replyLine(opts.reply, originalSafe) : ''
  if (hint) lines.push(...wrap(hint, opts.maxWidth, opts.measure))
  return lines.slice(-opts.maxLines).join('\n')
}
