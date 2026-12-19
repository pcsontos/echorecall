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
}

const DEFAULT_PAUSE_MS = 1000
const MAX_PAUSE_MS = 60_000
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000 }

const PAUSE = /\[pause(\s[^[\]]*)?\]/i
const PAUSE_LENGTH = /^(\d+|\d*\.\d+)\s*(ms|s|m)?$/i
// Some symbols too, but not all of them: a model may speak `€` or an emoji.
const ONLY_PUNCTUATION = /^[\p{P}\p{Z}\p{C}~|=+<>^`]*$/u

/** Split a text at its pauses. Text without Markup is one part, as it is. */
export function planSpeech(text: string): SpeechPlan {
  const plan: SpeechPlan = { leadingPauseMs: 0, parts: [] }
  // Text at the even places, the pause lengths between them at the odd ones.
  const pieces = text.split(PAUSE)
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
      const ms = pauseMs(pieces[i + 1])
      const last = plan.parts.at(-1)
      if (last) last.pauseAfterMs += ms
      else plan.leadingPauseMs += ms
    }
  }
  return plan
}

/** An invalid or too long pause lasts as long as a plain `[pause]`. */
function pauseMs(length = ''): number {
  const match = PAUSE_LENGTH.exec(length.trim())
  if (!match) return DEFAULT_PAUSE_MS
  const ms = Number(match[1]) * UNIT_MS[(match[2] ?? 's').toLowerCase()]!
  return ms <= MAX_PAUSE_MS ? ms : DEFAULT_PAUSE_MS
}
