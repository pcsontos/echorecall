import { MAX_INPUT_LENGTH, MAX_MARKUP, effectiveSpeed, normalizeSpeed, takesTempo } from './limits'
import { isKnownVoice } from './provider'
import { REACTION, takesReactions } from './reactions'

/** One piece of the text, requested from the Gateway by itself. */
interface SpeechPart {
  text: string
  /** The Tempo to request it at. */
  speed: number
  /** Silence after this part, in milliseconds. */
  pauseAfterMs: number
}

/** How a text is spoken: what to request, in order, and the silence around it. */
interface SpeechPlan {
  leadingPauseMs: number
  /** Empty when there is nothing to speak. */
  parts: SpeechPart[]
  /** How many Markup instructions the text holds. */
  markupCount: number
}

/** Why a text cannot be generated. */
export type TextRejection = 'empty' | 'tooLong' | 'tooMuchMarkup'

/** Something in the text that will not be spoken the way it may look. It never blocks generating. */
type TextWarning =
  | { kind: 'unknown' | 'pauseInvalid' | 'pauseTooLong' | 'reaction' | 'tempo'; marker: string }
  /** The voice may be another narrator in every request. */
  | { kind: 'narrator' }

const DEFAULT_PAUSE_MS = 1000
const MAX_PAUSE_MS = 60_000
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000 }

/** What `[slow]` and `[fast]` multiply the Tempo by. */
const TEMPO_FACTOR: Record<string, number> = { slow: 0.7, fast: 1.15 }

// In any case, spelled out because a Reaction beside it is case-sensitive.
const PAUSE = `\\[${anyCase('pause')}(?:\\s[^[\\]]*)?\\]`
const TAG = `\\[/?(?:${['slow', 'fast', 'spell'].map(anyCase).join('|')})\\]`
const MARKUP_SPLIT = new RegExp(`(${PAUSE}|${TAG})`)
const TAG_RUN = new RegExp(`[^\\S\\n]*(?:${TAG}[^\\S\\n]*)+`, 'g')
/** Punctuation that belongs to the words before it. */
const CLOSING = '[,.;:!?…)”]'
const CLOSING_FIRST = new RegExp(`^${CLOSING}+(?=\\s)`)
// A run of pauses and Reactions with the spaces around it, and the punctuation that follows, if any.
const MARKER_RUN = new RegExp(`[^\\S\\n]*(?:(?:${PAUSE}|${REACTION})[^\\S\\n]*)+(${CLOSING}*)`, 'g')
const BRACKETED = /\[[^[\]]+\]/g
const ONLY_TAG = new RegExp(`^${TAG}$`)
const ONLY_PAUSE = new RegExp(`^${PAUSE}$`)
const ONLY_REACTION = new RegExp(`^${REACTION}$`)
const PAUSE_LENGTH = /^(\d+|\d*\.\d+)\s*(ms|s|m)?$/i
// Some symbols too, but not all of them: a model may speak `€` or an emoji.
const ONLY_PUNCTUATION = /^[\p{P}\p{Z}\p{C}~|=+<>^`]*$/u

// Bracketed text, which is left whole, or a character with another one after it.
const SPELLED = /\[[^[\]]+\]|(\S\p{M}*)(?=[^\s\p{M}])/gu

/**
 * Split a text at its pauses and wherever the Tempo changes; `[spell]` only puts spaces between
 * the characters. Text without Markup is one part, as it is.
 */
export function planSpeech(text: string, options: { model?: string; speed?: number } = {}): SpeechPlan {
  const tempo = effectiveSpeed(options.model, options.speed)
  // Text at the even places, the Markup between them at the odd ones.
  const pieces = text.split(MARKUP_SPLIT)
  const runs: SpeechPart[] = [{ text: '', speed: tempo, pauseAfterMs: 0 }]
  const open: string[] = []
  let markupCount = 0
  let paused = false
  let spelled = false
  pieces.forEach((piece, i) => {
    let run = runs.at(-1)!
    if (i % 2 === 0) {
      const factor = takesTempo(options.model) ? TEMPO_FACTOR[open.findLast((tag) => tag !== 'spell') ?? ''] : undefined
      const speed = factor ? normalizeSpeed(tempo * factor) : tempo
      // Lone punctuation is no reason to split: it stays with what is before it.
      if (paused || (speed !== run.speed && !ONLY_PUNCTUATION.test(piece))) {
        const closing = !paused && run.text.trim() ? (CLOSING_FIRST.exec(piece)?.[0] ?? '') : ''
        run.text += closing
        piece = piece.slice(closing.length)
        runs.push((run = { text: '', speed, pauseAfterMs: 0 }))
        paused = false
      }
      const spell = open.includes('spell')
      // Other Markup inside a spelled passage must not close up its characters.
      if (spell && spelled && /\S$/.test(run.text) && /^\S/.test(piece)) run.text += ' '
      if (piece) spelled = spell
      const added = spell
        ? piece.replace(SPELLED, (match, character?: string) => (character ? `${character} ` : match))
        : piece
      // One space where a tag stood between two.
      run.text += /\s$/.test(run.text) ? added.replace(/^[^\S\n]+/, '') : added
    } else if (ONLY_PAUSE.test(piece)) {
      run.pauseAfterMs += readPause(piece).ms
      paused = true
      markupCount++
    } else {
      const name = piece.replace(/[[/\]]/g, '').toLowerCase()
      const opened = open.lastIndexOf(name)
      if (!piece.startsWith('[/')) open.push(name)
      else if (opened >= 0) open.splice(opened, 1)
      // A pair counts once, at its opening tag.
      if (!piece.startsWith('[/') || opened < 0) markupCount++
    }
  })

  const plan: SpeechPlan = { leadingPauseMs: 0, parts: [], markupCount }
  let opening = ''
  for (const { text: run, speed, pauseAfterMs } of runs) {
    const spoken = run.trim()
    const previous = plan.parts.at(-1)
    if (spoken && (pieces.length === 1 || !ONLY_PUNCTUATION.test(spoken))) {
      plan.parts.push({ text: opening + spoken, speed, pauseAfterMs })
      opening = ''
    } else if (previous) {
      previous.text += spoken
      previous.pauseAfterMs += pauseAfterMs
    } else {
      opening += spoken
      plan.leadingPauseMs += pauseAfterMs
    }
  }
  return plan
}

/**
 * The text without its Markup and Reactions, with one space where they stood (none before
 * punctuation, or just inside quotes and brackets). At the start of a line the punctuation after
 * them goes too: it would have nothing to follow. `[slow]`, `[fast]` and `[spell]` stand against
 * the words they enclose, so they leave a space only where there was one.
 */
export function stripMarkers(text: string): string {
  const untagged = text.replace(TAG_RUN, (run) => (/\s/.test(run) ? ' ' : ''))
  return untagged.replace(MARKER_RUN, (_run, marks: string, at: number) => {
    if (at === 0 || untagged[at - 1] === '\n') return ''
    return marks || ('„“('.includes(untagged[at - 1]!) ? '' : ' ')
  })
}

/**
 * The one rule for which text can be generated, shared by the composer, the files and the server:
 * something to speak besides Markup, within both limits. Gives back the trimmed text.
 */
export function validateItemText(text: string): { ok: true; text: string } | { ok: false; reason: TextRejection } {
  const trimmed = text.trim()
  if (trimmed.length > MAX_INPUT_LENGTH) return { ok: false, reason: 'tooLong' }
  const { parts, markupCount } = planSpeech(trimmed)
  if (parts.length === 0) return { ok: false, reason: 'empty' }
  if (markupCount > MAX_MARKUP) return { ok: false, reason: 'tooMuchMarkup' }
  return { ok: true, text: trimmed }
}

/** What to warn about before generating a text: each marker once, in the order of the text. */
export function findWarnings(
  text: string,
  { model, voiceId, speed }: { model: string; voiceId: string; speed?: number },
): TextWarning[] {
  const warnings: TextWarning[] = []
  for (const marker of new Set(text.match(BRACKETED))) {
    if (ONLY_PAUSE.test(marker)) {
      const { problem } = readPause(marker)
      if (problem) warnings.push({ kind: problem, marker })
    } else if (ONLY_TAG.test(marker)) {
      // Once for a pair, at its opening tag.
      if (/^\[(?:slow|fast)/i.test(marker) && !takesTempo(model)) warnings.push({ kind: 'tempo', marker })
    } else if (!ONLY_REACTION.test(marker)) {
      warnings.push({ kind: 'unknown', marker })
    } else if (!takesReactions(model)) {
      warnings.push({ kind: 'reaction', marker })
    }
  }
  // OmniVoice knows OpenAI's voice names only as aliases, with no fixed narrator behind them.
  if (takesReactions(model) && isKnownVoice(voiceId) && planSpeech(text, { model, speed }).parts.length > 1) {
    warnings.push({ kind: 'narrator' })
  }
  return warnings
}

/** The length of a pause; an invalid or too long one lasts as long as a plain `[pause]`. */
function readPause(pause: string): { ms: number; problem?: 'pauseInvalid' | 'pauseTooLong' } {
  const length = pause.slice('[pause'.length, -1).trim()
  if (!length) return { ms: DEFAULT_PAUSE_MS }
  const match = PAUSE_LENGTH.exec(length)
  if (!match) return { ms: DEFAULT_PAUSE_MS, problem: 'pauseInvalid' }
  const ms = Number(match[1]) * UNIT_MS[(match[2] ?? 's').toLowerCase()]!
  return ms <= MAX_PAUSE_MS ? { ms } : { ms: DEFAULT_PAUSE_MS, problem: 'pauseTooLong' }
}

/** Regex source that matches a lower-case word in any case. */
function anyCase(word: string): string {
  return word.replace(/[a-z]/g, (letter) => `[${letter.toUpperCase()}${letter}]`)
}
