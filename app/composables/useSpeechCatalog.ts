import { VOICES, type SpeechCatalog } from '#core/client'

function builtinCatalog(): SpeechCatalog {
  return {
    voices: VOICES.map((voice) => ({ id: voice.id, label: voice.label, source: 'builtin' })),
    // #240: models come only from the Gateway.
    models: [],
    voicesByModel: {},
    rates: {},
  }
}

/**
 * Load the merged Generate catalog from GET /api/tts/catalog. When the request itself fails,
 * the built-in voices remain, with no model and catalogError UNKNOWN, so Generate says the
 * Gateway cannot be reached.
 */
export function useSpeechCatalog() {
  const catalog = ref<SpeechCatalog>(builtinCatalog())
  /** The catalog request has answered (with the Gateway's lists, or with its error). */
  const loaded = ref(false)

  async function loadCatalog() {
    try {
      catalog.value = await $fetch<SpeechCatalog>('/api/tts/catalog')
      loaded.value = true
    } catch {
      // Our own catalog route is best-effort. Gateway discovery errors arrive as
      // a 200 payload with catalogError set; a failed fetch reports UNKNOWN (#154, #240).
      catalog.value = { ...builtinCatalog(), catalogError: 'UNKNOWN' }
      loaded.value = true
    }
  }

  return { catalog, loaded, loadCatalog }
}
