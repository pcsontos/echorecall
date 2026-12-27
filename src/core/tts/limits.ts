import { INSTRUCTIONS_MODEL } from './provider'

export const MAX_INPUT_LENGTH = 4096
/** Markup instructions in one text; every one can be a request of its own. Reactions do not count. */
export const MAX_MARKUP = 50

/**
 * The largest audio accepted for a Queue item. Above the longest EchoRecall can make itself: a full
 * text at the slowest Tempo with 50 pauses of a minute is about 200 MB as WAV.
 */
export const MAX_AUDIO_BYTES = 256 * 1024 * 1024

export const MIN_SPEED = 0.25
export const MAX_SPEED = 4.0
const DEFAULT_SPEED = 1.0

/**
 * Resolve a requested speed to the value actually used for synthesis: clamped to
 * [0.25, 4.0], defaulting to 1.0 when unset/invalid.
 */
export function normalizeSpeed(speed?: number): number {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return DEFAULT_SPEED
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed))
}

/** Whether a model takes a Tempo: `gpt-4o-mini-tts` (the default) follows the instructions instead. */
export function takesTempo(model: string | undefined): boolean {
  return (model ?? INSTRUCTIONS_MODEL).trim() !== INSTRUCTIONS_MODEL
}

/**
 * The Tempo a model really speaks at: always 1× where the model ignores it. Shared so what the Queue
 * shows, what is sent and what the Recording stores agree.
 */
export function effectiveSpeed(model: string | undefined, speed?: number): number {
  return takesTempo(model) ? normalizeSpeed(speed) : DEFAULT_SPEED
}

/** Whether a value read from a file or storage is a speed within the accepted range. */
export function isValidSpeed(value: unknown): value is number {
  return typeof value === 'number' && value >= MIN_SPEED && value <= MAX_SPEED
}
