import { encodeMp3 } from '../audio/encode-mp3'
import { encodeWav, joinPcm } from '../audio/pcm'
import {
  DomainError,
  EmptyInputError,
  InputTooLongError,
  InvalidFormatError,
  InvalidModelError,
  InvalidVoiceError,
  ProviderUnavailableError,
  TooMuchMarkupError,
} from '../shared/errors'
import type { Format, Model } from '../shared/types'
import { isAcceptableModel, isAcceptableVoice } from './identifiers'
import { MAX_INPUT_LENGTH, MAX_MARKUP } from './limits'
import {
  INSTRUCTIONS_MODEL,
  isKnownFormat,
  type TtsProvider,
} from './provider'
import { planSpeech, validateItemText, type TextRejection } from './speech-plan'

const TEXT_ERRORS: Record<TextRejection, () => DomainError> = {
  empty: () => new EmptyInputError(),
  tooLong: () => new InputTooLongError(MAX_INPUT_LENGTH),
  tooMuchMarkup: () => new TooMuchMarkupError(MAX_MARKUP),
}

/** How joined raw audio becomes the chosen format. The other formats have no encoder here. */
const JOINED_ENCODERS: Partial<Record<Format, (pcm: Buffer) => Buffer | Promise<Buffer>>> = {
  mp3: encodeMp3,
  wav: encodeWav,
  pcm: (pcm) => pcm,
}

/** User-supplied input for a new generation (model/format/speed/instructions optional). */
export interface GenerationInput {
  text: string
  voiceId: string
  model?: string
  format?: string
  speed?: number
  instructions?: string
}

/**
 * Validate input and synthesize speech. Validation (text, voice, model,
 * format) runs before the provider is contacted, so invalid requests never hit
 * the network. There is no default model (#238): a missing one is INVALID_MODEL; `format`
 * defaults to `mp3`;
 * `speed` follows {@link planSpeech}; `instructions` is forwarded only for
 * `gpt-4o-mini-tts` (FR-013).
 *
 * Text with pauses or a change of Tempo is requested part by part as raw audio, joined with silence and
 * encoded once (ADR 0001); any other text is one request in the requested format.
 *
 * @returns audio bytes in the requested format.
 */
export async function generateSpeech(
  provider: TtsProvider,
  input: GenerationInput,
): Promise<Buffer> {
  const checked = validateItemText(input.text ?? '')
  if (!checked.ok) throw TEXT_ERRORS[checked.reason]()
  const voiceId = (input.voiceId ?? '').trim()
  if (!isAcceptableVoice(voiceId)) throw new InvalidVoiceError(input.voiceId)

  const model = (input.model ?? '').trim() as Model
  if (!isAcceptableModel(model)) throw new InvalidModelError(input.model ?? '')

  const format = (input.format ?? 'mp3') as Format
  if (!isKnownFormat(format)) throw new InvalidFormatError(input.format ?? '')

  const { leadingPauseMs, parts } = planSpeech(checked.text, { model, speed: input.speed })

  const instructions = model === INSTRUCTIONS_MODEL ? input.instructions : undefined

  const request = async ({ text, speed }: (typeof parts)[number], as: Format): Promise<Buffer> => {
    try {
      // One provider call per part — no EchoRecall retry/failover loop (gateway-owned).
      return await provider.synthesize({ text, voiceId, model, format: as, speed, instructions })
    } catch (err) {
      if (err instanceof DomainError) throw err
      throw new ProviderUnavailableError(err instanceof Error ? err.message : undefined)
    }
  }

  const joins = parts.length > 1 || leadingPauseMs > 0 || parts[0]!.pauseAfterMs > 0
  if (!joins) return request(parts[0]!, format)

  const encodeJoined = JOINED_ENCODERS[format]
  if (!encodeJoined) {
    throw new InvalidFormatError(
      format,
      `Text with pauses or a change of Tempo can be generated as MP3, WAV or PCM, not as ${format.toUpperCase()}.`,
    )
  }

  const spoken = []
  for (const part of parts) {
    spoken.push({ pcm: await request(part, 'pcm'), pauseAfterMs: part.pauseAfterMs })
  }
  return encodeJoined(joinPcm(leadingPauseMs, spoken))
}
