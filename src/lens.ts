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
  /** Number of lines the lens shows at once (the body container's height). */
  maxLines: number
  /** Also print what I said (Korean) on the lens. */
  showMine: boolean
  /** Print the original together with its Korean translation. */
  bilingual?: boolean
  /** Line order when both are shown. */
  order?: LensOrder
  /** The language the other person speaks: decides if its own script may go up. */
  targetLang?: string
  /** 💬 The newest reply suggestion, under the newest sentence (showReplies). */
  reply?: { text: string; pron: string } | null
  /**
   * 1.3.8: how many characters of the conversation the body may carry (0 or
   * absent = only what fits the screen). Above that many lines the G2 firmware
   * draws the body from its first line and scrolls the rest on a temple swipe
   * (`SCROLL_TOP_EVENT` / `SCROLL_BOTTOM_EVENT`), so the newest sentence has to
   * be line one and the past sits below it — see lensBody.
   */
  maxChars?: number
  measure: (text: string) => number
}

/**
 * The most characters one lens body may carry. `TextContainerUpgrade` accepts
 * 2000 and `CreateStartUpPageContainer` 1000 (the same body is used for both),
 * so a body kept under 950 is safe on either path.
 */
export const LENS_TEXT_MAX = 950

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

/**
 * One block of lens lines for one utterance, or null when it stays on the
 * phone. A bilingual pair stays together when the body is turned around for the
 * scrollable lens (1.3.8).
 */
function blockFor(u: Utterance, o: EntryOptions): string[] | null {
  if (u.lang === MY_LANG) {
    if (!o.showMine) return null
    const mine = sanitizeLensText(u.original)
    if (!mine) return null
    if (!o.bilingual) return [MINE_PREFIX + mine]
    // My Korean and the translation the other person hears. If that language
    // cannot be drawn, only my Korean goes up (the phone shows both).
    const other = o.originalSafe ? sanitizeLatin(u.translation) : ''
    return pairLines({ original: other, ko: MINE_PREFIX + mine }, o.order)
  }
  if (u.lang === NOISE_LANG) return null

  // The other person's speech: Korean is what the wearer reads.
  const ko = sanitizeLensText(u.translation)
  const original = o.bilingual && o.originalSafe ? sanitizeLatin(u.original) : ''
  if (!o.bilingual || !original) {
    // Still being spoken: show the provisional Korean with a trailing
    // ellipsis so the wearer knows more is coming.
    if (!ko) return u.live ? [WAITING] : null
    return [u.live ? `${ko} ${WAITING}` : ko]
  }
  // Only the translation is provisional, so the ellipsis goes on that line.
  const lines = pairLines({ original, ko: u.live && ko ? `${ko} ${WAITING}` : ko }, o.order)
  if (!lines.length) return u.live ? [WAITING] : null
  return lines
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

/**
 * Cuts a lens body to `maxChars`, ending the last line with “…”. It cuts the
 * tail, which on the scrollable lens is the oldest line — the newest sentence
 * always survives (1.3.8).
 */
export function clampLensText(text: string, maxChars = LENS_TEXT_MAX): string {
  if (text.length <= maxChars) return text
  const room = Math.max(1, maxChars - 1)
  const cut = text.slice(0, room)
  const at = cut.lastIndexOf('\n')
  // Prefer a whole line; fall back to the raw cut for one very long line.
  const kept = (at > room / 2 ? cut.slice(0, at) : cut).trimEnd()
  return `${kept}…`
}

/**
 * The body for the scrollable lens: the newest sentence first, the past below
 * it, up to `budget` characters.
 *
 * The G2 draws a text container from its first line and only scrolls content
 * that overflows the container, so with the whole conversation in one body the
 * line being spoken has to be line one — the wearer reads there and swipes the
 * temple to go back through what was said (1.3.8). `maxLines` is the height of
 * the lens, not a cap on the body: the overflow is exactly what makes the
 * firmware scroll.
 */
function scrollBody(
  list: Utterance[],
  entry: EntryOptions,
  hint: string,
  opts: LensOptions,
  budget: number,
): string {
  const hintLines = hint ? wrap(hint, opts.maxWidth, opts.measure) : []
  const out: string[] = []
  let newest = true
  // Newest first, and never more of the conversation than the budget: the walk
  // stops as soon as a whole older sentence would not fit.
  for (let i = list.length - 1; i >= 0; i--) {
    const block = blockFor(list[i], entry)
    if (!block) continue
    const wrapped: string[] = []
    for (const text of block) {
      const clean = text.trim()
      if (clean) wrapped.push(...wrap(clean, opts.maxWidth, opts.measure))
    }
    if (!wrapped.length) continue
    // The reply hint belongs to the newest sentence, and sits where the wearer
    // is already looking.
    const chunk = newest && hintLines.length ? [...wrapped, ...hintLines] : wrapped
    const size = (out.length ? out.join('\n').length + 1 : 0) + chunk.join('\n').length
    // The sentence being spoken (or just said) is always kept, however long;
    // each older one is dropped whole once the budget is used up.
    if (!newest && size > budget) break
    out.push(...chunk)
    newest = false
  }
  if (!out.length && hintLines.length) out.push(...hintLines)
  return clampLensText(out.join('\n'), budget)
}

/** Returns the lines the lens carries, joined with newlines. */
export function renderLens(list: Utterance[], opts: LensOptions): string {
  const originalSafe = latinLensSafe(opts.targetLang)
  const entry: EntryOptions = {
    showMine: opts.showMine,
    bilingual: opts.bilingual === true,
    order: opts.order === 'ko-vi' ? 'ko-vi' : 'vi-ko',
    originalSafe,
  }
  const hint = opts.reply ? replyLine(opts.reply, originalSafe) : ''
  const budget = Math.max(0, Math.floor(opts.maxChars ?? 0))
  if (budget > 0) return scrollBody(list, entry, hint, opts, budget)
  // Short lens (no history): the newest lines that fit, in reading order.
  const lines: string[] = []
  for (const u of list) {
    const block = blockFor(u, entry)
    if (!block) continue
    for (const text of block) {
      const clean = text.trim()
      if (!clean) continue
      lines.push(...wrap(clean, opts.maxWidth, opts.measure))
    }
  }
  // The reply hint sits at the bottom, and is the first thing dropped when the
  // chosen window is already full.
  if (hint) lines.push(...wrap(hint, opts.maxWidth, opts.measure))
  return lines.slice(-opts.maxLines).join('\n')
}
