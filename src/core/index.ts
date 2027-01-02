// Full public API of the framework-agnostic core. Server adapters (Nitro/CLI)
// import from here; browser-side adapters import the safe subset from './client'
// (alias '#core/client') so server-only deps never reach the client bundle.
export * from './client'

// Domain orchestration: needs a server-provided TtsProvider and the audio
// encoders, so it lives in the server entry only.
export { checkSpeech, generateSpeech } from './tts/generate'
export { MAX_AUDIO_BYTES } from './tts/limits'
export type { GenerationInput } from './tts/generate'

// Server-only adapters — these pull in Node built-ins, better-sqlite3, openai,
// and the filesystem, so they must never be imported from '#core/client'.
export { OpenAiTtsProvider } from './tts/openai-provider'
export { loadSpeechCatalog } from './tts/gateway-client'

export type { BulkCleanFilter } from './library/repository'
export { DEFAULT_PAGE_SIZE } from './library/repository'
export { SqliteGenerationRepository } from './library/sqlite-repository'
export { FileAudioStore } from './library/audio-store'
export { LibraryService } from './library/library-service'

// The Previews kept on the server.
export { PreviewStore } from './previews/preview-store'
export { changePreviewLimits, cleanUpPreviews, deleteGeneratedPreviews, getPreviewStorage } from './previews/preview-limits'

// Multi-format tagging (taglib-wasm adapter).
export { skippedFields } from './tagging/tagger'
export { TagLibAudioTagger } from './tagging/taglib-tagger'

// MP3 encoding of raw speech audio (LAME in WASM).
export { encodeMp3 } from './audio/encode-mp3'
export { encodeWav } from './audio/pcm'

// In-app OpenAI key (US8): encrypted-at-rest storage + per-request UI→env
// precedence. Server-only (node:crypto, better-sqlite3) — never import from
// '#core/client'.
export type { AppConfigRepository } from './settings/app-config-repository'
export { SqliteAppConfigRepository } from './settings/sqlite-app-config-repository'
export {
  resolveApiKey,
  getKeyStatus,
  setUiKey,
  clearUiKey,
  testApiKey,
} from './settings/api-key'
export {
  resolveBaseUrl,
  getBaseUrlStatus,
  setUiBaseUrl,
  clearUiBaseUrl,
} from './settings/base-url'

// Default tag values (003): non-secret, store-backed pre-fills for the form,
// editable from the Settings tab. Replaces the removed env reader (no NUXT_DEFAULT_TAG_*).
export {
  getDefaultTags,
  setDefaultTags,
  clearDefaultTags,
} from './settings/default-tags'
export type { DefaultTagsInput } from './settings/default-tags'
// Generation defaults (007 · US3): non-secret, store-backed Voice/Model/Format
// defaults for the Generate editor, editable from the Settings page alongside Default Tags.
export {
  getGenerationDefaults,
  setGenerationDefaults,
  clearGenerationDefaults,
} from './settings/generation-defaults'
export type { GenerationDefaultsInput } from './settings/generation-defaults'
// Re-read of the whole Library at a page load, and its switch in Settings.
export { getStartupReread, rereadAtStartup, setStartupReread } from './settings/startup-reread'
