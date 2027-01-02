// Client-safe subset of the core's public API. Everything re-exported here is
// browser/SSR-safe: it transitively imports no Node built-ins, better-sqlite3,
// openai, or filesystem code. Browser-side adapters (Vue components/composables)
// import from '#core/client'; server code imports the full API from '#core'.
export * from './shared/types'
export * from './shared/errors'
export { isUuid } from './shared/uuid'
export { isPreviewLimit, PREVIEW_MB } from './previews/limit-value'

export {
  VOICES,
  FORMATS,
  MAX_UPLOAD_BYTES,
  isKnownFormat,
} from './tts/provider'
export type { TtsProvider } from './tts/provider'
export type {
  CatalogEntry,
  ConnectionTestCode,
  ConnectionTestResult,
  GatewayRate,
  SpeechCatalog,
} from './tts/catalog'
export {
  OTHER_MODEL_PROVIDER,
  modelLacksVoice,
  modelProviderOf,
  voicesForModel,
} from './tts/catalog'
export {
  isAcceptableModel,
  isAcceptableVoice,
  isValidIdentifier,
} from './tts/identifiers'
export { parseBaseUrl } from './settings/base-url'
export { MAX_INPUT_LENGTH, MAX_SPEED, MIN_SPEED, effectiveSpeed, isValidSpeed, takesTempo } from './tts/limits'
export { wavHeader } from './audio/pcm'
export { REACTIONS, takesReactions } from './tts/reactions'
export { findWarnings, stripMarkers, validateItemText } from './tts/speech-plan'
export type { TextRejection } from './tts/speech-plan'
// Per-item cost estimate (007 · US5): pure, browser-safe pricing for the Generate editor.
export { estimateItemCost } from './tts/pricing'
export type { CostEstimate } from './tts/pricing'

// Bulk-clean: whether a filter narrows anything (the UI and the service share the rule).
export { hasBulkCleanFilter } from './library/bulk-clean-filter'

// Structured batch contract and browser-safe parser.
export type {
  BatchBaseInput,
  BatchDocumentError,
  BatchIssue,
  BatchPreview,
  ImportCandidate,
  ParseBatchRequest,
  ResolvedQueueInput,
} from './batch/contract'
export { parseBatch } from './batch/parse-batch'
