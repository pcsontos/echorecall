import { loadSpeechCatalog } from '#core'
import { resolveActiveApiKey, resolveActiveBaseUrl } from '../../utils/container'
import { respondError } from '../../utils/errors'

// GET /api/tts/catalog — merged built-in ∪ gateway Generate catalog. Discovery
// failure is a 200 with builtin entries + catalogError; it never 401s Generate.
export default defineEventHandler(async (event) => {
  try {
    const apiKey = resolveActiveApiKey()
    const baseURL = resolveActiveBaseUrl()
    return await loadSpeechCatalog(apiKey && baseURL ? { apiKey, baseURL } : undefined)
  } catch (err) {
    return respondError(event, err)
  }
})
