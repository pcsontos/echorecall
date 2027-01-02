import type { Format, Metadata, Model } from '../shared/types'
import type { TextRejection } from '../tts/speech-plan'

/** Generate values frozen when the user selects a batch file. */
export interface BatchBaseInput {
  voiceId: string
  model: Model
  format: Format
  speed: number
  instructions?: string
  metadata: Metadata
}

/** Fully normalized input carried only by a valid preview candidate. */
export interface ResolvedQueueInput extends BatchBaseInput {
  text: string
}

/** A candidate's one-based position in its original source. */
type BatchSourceLocation =
  | { kind: 'item'; number: number }
  | { kind: 'line'; number: number }

/** Stable, localization-independent validation issue codes for one candidate. */
export type BatchIssueCode =
  | 'missingField'
  | 'unknownField'
  | 'wrongType'
  | 'emptyText'
  | 'textTooLong'
  | 'tooMuchMarkup'
  | 'invalidVoice'
  | 'invalidModel'
  | 'invalidFormat'
  | 'invalidSpeed'
  | 'invalidMetadata'

/** The issue that says why a text cannot be generated. */
export const TEXT_ISSUES: Record<TextRejection, BatchIssueCode> = {
  empty: 'emptyText',
  tooLong: 'textTooLong',
  tooMuchMarkup: 'tooMuchMarkup',
}

export interface BatchIssue {
  code: BatchIssueCode
  path: string
  details?: Record<string, string | number>
}

/** Best-effort values shown even when a candidate cannot be normalized. */
export interface CandidateDisplay {
  excerpt: string
  voiceId?: string
  model?: string
  format?: string
}

interface ValidImportCandidate {
  valid: true
  location: BatchSourceLocation
  display: CandidateDisplay
  issues: []
  input: ResolvedQueueInput
}

interface InvalidImportCandidate {
  valid: false
  location: BatchSourceLocation
  display: CandidateDisplay
  issues: BatchIssue[]
  /** Invalid candidates cannot cross the normalized queue-input boundary. */
  input?: never
}

/** A preview row discriminated by whether it owns normalized queue input. */
export type ImportCandidate = ValidImportCandidate | InvalidImportCandidate

/** Stable blocking error codes produced before queue confirmation is possible. */
type BatchDocumentErrorCode =
  | 'unsupportedExtension'
  | 'tooLarge'
  | 'readFailed'
  | 'malformed'
  | 'duplicateKey'
  | 'duplicateProperty'
  | 'customTag'
  | 'anchor'
  | 'alias'
  | 'unknownField'
  | 'schema'
  | 'version'
  | 'invalidRoot'
  | 'invalidDefaults'

type BatchDocumentErrorScope = 'file' | 'document' | 'defaults'

export interface BatchDocumentError {
  scope: BatchDocumentErrorScope
  code: BatchDocumentErrorCode
  path?: string
  line?: number
  column?: number
  details?: Record<string, string | number>
}

type BatchFormat = 'text' | 'yaml' | 'json'

interface BatchPreviewCounts {
  valid: number
  rejected: number
  blank: number
}

export interface BatchPreview {
  filename: string
  format: BatchFormat
  candidates: ImportCandidate[]
  counts: BatchPreviewCounts
  canConfirm: boolean
}

/** Framework-independent request supplied by file or CLI adapters. */
export interface ParseBatchRequest {
  content: string
  filename: string
  format: BatchFormat
  base: BatchBaseInput
  /** Each model's own voices (#232): an item that names a model but no voice takes the
   * first of them, unless the list holds the base voice. */
  voicesByModel?: Record<string, readonly { id: string }[]>
}

/** Blocking errors and confirmable previews are mutually exclusive. */
export type BatchParseResult =
  | { ok: true; preview: BatchPreview }
  | { ok: false; error: BatchDocumentError }
