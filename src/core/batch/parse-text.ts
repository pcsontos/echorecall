import { validateItemText } from '../tts/speech-plan'
import { TEXT_ISSUES } from './contract'
import type {
  BatchBaseInput,
  BatchParseResult,
  ImportCandidate,
  ParseBatchRequest,
  ResolvedQueueInput,
} from './contract'

function cloneBase(base: BatchBaseInput): BatchBaseInput {
  return {
    voiceId: base.voiceId,
    model: base.model,
    format: base.format,
    speed: base.speed,
    ...(base.instructions === undefined ? {} : { instructions: base.instructions }),
    metadata: structuredClone(base.metadata),
  }
}

/** Convert line-oriented text into the same ordered preview contract as structured imports. */
export function parseText(
  content: string,
  request: Pick<ParseBatchRequest, 'filename' | 'base'>,
): BatchParseResult {
  if (content.trim().length === 0) {
    return {
      ok: true,
      preview: {
        filename: request.filename,
        format: 'text',
        candidates: [],
        counts: { valid: 0, rejected: 0, blank: 0 },
        canConfirm: false,
      },
    }
  }

  const lines = content.split(/\r?\n/)
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()

  const candidates: ImportCandidate[] = []
  let blank = 0
  lines.forEach((raw, index) => {
    const text = raw.trim()
    if (text.length === 0) {
      blank++
      return
    }

    const number = index + 1
    const location = { kind: 'line' as const, number }
    const resolved = cloneBase(request.base)
    const display = {
      excerpt: text.replace(/\s+/g, ' ').slice(0, 120),
      voiceId: resolved.voiceId,
      model: resolved.model,
      format: resolved.format,
    }
    const checked = validateItemText(text)
    if (!checked.ok) {
      candidates.push({
        valid: false,
        location,
        display,
        issues: [{ code: TEXT_ISSUES[checked.reason], path: `lines[${number}]` }],
      })
      return
    }

    const input: ResolvedQueueInput = { ...resolved, text }
    candidates.push({ valid: true, location, display, issues: [], input })
  })

  const valid = candidates.filter((candidate) => candidate.valid).length
  const rejected = candidates.length - valid
  return {
    ok: true,
    preview: {
      filename: request.filename,
      format: 'text',
      candidates,
      counts: { valid, rejected, blank },
      canConfirm: valid > 0,
    },
  }
}
