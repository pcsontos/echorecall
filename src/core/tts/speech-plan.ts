import { MAX_INPUT_LENGTH, MAX_MARKUP } from './limits'
import { isKnownVoice } from './provider'
import { REACTION, takesReactions } from './reactions'

/** One piece of the text, requested from the Gateway by itself. */
interface SpeechPart {
  text: string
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
  | { kind: 'unknown' | 'pauseInvalid' | 'pauseTooLong' | 'reaction'; marker: string }
  /** The voice may be another narrator in every request. */
  | { kind: 'narrator' }

const DEFAULT_PAUSE_MS = 1000
const MAX_PAUSE_MS = 60_000
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000 }

// In any case, spelled out because a Reaction beside it is case-sensitive.
const PAUSE = '\\[[Pp][Aa][Uu][Ss][Ee](?:\\s[^[\\]]*)?\\]'
const PAUSE_SPLIT = new RegExp(`(${PAUSE})`)
// A run of Markup and Reactions with the spaces around it, and the punctuation that follows, if any.
const MARKER_RUN = new RegExp(`[^\\S\\n]*(?:(?:${PAUSE}|${REACTION})[^\\S\\n]*)+([,.;:!?…)”]*)`, 'g')
const BRACKETED = /\[[^[\]]+\]/g
const ONLY_PAUSE = new RegExp(`^${PAUSE}$`)
const ONLY_REACTION = new RegExp(`^${REACTION}$`)
const PAUSE_LENGTH = /^(\d+|\d*\.\d+)\s*(ms|s|m)?$/i
// Some symbols too, but not all of them: a model may speak `€` or an emoji.
const ONLY_PUNCTUATION = /^[\p{P}\p{Z}\p{C}~|=+<>^`]*$/u

/** Split a text at its pauses. Text without Markup is one part, as it is. */
export function planSpeech(text: string): SpeechPlan {
  // Text at the even places, the pauses between them at the odd ones.
  const pieces = text.split(PAUSE_SPLIT)
  const plan: SpeechPlan = { leadingPauseMs: 0, parts: [], markupCount: (pieces.length - 1) / 2 }
  let opening = ''
  for (let i = 0; i < pieces.length; i += 2) {
    const piece = pieces[i]!.trim()
    const previous = plan.parts.at(-1)
    if (piece && (pieces.length === 1 || !ONLY_PUNCTUATION.test(piece))) {
      plan.parts.push({ text: opening + piece, pauseAfterMs: 0 })
      opening = ''
    } else if (previous) {
      previous.text += piece
    } else {
      opening += piece
    }

    if (i + 1 < pieces.length) {
      const { ms } = readPause(pieces[i + 1]!)
      const last = plan.parts.at(-1)
      if (last) last.pauseAfterMs += ms
      else plan.leadingPauseMs += ms
    }
  }
  return plan
}

/**
 * The text without its Markup and Reactions, with one space where they stood (none before
 * punctuation, or just inside quotes and brackets). At the start of a line the punctuation after
 * them goes too: it would have nothing to follow.
 */
export function stripMarkers(text: string): string {
  return text.replace(MARKER_RUN, (_run, marks: string, at: number) => {
    if (at === 0 || text[at - 1] === '\n') return ''
    return marks || ('„“('.includes(text[at - 1]!) ? '' : ' ')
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
export function findWarnings(text: string, { model, voiceId }: { model: string; voiceId: string }): TextWarning[] {
  const warnings: TextWarning[] = []
  for (const marker of new Set(text.match(BRACKETED))) {
    if (ONLY_PAUSE.test(marker)) {
      const { problem } = readPause(marker)
      if (problem) warnings.push({ kind: problem, marker })
    } else if (!ONLY_REACTION.test(marker)) {
      warnings.push({ kind: 'unknown', marker })
    } else if (!takesReactions(model)) {
      warnings.push({ kind: 'reaction', marker })
    }
  }
  // OmniVoice knows OpenAI's voice names only as aliases, with no fixed narrator behind them.
  if (takesReactions(model) && isKnownVoice(voiceId) && planSpeech(text).parts.length > 1) {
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
