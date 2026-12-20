import {
  MODELS,
  VOICES,
  type SpeechCatalog,
} from '#core/client'

function builtinCatalog(): SpeechCatalog {
  return {
    voices: VOICES.map((voice) => ({ id: voice.id, label: voice.label, source: 'builtin' })),
    models: MODELS.map((id) => ({ id, label: id, source: 'builtin' })),
    voicesByModel: {},
    rates: {},
  }
}

/**
 * Load the merged Generate catalog from GET /api/tts/catalog. Falls back to the
 * built-in catalog (with catalogError UNKNOWN) when the request itself fails, so Voice
 * and Model menus never go empty and Generate can say the Gateway list is missing.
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
      // a 200 payload with catalogError set; a failed fetch keeps builtins only and
      // reports UNKNOWN, so Generate still says the Gateway list is missing (#154).
      catalog.value = { ...builtinCatalog(), catalogError: 'UNKNOWN' }
      loaded.value = true
    }
  }

  return { catalog, loaded, loadCatalog }
}
